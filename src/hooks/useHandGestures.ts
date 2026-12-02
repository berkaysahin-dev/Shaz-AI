import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { HandLandmarker as HandLandmarkerT, Landmark, NormalizedLandmark } from '@mediapipe/tasks-vision';
import { GestureTracker, type Gesture } from '../lib/gestureTracker';
import { HandPointer, PINCH, pinchClosed } from '../lib/handPointer';

/**
 * Touch-free control through the webcam (on-device MediaPipe hand tracking, nothing
 * leaves the PC):
 *   pointer      – the hand moves a pointer over the window
 *   click        – pinch (thumb and index tips together) to press what is under it
 *   swipe        – a fast sideways sweep with an open hand
 *   wave         – wave an open hand side to side
 */
export type { Gesture };

export interface HandState {
  visible: boolean;
  /** Pointer position in window space, 0..1 */
  x: number;
  y: number;
  open: boolean;
  /** Fingers closed right now (the pointer is "pressed") */
  pressed: boolean;
  /** How close thumb and index are, 0 (apart) .. 1 (touching): drives the cursor's press preview */
  pinch: number;
}

const HIDDEN: HandState = { visible: false, x: 0.5, y: 0.5, open: false, pressed: false, pinch: 0 };

/** Tiny store so only the pointer re-renders on every camera frame, not the whole app. */
export interface HandStore { get: () => HandState; subscribe: (fn: () => void) => () => void }
function createHandStore() {
  let state = HIDDEN;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    set: (next: HandState | ((s: HandState) => HandState)) => {
      const v = typeof next === 'function' ? next(state) : next;
      if (v === state) return;
      state = v;
      listeners.forEach(l => l());
    },
  };
}

export function useHandState(store: HandStore): HandState {
  return useSyncExternalStore(store.subscribe, store.get);
}

let landmarkerPromise: Promise<HandLandmarkerT> | null = null;

/** Loads the runtime and model once per app session. Works from https:// (dev) and file:// (packaged). */
function loadLandmarker(): Promise<HandLandmarkerT> {
  if (landmarkerPromise) return landmarkerPromise;
  landmarkerPromise = (async () => {
    const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
    const base = new URL('./', document.baseURI);
    const wasmDir = new URL('mediapipe', base).href;
    const modelUrl = new URL('models/hand_landmarker.task', base).href;
    const fileset = await FilesetResolver.forVisionTasks(wasmDir);
    let modelAssetBuffer: Uint8Array | undefined;

    // From file:// the packaged app reads the binaries from disk itself instead of fetch()
    if (location.protocol === 'file:' && (window as any).require) {
      const fs = (window as any).require('fs');
      const { fileURLToPath } = (window as any).require('url');
      const wasmBytes: Uint8Array = fs.readFileSync(fileURLToPath(`${wasmDir}/vision_wasm_internal.wasm`));
      fileset.wasmBinaryPath = URL.createObjectURL(new Blob([wasmBytes as BlobPart], { type: 'application/wasm' }));
      modelAssetBuffer = new Uint8Array(fs.readFileSync(fileURLToPath(modelUrl)));
    }

    const make = (delegate: 'GPU' | 'CPU') => HandLandmarker.createFromOptions(fileset, {
      baseOptions: modelAssetBuffer ? { modelAssetBuffer, delegate } : { modelAssetPath: modelUrl, delegate },
      runningMode: 'VIDEO',
      numHands: 1,
      // Faces, chairs and shadows stay below these; a real hand side-on still passes
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.6,
      minTrackingConfidence: 0.5,
    });
    try {
      return await make('GPU');
    } catch (e) {
      console.warn('[Gestures] GPU delegate unavailable, using CPU', e);
      return await make('CPU');
    }
  })();
  landmarkerPromise.catch(() => { landmarkerPromise = null; });
  return landmarkerPromise;
}

const dist = (a: NormalizedLandmark, b: NormalizedLandmark) => Math.hypot(a.x - b.x, a.y - b.y);
const dist3 = (a: Landmark, b: Landmark) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Smallest believable hand (wrist to middle knuckle, share of the frame): about 2 m from a laptop camera */
const MIN_HAND_SIZE = 0.03;
/**
 * Pinch is thumb-to-index distance over palm length, measured on MediaPipe's 3D world
 * landmarks: in 3D a hand turned side-on or tilted no longer looks pinched.
 * Ratio at which the cursor starts previewing the press:
 */
const PINCH_PREVIEW = 0.75;
/** A lost hand keeps its pointer on screen this long, so one missed frame never hides it */
const HOLD_MS = 250;
/** ...and is forgotten (pointer resets, needs to settle again) after this long */
const FORGET_MS = 700;

/** One camera frame as the pointer logic sees it; kept in a short trace for diagnosis. */
export interface HandFrame {
  t: number;
  found: boolean;
  x?: number;
  y?: number;
  size?: number;
  pinch?: number;
  pinched?: boolean;
  inFrame?: boolean;
  click?: boolean;
  shown?: boolean;
}
const TRACE_MAX = 3600;
const trace: HandFrame[] = [];
(window as any).__shazHandTrace = trace;

/** Reads one hand. `wasPinched` carries hysteresis from the previous frame. */
function readHand(lm: NormalizedLandmark[], world: Landmark[] | undefined, wasPinched: boolean) {
  const wrist = lm[0];
  const size = Math.max(1e-3, dist(wrist, lm[9]));
  // Half out of the picture MediaPipe guesses the hidden fingers; never click from such a frame
  const inFrame = lm.every(p => p.x > 0.01 && p.x < 0.99 && p.y > 0.01 && p.y < 0.99);
  const fingers: [number, number][] = [[8, 6], [12, 10], [16, 14], [20, 18]];
  const extended = fingers.filter(([tip, pip]) => dist(lm[tip], wrist) > dist(lm[pip], wrist) * 1.1).length;
  const ratio = world
    ? dist3(world[4], world[8]) / Math.max(1e-4, dist3(world[0], world[9]))
    : dist(lm[4], lm[8]) / size;
  const pinched = inFrame && pinchClosed(ratio, wasPinched);
  const pinch = Math.max(0, Math.min(1, (PINCH_PREVIEW - ratio) / (PINCH_PREVIEW - PINCH.press)));
  // Palm centre (wrist and the four knuckles) barely moves while pinching, so the pointer
  // stays on target. The camera image is mirrored on screen: flip x to match what the user sees.
  const palm = [lm[0], lm[5], lm[9], lm[13], lm[17]];
  const px = palm.reduce((s, p) => s + p.x, 0) / palm.length;
  const py = palm.reduce((s, p) => s + p.y, 0) / palm.length;
  return { x: 1 - px, y: py, size, ratio, inFrame, open: extended >= 3 && !pinched, pinched, pinch };
}

export function useHandGestures(opts: {
  enabled: boolean;
  stream: MediaStream | null;
  tr?: boolean;
  onGesture: (g: Gesture) => void;
  /** Called with a window position (0..1) when the user pinches */
  onClick: (x: number, y: number) => void;
}) {
  const { enabled, stream } = opts;
  const cb = useRef(opts);
  cb.current = opts;
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const storeRef = useRef<ReturnType<typeof createHandStore> | null>(null);
  if (!storeRef.current) storeRef.current = createHandStore();
  const store = storeRef.current;
  const setHand = store.set;

  useEffect(() => {
    if (!enabled || !stream) { setReady(false); setHand(h => ({ ...h, visible: false, pressed: false, pinch: 0 })); return; }
    let stopped = false;
    let raf = 0;
    let lastDetect = 0;
    let lastSeen = 0;
    let pinched = false;
    const tracker = new GestureTracker({ palm: false });
    const pointer = new HandPointer();
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;

    const log = (f: HandFrame) => { trace.push(f); if (trace.length > TRACE_MAX) trace.splice(0, trace.length - TRACE_MAX); };

    const tick = (lmk: HandLandmarkerT) => {
      if (stopped) return;
      raf = requestAnimationFrame(() => tick(lmk));
      const now = performance.now();
      if (now - lastDetect < 30 || video.readyState < 2) return;
      lastDetect = now;
      try {
        const res = lmk.detectForVideo(video, now);
        let lm: NormalizedLandmark[] | undefined = res.landmarks?.[0];
        if (lm && dist(lm[0], lm[9]) < MIN_HAND_SIZE) lm = undefined;
        if (!lm) {
          tracker.lost(now);
          const gone = now - lastSeen;
          if (gone > FORGET_MS) pointer.reset();
          pinched = false;
          const shown = gone <= HOLD_MS && store.get().visible;
          if (!shown) setHand(h => (h.visible ? { ...h, visible: false, pressed: false, pinch: 0 } : h));
          log({ t: now, found: false, shown });
          return;
        }
        lastSeen = now;
        const h = readHand(lm, res.worldLandmarks?.[0], pinched);
        pinched = h.pinched;
        const p = pointer.update({ t: now, x: h.x, y: h.y, closed: h.pinched, ratio: h.ratio });
        log({ t: now, found: true, x: +h.x.toFixed(3), y: +h.y.toFixed(3), size: +h.size.toFixed(3), pinch: +h.ratio.toFixed(3), pinched: h.pinched, inFrame: h.inFrame, click: !!(p.active && p.click), shown: p.active });
        if (!p.active) return; // still settling: a brief false detection never shows or clicks
        if (p.click) cb.current.onClick(p.click.x, p.click.y);
        // Swipes and waves only with an open hand, never while pinching
        const g = tracker.push({ t: now, x: h.x, y: h.y, open: h.open });
        if (g) cb.current.onGesture(g);
        setHand({ visible: true, x: p.x, y: p.y, open: h.open, pressed: p.pressed, pinch: p.pressed ? 1 : h.pinch });
      } catch (e) {
        console.warn('[Gestures] detection failed', e);
      }
    };

    setError('');
    loadLandmarker()
      .then(async (lmk) => {
        await video.play();
        if (stopped) return;
        setReady(true);
        tick(lmk);
      })
      .catch((e) => {
        if (stopped) return;
        setError(cb.current.tr === false ? `Hand tracking could not start: ${e?.message || e}` : `El takibi başlatılamadı: ${e?.message || e}`);
      });

    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      video.pause();
      video.srcObject = null;
      setReady(false);
    };
  }, [enabled, stream]);

  return { ready, error, store: store as HandStore };
}
