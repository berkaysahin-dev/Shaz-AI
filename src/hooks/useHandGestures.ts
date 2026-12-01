import { useEffect, useRef, useState } from 'react';
import type { HandLandmarker as HandLandmarkerT, NormalizedLandmark } from '@mediapipe/tasks-vision';
import { GestureTracker, type Gesture } from '../lib/gestureTracker';

/**
 * Touch-free control through the webcam (on-device MediaPipe hand tracking, nothing
 * leaves the PC):
 *   swipe-left / swipe-right – move the hand sideways quickly
 *   palm                     – hold an open palm still for a moment
 *   wave                     – wave an open hand side to side
 */
export type { Gesture };

export interface HandState {
  visible: boolean;
  /** Palm position in mirrored screen space, 0..1 */
  x: number;
  y: number;
  open: boolean;
  /** 0..1 progress of a palm hold, for the on-screen ring */
  hold: number;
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

function readHand(lm: NormalizedLandmark[]) {
  const palm = [0, 5, 9, 13, 17].map(i => lm[i]);
  const cx = palm.reduce((s, p) => s + p.x, 0) / palm.length;
  const cy = palm.reduce((s, p) => s + p.y, 0) / palm.length;
  const wrist = lm[0];
  // A finger is extended when its tip is clearly farther from the wrist than its middle joint
  const extended = [[8, 6], [12, 10], [16, 14], [20, 18]].filter(([tip, pip]) => dist(lm[tip], wrist) > dist(lm[pip], wrist) * 1.12).length;
  // The camera image is mirrored on screen, so flip x to match what the user sees
  return { x: 1 - cx, y: cy, open: extended >= 4 };
}

export function useHandGestures(opts: { enabled: boolean; stream: MediaStream | null; onGesture: (g: Gesture) => void }) {
  const { enabled, stream } = opts;
  const onGestureRef = useRef(opts.onGesture);
  onGestureRef.current = opts.onGesture;
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [hand, setHand] = useState<HandState>({ visible: false, x: 0.5, y: 0.5, open: false, hold: 0 });

  useEffect(() => {
    if (!enabled || !stream) { setReady(false); setHand(h => ({ ...h, visible: false, hold: 0 })); return; }
    let stopped = false;
    let raf = 0;
    let busy = false;
    let lastDetect = 0;
    let lastUi = 0;
    const tracker = new GestureTracker();
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;

    const tick = (lmk: HandLandmarkerT) => {
      if (stopped) return;
      raf = requestAnimationFrame(() => tick(lmk));
      const now = performance.now();
      if (busy || now - lastDetect < 45 || video.readyState < 2) return;
      lastDetect = now;
      busy = true;
      try {
        const lm = lmk.detectForVideo(video, now).landmarks?.[0];
        if (!lm) {
          tracker.lost(now);
          if (now - lastUi > 90) { lastUi = now; setHand(h => (h.visible ? { ...h, visible: false, hold: 0 } : h)); }
          return;
        }
        const h = readHand(lm);
        const g = tracker.push({ t: now, ...h });
        if (g) onGestureRef.current(g);
        if (now - lastUi > 70 || g) { lastUi = now; setHand({ visible: true, x: h.x, y: h.y, open: h.open, hold: tracker.hold }); }
      } catch (e) {
        console.warn('[Gestures] detection failed', e);
      } finally {
        busy = false;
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

  return { ready, error, hand };
}
