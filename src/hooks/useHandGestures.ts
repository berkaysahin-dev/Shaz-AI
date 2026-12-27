import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { HandLandmarker as HandLandmarkerT, Landmark, NormalizedLandmark } from '@mediapipe/tasks-vision';
import { GestureTracker, type Gesture } from '../lib/gestureTracker';
import { HandPointer, PINCH, pinchClosed } from '../lib/handPointer';
import { invokeShaz } from '../lib/ipc';

export type { Gesture };

export type HandMode = 'pointer' | 'clutch' | 'scroll' | 'volume' | 'drag' | 'right';

export interface HandState {
  visible: boolean;
  /** Pointer position in window space, 0..1 */
  x: number;
  y: number;
  /** Raw mirrored fingertip coordinates (0..1) for calibration */
  rawX: number;
  rawY: number;
  open: boolean;
  pressed: boolean;
  dragging: boolean;
  clutched: boolean;
  twoHands: boolean;
  mode: HandMode;
  pinch: number;
  peace: number;
  /** Optional 21 mirrored landmarks when skeleton telemetry HUD is active */
  landmarks: { x: number; y: number }[] | null;
}

const HIDDEN: HandState = {
  visible: false, x: 0.5, y: 0.5, rawX: 0.5, rawY: 0.5, open: false, pressed: false,
  dragging: false, clutched: false, twoHands: false, mode: 'pointer', pinch: 0, peace: 0, landmarks: null,
};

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

function loadLandmarker(): Promise<HandLandmarkerT> {
  if (landmarkerPromise) return landmarkerPromise;
  landmarkerPromise = (async () => {
    const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
    const base = new URL('./', document.baseURI);
    const wasmDir = new URL('mediapipe', base).href;
    const modelUrl = new URL('models/hand_landmarker.task', base).href;
    const fileset = await FilesetResolver.forVisionTasks(wasmDir);
    let modelAssetBuffer: Uint8Array | undefined;

    // In packaged file:// builds with contextIsolation: true, read WASM + model via preload IPC
    if (location.protocol === 'file:') {
      const [wasmBuf, modelBuf] = await Promise.all([
        invokeShaz<Uint8Array | null>('read-mediapipe-asset', 'wasm').catch(() => null),
        invokeShaz<Uint8Array | null>('read-mediapipe-asset', 'model').catch(() => null),
      ]);
      if (wasmBuf) {
        const bytes = wasmBuf instanceof Uint8Array ? wasmBuf : new Uint8Array(wasmBuf as ArrayBuffer);
        fileset.wasmBinaryPath = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/wasm' }));
      }
      if (modelBuf) {
        modelAssetBuffer = modelBuf instanceof Uint8Array ? modelBuf : new Uint8Array(modelBuf as ArrayBuffer);
      }
    }

    const make = (delegate: 'GPU' | 'CPU') => HandLandmarker.createFromOptions(fileset, {
      baseOptions: modelAssetBuffer ? { modelAssetBuffer, delegate } : { modelAssetPath: modelUrl, delegate },
      runningMode: 'VIDEO',
      numHands: 2,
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

const MIN_HAND_SIZE = 0.03;
const PINCH_PREVIEW = 0.75;
const HOLD_MS = 250;
const FORGET_MS = 700;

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

function readHand(
  lm: NormalizedLandmark[],
  world: Landmark[] | undefined,
  wasPinched: boolean,
  wasMiddlePinched: boolean,
  wasRingPinched: boolean,
) {
  const wrist = lm[0];
  const size = Math.max(1e-3, dist(wrist, lm[9]));
  const inFrame = lm.every(p => p.x > 0.01 && p.x < 0.99 && p.y > 0.01 && p.y < 0.99);
  const fingers: [number, number][] = [[8, 6], [12, 10], [16, 14], [20, 18]];
  const ext = fingers.map(([tip, pip]) => dist(lm[tip], wrist) > dist(lm[pip], wrist) * 1.1);
  const extended = ext.filter(Boolean).length;
  const curled = fingers.map(([tip, pip]) => dist(lm[tip], wrist) < dist(lm[pip], wrist) * 1.05);
  const allCurled = curled.every(Boolean);

  const palmScale3 = world ? Math.max(1e-4, dist3(world[0], world[9])) : size;
  const ratio = world ? dist3(world[4], world[8]) / palmScale3 : dist(lm[4], lm[8]) / size;
  const middleRatio = world ? dist3(world[4], world[12]) / palmScale3 : dist(lm[4], lm[12]) / size;
  const ringRatio = world ? dist3(world[4], world[16]) / palmScale3 : dist(lm[4], lm[16]) / size;

  const pinched = inFrame && pinchClosed(ratio, wasPinched);
  const middlePinched = inFrame && !pinched && ext[0] && pinchClosed(middleRatio, wasMiddlePinched);
  const ringPinched = inFrame && !pinched && !middlePinched && ext[0] && ext[1] && pinchClosed(ringRatio, wasRingPinched);

  const pinch = Math.max(0, Math.min(1, (PINCH_PREVIEW - ratio) / (PINCH_PREVIEW - PINCH.press)));

  // Two-finger peace pose (index + middle up, ring + pinky curled, not pinched)
  const peace = inFrame && !pinched && !middlePinched && ext[0] && ext[1] && curled[2] && curled[3] && ratio >= PINCH.open;

  // Thumb-up / Thumb-down vs Closed Fist Clutch
  const thumbSpan = dist(lm[4], lm[5]);
  const thumbExtended = thumbSpan > size * 0.58;
  const thumbDy = lm[4].y - lm[2].y;
  const thumbUp = inFrame && allCurled && thumbExtended && thumbDy < -size * 0.34 && lm[4].y < lm[6].y - size * 0.1;
  const thumbDown = inFrame && allCurled && thumbExtended && thumbDy > size * 0.34 && lm[4].y > lm[18].y;
  const fist = inFrame && allCurled && !thumbUp && !thumbDown && !pinched;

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
    open: extended >= 3 && !pinched && !middlePinched && !ringPinched,
    peace,
    pinched,
    middlePinched,
    ringPinched,
    fist,
    thumbUp,
    thumbDown,
    pinch,
  };
}

export function useHandGestures(opts: {
  enabled: boolean;
  stream: MediaStream | null;
  direct?: boolean;
  pointerSpeed?: number;
  pointerSensitivity?: number;
  boxX?: [number, number];
  boxY?: [number, number];
  showSkeleton?: boolean;
  tr?: boolean;
  onGesture: (g: Gesture) => void;
  onClick: (x: number, y: number) => void;
  onDoubleClick?: (x: number, y: number) => void;
  onRightClick?: (x: number, y: number) => void;
  onPointerMove?: (x: number, y: number, clutched: boolean) => void;
  onDragStart?: (x: number, y: number) => void;
  onDragMove?: (dx: number, dy: number, x: number, y: number) => void;
  onDragEnd?: () => void;
  onScroll?: (deltaY: number) => void;
  onVolumeDial?: (deltaSteps: number, active: boolean) => void;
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
    if (!enabled || !stream) {
      setReady(false);
      setHand(h => ({ ...h, visible: false, pressed: false, dragging: false, clutched: false, twoHands: false, mode: 'pointer', pinch: 0, peace: 0, landmarks: null }));
      return;
    }
    let stopped = false;
    let raf = 0;
    let lastDetect = 0;
    let lastSeen = 0;
    let pinched = false;
    let middlePinched = false;
    let ringPinched = false;
    let prevPrimary: { x: number; y: number } | null = null;
    let twoHandSpan: number | null = null;

    // Air Volume Dial (ring-finger pinch + vertical motion)
    let volumeActive = false;
    let volumeAnchorY = 0;
    let volumeAcc = 0;

    // Two-finger Air Scroll (peace pose moving vertically)
    let scrollPrevY: number | null = null;
    let scrollActive = false;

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
      if (now - lastDetect < 24 || video.readyState < 2) return;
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
          scrollPrevY = null;
          scrollActive = false;
          if (volumeActive) {
            volumeActive = false;
            cb.current.onVolumeDial?.(0, false);
          }
          const gone = now - lastSeen;
          if (gone > FORGET_MS) { pointer.reset(); prevPrimary = null; }
          pinched = false;
          middlePinched = false;
          ringPinched = false;
          const shown = gone <= HOLD_MS && store.get().visible;
          if (!shown) {
            setHand(h => (h.visible ? { ...h, visible: false, pressed: false, dragging: false, clutched: false, twoHands: false, mode: 'pointer', pinch: 0, peace: 0, landmarks: null } : h));
          }
          log({ t: now, found: false, shown });
          return;
        }
        lastSeen = now;

        const validLm = validIndices.map(i => res.landmarks[i]);
        const pick = pickPrimary(validLm);
        const primaryIdx = validIndices[pick];
        const lm = res.landmarks[primaryIdx];
        const h = readHand(lm, res.worldLandmarks?.[primaryIdx], pinched, middlePinched, ringPinched);
        prevPrimary = { x: h.x, y: h.y };
        pinched = h.pinched;
        middlePinched = h.middlePinched;
        ringPinched = h.ringPinched;

        // Two-hand spread/pinch zoom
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

        // Air Volume Dial: thumb + ring finger pinch -> vertical drag smoothly steps Windows volume
        if (h.ringPinched) {
          if (!volumeActive) {
            volumeActive = true;
            volumeAnchorY = h.palmY;
            volumeAcc = 0;
            cb.current.onVolumeDial?.(0, true);
          } else {
            const dy = volumeAnchorY - h.palmY; // up = positive volume
            volumeAnchorY = h.palmY;
            volumeAcc += dy;
            const stepThreshold = 0.032;
            if (Math.abs(volumeAcc) >= stepThreshold) {
              const steps = Math.trunc(volumeAcc / stepThreshold);
              volumeAcc -= steps * stepThreshold;
              cb.current.onVolumeDial?.(steps, true);
            }
          }
        } else if (volumeActive) {
          volumeActive = false;
          volumeAcc = 0;
          cb.current.onVolumeDial?.(0, false);
        }

        // Air Scroll: peace fingers moving vertically (above 0.012 delta) smoothly scrolls
        if (h.peace && !volumeActive) {
          if (scrollPrevY !== null) {
            const dy = h.palmY - scrollPrevY;
            if (Math.abs(dy) > 0.011 || (scrollActive && Math.abs(dy) > 0.004)) {
              scrollActive = true;
              cb.current.onScroll?.(dy);
            }
          }
          scrollPrevY = h.palmY;
        } else {
          scrollPrevY = null;
          scrollActive = false;
        }

        const direct = !!cb.current.direct;
        const pt = direct ? cameraToWindow(h.x, h.y, video) : { x: h.x, y: h.y };
        const p = pointer.update({
          t: now,
          x: pt.x,
          y: pt.y,
          closed: h.pinched && !volumeActive,
          ratio: h.ratio,
          mapped: direct,
          speed: cb.current.pointerSpeed,
          sensitivity: cb.current.pointerSensitivity,
          boxX: cb.current.boxX,
          boxY: cb.current.boxY,
          clutch: h.fist || volumeActive,
          middleClosed: h.middlePinched && !volumeActive,
        });

        log({ t: now, found: true, x: +pt.x.toFixed(3), y: +pt.y.toFixed(3), size: +h.size.toFixed(3), pinch: +h.ratio.toFixed(3), pinched: h.pinched, inFrame: h.inFrame, click: !!(p.active && p.click), shown: p.active });
        if (!p.active) return;

        cb.current.onPointerMove?.(p.x, p.y, p.clutched || volumeActive || scrollActive);
        if (p.doubleClick && cb.current.onDoubleClick) {
          cb.current.onDoubleClick(p.doubleClick.x, p.doubleClick.y);
        } else if (p.click) {
          cb.current.onClick(p.click.x, p.click.y);
        }
        if (p.rightClick) cb.current.onRightClick?.(p.rightClick.x, p.rightClick.y);
        if (p.dragStart) cb.current.onDragStart?.(p.dragStart.x, p.dragStart.y);
        if (p.dragDelta) cb.current.onDragMove?.(p.dragDelta.dx, p.dragDelta.dy, p.x, p.y);
        if (p.dragEnd) cb.current.onDragEnd?.();

        if (!p.dragging && !volumeActive && !scrollActive) {
          const g = tracker.push({
            t: now,
            x: h.palmX,
            y: h.palmY,
            open: h.open,
            peace: h.peace,
            thumbUp: h.thumbUp,
            thumbDown: h.thumbDown,
          });
          if (g) cb.current.onGesture(g);
        }

        const mode: HandMode = volumeActive
          ? 'volume'
          : p.clutched
            ? 'clutch'
            : scrollActive
              ? 'scroll'
              : h.middlePinched
                ? 'right'
                : p.dragging
                  ? 'drag'
                  : 'pointer';

        setHand({
          visible: true,
          x: p.x,
          y: p.y,
          rawX: h.x,
          rawY: h.y,
          open: h.open,
          pressed: p.pressed,
          dragging: p.dragging,
          clutched: p.clutched,
          twoHands,
          mode,
          pinch: p.pressed ? 1 : h.pinch,
          peace: scrollActive ? 0 : tracker.peaceProgress,
          landmarks: cb.current.showSkeleton ? lm.map(pt => ({ x: 1 - pt.x, y: pt.y })) : null,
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
