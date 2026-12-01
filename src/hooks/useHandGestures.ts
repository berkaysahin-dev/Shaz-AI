import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { HandLandmarker as HandLandmarkerT, NormalizedLandmark } from '@mediapipe/tasks-vision';
import { GestureTracker, type Gesture } from '../lib/gestureTracker';
import { HandPointer } from '../lib/handPointer';

/**
 * Touch-free control through the webcam (on-device MediaPipe hand tracking, nothing
 * leaves the PC):
 *   pointer      – the hand moves a pointer over the window
 *   click        – close the fingers (thumb + index together, or a fist) to press what is under it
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
}

const HIDDEN: HandState = { visible: false, x: 0.5, y: 0.5, open: false, pressed: false };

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
      // Strict enough that faces, chairs or shadows are not taken for a hand
      minHandDetectionConfidence: 0.7,
      minHandPresenceConfidence: 0.7,
      minTrackingConfidence: 0.6,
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

/** Smallest believable hand (wrist to middle knuckle, share of the frame) */
const MIN_HAND_SIZE = 0.045;
/** Hand classifier confidence below which a detection is ignored */
const MIN_HAND_SCORE = 0.8;

/** Reads one hand. `pinched` carries hysteresis from the previous frame. */
function readHand(lm: NormalizedLandmark[], wasPinched: boolean) {
  const wrist = lm[0];
  const size = Math.max(1e-3, dist(wrist, lm[9]));
  // Half out of the picture the fingers look curled; never click from such a frame
  const inFrame = lm.every(p => p.x > 0.015 && p.x < 0.985 && p.y > 0.015 && p.y < 0.985);
  const fingers: [number, number][] = [[8, 6], [12, 10], [16, 14], [20, 18]];
  const extended = fingers.filter(([tip, pip]) => dist(lm[tip], wrist) > dist(lm[pip], wrist) * 1.1).length;
  const curled = fingers.filter(([tip, pip]) => dist(lm[tip], wrist) < dist(lm[pip], wrist) * 1.02).length;
  const pinchRatio = dist(lm[4], lm[8]) / size;
  const pinched = wasPinched ? pinchRatio < 0.45 : pinchRatio < 0.28;
  // Knuckles barely move while the fingers close, so the pointer does not jump on a click.
  // The camera image is mirrored on screen: flip x to match what the user sees.
  const k = [lm[5], lm[9], lm[13]];
  const kx = k.reduce((s, p) => s + p.x, 0) / k.length;
  const ky = k.reduce((s, p) => s + p.y, 0) / k.length;
  const closed = inFrame && (pinched || (curled >= 3 && extended === 0));
  return { x: 1 - kx, y: ky, size, open: extended >= 3 && !pinched, pinched, closed };
}

export function useHandGestures(opts: {
  enabled: boolean;
  stream: MediaStream | null;
  onGesture: (g: Gesture) => void;
  /** Called with a window position (0..1) when the user closes their fingers */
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
    if (!enabled || !stream) { setReady(false); setHand(h => ({ ...h, visible: false, pressed: false })); return; }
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

    const tick = (lmk: HandLandmarkerT) => {
      if (stopped) return;
      raf = requestAnimationFrame(() => tick(lmk));
      const now = performance.now();
      if (now - lastDetect < 30 || video.readyState < 2) return;
      lastDetect = now;
      try {
        const res = lmk.detectForVideo(video, now);
        const score = res.handedness?.[0]?.[0]?.score ?? 0;
        let lm: NormalizedLandmark[] | undefined = res.landmarks?.[0];
        if (lm && (score < MIN_HAND_SCORE || dist(lm[0], lm[9]) < MIN_HAND_SIZE)) lm = undefined;
        if (!lm) {
          tracker.lost(now);
          if (now - lastSeen > 300) { pointer.reset(); pinched = false; }
          setHand(h => (h.visible ? { ...h, visible: false, pressed: false } : h));
          return;
        }
        lastSeen = now;
        const h = readHand(lm, pinched);
        pinched = h.pinched;
        const p = pointer.update({ t: now, x: h.x, y: h.y, closed: h.closed });
        if (!p.active) return; // still settling: a brief false detection never shows or clicks
        if (p.click) cb.current.onClick(p.click.x, p.click.y);
        // Swipes and waves only with an open hand, never while "holding" a click
        const g = tracker.push({ t: now, x: h.x, y: h.y, open: h.open && !h.closed });
        if (g) cb.current.onGesture(g);
        setHand({ visible: true, x: p.x, y: p.y, open: h.open, pressed: p.pressed });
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
      .catch((e) => { if (!stopped) setError(`El takibi başlatılamadı: ${e?.message || e}`); });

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
