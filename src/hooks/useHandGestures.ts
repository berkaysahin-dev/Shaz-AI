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
  /** True while actively dragging with a pinched hand */
  dragging: boolean;
  /** True when two hands are tracked simultaneously (enables two-hand zoom) */
  twoHands: boolean;
  /** How close thumb and index are, 0 (apart) .. 1 (touching): drives the cursor's press preview */
  pinch: number;
  /** 0..1 progress while holding the peace sign to toggle the Quick Wheel */
  peace: number;
}

const HIDDEN: HandState = {
  visible: false, x: 0.5, y: 0.5, open: false, pressed: false,
  dragging: false, twoHands: false, pinch: 0, peace: 0,
};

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
      numHands: 2,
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

/** Converts mirrored webcam coordinates (0..1) into exact window coordinates matching `object-fit: cover`. */
function cameraToWindow(mx: number, my: number, video: HTMLVideoElement): { x: number; y: number } {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const ww = window.innerWidth;
  const wh = window.innerHeight;
  if (!vw || !vh || !ww || !wh) return { x: mx, y: my };
  const scale = Math.max(ww / vw, wh / vh);
  const rw = vw * scale;
  const rh = vh * scale;
  const ox = (ww - rw) / 2;
  const oy = (wh - rh) / 2;
  return {
    x: Math.max(0, Math.min(1, (ox + mx * rw) / ww)),
    y: Math.max(0, Math.min(1, (oy + my * rh) / wh)),
  };
}

/** Reads one hand. `wasPinched` carries hysteresis from the previous frame. */
function readHand(lm: NormalizedLandmark[], world: Landmark[] | undefined, wasPinched: boolean) {
  const wrist = lm[0];
  const size = Math.max(1e-3, dist(wrist, lm[9]));
  // Half out of the picture MediaPipe guesses the hidden fingers; never click from such a frame
  const inFrame = lm.every(p => p.x > 0.01 && p.x < 0.99 && p.y > 0.01 && p.y < 0.99);
  const fingers: [number, number][] = [[8, 6], [12, 10], [16, 14], [20, 18]];
  const ext = fingers.map(([tip, pip]) => dist(lm[tip], wrist) > dist(lm[pip], wrist) * 1.1);
  const extended = ext.filter(Boolean).length;
  const curled = fingers.map(([tip, pip]) => dist(lm[tip], wrist) < dist(lm[pip], wrist) * 1.05);
  const ratio = world
    ? dist3(world[4], world[8]) / Math.max(1e-4, dist3(world[0], world[9]))
    : dist(lm[4], lm[8]) / size;
  const pinched = inFrame && pinchClosed(ratio, wasPinched);
  const pinch = Math.max(0, Math.min(1, (PINCH_PREVIEW - ratio) / (PINCH_PREVIEW - PINCH.press)));
  // Two-finger peace pose (index + middle clearly up, ring + pinky curled, not pinched)
  const peace = inFrame && !pinched && ext[0] && ext[1] && curled[2] && curled[3] && ratio >= PINCH.open;
  // Palm centre is stable for swipe/wave gestures; index fingertip (blending toward thumb tip as
  // pinch closes) places the air cursor directly on the user's finger.
  const palm = [lm[0], lm[5], lm[9], lm[13], lm[17]];
  const palmX = palm.reduce((s, p) => s + p.x, 0) / palm.length;
  const palmY = palm.reduce((s, p) => s + p.y, 0) / palm.length;
  const blend = pinch * 0.45;
  const tipX = lm[8].x * (1 - blend) + ((lm[4].x + lm[8].x) * 0.5) * blend;
  const tipY = lm[8].y * (1 - blend) + ((lm[4].y + lm[8].y) * 0.5) * blend;
  return {
    x: 1 - tipX,
    y: tipY,
    palmX: 1 - palmX,
    palmY,
    size,
    ratio,
    inFrame,
    open: extended >= 3 && !pinched,
    peace,
    pinched,
    pinch,
  };
}

export function useHandGestures(opts: {
  enabled: boolean;
  stream: MediaStream | null;
  direct?: boolean;
  pointerSpeed?: number;
  pointerSensitivity?: number;
  tr?: boolean;
  onGesture: (g: Gesture) => void;
  /** Called with a window position (0..1) when the user pinches */
  onClick: (x: number, y: number) => void;
  /** Called while dragging with a pinched hand */
  onDragStart?: (x: number, y: number) => void;
  onDragMove?: (dx: number, dy: number, x: number, y: number) => void;
  onDragEnd?: () => void;
  /** Called when two hands spread apart / bring together (>1 zoom in, <1 zoom out) */
  onZoom?: (factor: number) => void;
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
    if (!enabled || !stream) { setReady(false); setHand(h => ({ ...h, visible: false, pressed: false, dragging: false, twoHands: false, pinch: 0, peace: 0 })); return; }
    let stopped = false;
    let raf = 0;
    let lastDetect = 0;
    let lastSeen = 0;
    let pinched = false;
    let prevPrimary: { x: number; y: number } | null = null;
    let twoHandSpan: number | null = null;
    const tracker = new GestureTracker({ palm: false });
    const pointer = new HandPointer();
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;

    const log = (f: HandFrame) => { trace.push(f); if (trace.length > TRACE_MAX) trace.splice(0, trace.length - TRACE_MAX); };

    const pickPrimary = (list: NormalizedLandmark[][]): number => {
      if (list.length <= 1 || !prevPrimary) return 0;
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < list.length; i++) {
        const cx = 1 - list[i][9].x;
        const cy = list[i][9].y;
        const d = Math.hypot(cx - prevPrimary.x, cy - prevPrimary.y);
        if (d < bestD) { bestD = d; best = i; }
      }
      return best;
    };

    const tick = (lmk: HandLandmarkerT) => {
      if (stopped) return;
      raf = requestAnimationFrame(() => tick(lmk));
      const now = performance.now();
      if (now - lastDetect < 28 || video.readyState < 2) return;
      lastDetect = now;
      try {
        const res = lmk.detectForVideo(video, now);
        const validIndices: number[] = [];
        for (let i = 0; i < (res.landmarks?.length || 0); i++) {
          const cand = res.landmarks[i];
          if (cand && dist(cand[0], cand[9]) >= MIN_HAND_SIZE) validIndices.push(i);
        }
        if (!validIndices.length) {
          tracker.lost(now);
          twoHandSpan = null;
          const gone = now - lastSeen;
          if (gone > FORGET_MS) { pointer.reset(); prevPrimary = null; }
          pinched = false;
          const shown = gone <= HOLD_MS && store.get().visible;
          if (!shown) setHand(h => (h.visible ? { ...h, visible: false, pressed: false, dragging: false, twoHands: false, pinch: 0, peace: 0 } : h));
          log({ t: now, found: false, shown });
          return;
        }
        lastSeen = now;

        const validLm = validIndices.map(i => res.landmarks[i]);
        const pick = pickPrimary(validLm);
        const primaryIdx = validIndices[pick];
        const lm = res.landmarks[primaryIdx];
        const h = readHand(lm, res.worldLandmarks?.[primaryIdx], pinched);
        prevPrimary = { x: h.x, y: h.y };
        pinched = h.pinched;

        // Two-hand spread/pinch zoom when a second hand is clearly held up alongside the primary hand
        let twoHands = false;
        if (validIndices.length >= 2) {
          const secIdx = validIndices.find(i => i !== primaryIdx)!;
          const secLm = res.landmarks[secIdx];
          const secInFrame = secLm.every(p => p.x > 0.02 && p.x < 0.98 && p.y > 0.02 && p.y < 0.98);
          if (secInFrame && h.inFrame) {
            twoHands = true;
            const span = Math.hypot((1 - lm[9].x) - (1 - secLm[9].x), lm[9].y - secLm[9].y);
            if (twoHandSpan !== null && span > 0.06 && twoHandSpan > 0.06) {
              const ratio = span / twoHandSpan;
              if (Math.abs(ratio - 1) > 0.015 && ratio > 0.7 && ratio < 1.4) {
                cb.current.onZoom?.(ratio);
                twoHandSpan = twoHandSpan * 0.4 + span * 0.6;
              }
            } else {
              twoHandSpan = span;
            }
          } else {
            twoHandSpan = null;
          }
        } else {
          twoHandSpan = null;
        }

        const direct = !!cb.current.direct;
        const pt = direct ? cameraToWindow(h.x, h.y, video) : { x: h.x, y: h.y };
        const p = pointer.update({
          t: now,
          x: pt.x,
          y: pt.y,
          closed: h.pinched,
          ratio: h.ratio,
          mapped: direct,
          speed: cb.current.pointerSpeed,
          sensitivity: cb.current.pointerSensitivity,
        });
        log({ t: now, found: true, x: +pt.x.toFixed(3), y: +pt.y.toFixed(3), size: +h.size.toFixed(3), pinch: +h.ratio.toFixed(3), pinched: h.pinched, inFrame: h.inFrame, click: !!(p.active && p.click), shown: p.active });
        if (!p.active) return; // still settling: a brief false detection never shows or clicks
        if (p.click) cb.current.onClick(p.click.x, p.click.y);
        if (p.dragStart) cb.current.onDragStart?.(p.dragStart.x, p.dragStart.y);
        if (p.dragDelta) cb.current.onDragMove?.(p.dragDelta.dx, p.dragDelta.dy, p.x, p.y);
        if (p.dragEnd) cb.current.onDragEnd?.();
        // Swipes, waves, and peace pose never trigger while actively dragging
        if (!p.dragging) {
          const g = tracker.push({ t: now, x: h.palmX, y: h.palmY, open: h.open, peace: h.peace });
          if (g) cb.current.onGesture(g);
        }
        setHand({
          visible: true,
          x: p.x,
          y: p.y,
          open: h.open,
          pressed: p.pressed,
          dragging: p.dragging,
          twoHands,
          pinch: p.pressed ? 1 : h.pinch,
          peace: tracker.peaceProgress,
        });
      } catch (e) {
        console.warn('[Gestures] detection failed', e);
      }
    };

    setError('');
    loadLandmarker()
      .then(async (lmk) => {
        try {
          await video.play();
        } catch (playErr: any) {
          if (stopped || playErr?.name === 'AbortError') return;
          throw playErr;
        }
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
