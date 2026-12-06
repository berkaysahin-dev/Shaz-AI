import { useCallback, useEffect, useState } from 'react';

/** Waits between attempts when the camera is missing or busy (it may still be starting up). */
const RETRY_MS = [600, 1200, 2500, 5000, 8000];

/** First attempt asks for HD; later ones accept whatever the camera offers. */
const CONSTRAINTS: MediaStreamConstraints[] = [
  { video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false },
  { video: true, audio: false },
];

const isPermErr = (e: any) => e?.name === 'NotAllowedError' || e?.name === 'SecurityError';

async function openCameraCandidate(): Promise<MediaStream> {
  let lastErr: any = null;
  for (const c of CONSTRAINTS) {
    try {
      return await navigator.mediaDevices.getUserMedia(c);
    } catch (e: any) {
      lastErr = e;
      if (isPermErr(e)) throw e;
    }
  }
  // If default video failed (e.g. virtual or IR camera picked first), try each concrete camera
  if (navigator.mediaDevices?.enumerateDevices) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter(d => d.kind === 'videoinput' && d.deviceId);
      for (const cam of cams) {
        try {
          return await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: cam.deviceId } }, audio: false });
        } catch (e: any) {
          lastErr = e;
          if (isPermErr(e)) throw e;
        }
      }
    } catch (e: any) {
      if (isPermErr(e)) throw e;
    }
  }
  throw lastErr ?? new DOMException('No camera found', 'NotFoundError');
}

function describe(e: any, tr: boolean): string {
  const name = e?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return tr
      ? 'Kamera izni kapalı. Windows Ayarlar › Gizlilik ve güvenlik › Kamera’da “Masaüstü uygulamalarının kameraya erişmesine izin ver”i açın.'
      : 'Camera access is off. In Windows Settings › Privacy & security › Camera, turn on “Let desktop apps access your camera”.';
  }
  if (name === 'NotReadableError' || name === 'AbortError' || name === 'TrackStartError') {
    return tr
      ? 'Kamera başka bir uygulama tarafından kullanılıyor (Teams, Zoom, tarayıcı…). O uygulamayı kapatın.'
      : 'The camera is in use by another app (Teams, Zoom, a browser…). Close that app.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') {
    return tr
      ? 'Kamera bulunamadı. Kameranın bağlı olduğundan ve klavyedeki kamera tuşuyla ya da kapağıyla kapatılmadığından emin olun.'
      : 'No camera found. Make sure it is connected and not turned off with the keyboard camera key or a privacy shutter.';
  }
  return tr ? `Kamera açılamadı (${name || 'hata'}): ${e?.message || e}` : `Could not open the camera (${name || 'error'}): ${e?.message || e}`;
}

/**
 * One shared webcam stream for the mirror background, hand tracking and camera analysis.
 * Opened while `active` is true and released (camera light off) as soon as it is not.
 * Keeps retrying while the camera is missing or busy, e.g. right after Windows starts.
 */
export function useCameraStream(active: boolean, tr = true) {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState('');
  const [errorObj, setErrorObj] = useState<any>(null);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => setAttempt(a => a + 1), []);

  useEffect(() => {
    if (!active) { setError(''); setErrorObj(null); return; }
    let cancelled = false;
    let opened: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;

    const open = async () => {
      if (cancelled || opened) return;
      if (timer) { clearTimeout(timer); timer = null; }
      try {
        const s = await openCameraCandidate();
        if (cancelled) { s.getTracks().forEach(t => t.stop()); return; }
        opened = s;
        tries = 0;
        setError('');
        setErrorObj(null);
        setStream(s);
        // Camera unplugged or switched off: drop the stream and look for it again
        s.getVideoTracks().forEach(t => t.addEventListener('ended', () => {
          if (cancelled || opened !== s) return;
          opened = null;
          setStream(null);
          schedule();
        }));
        return;
      } catch (lastErr: any) {
        if (cancelled) return;
        console.warn('[Camera] open failed', lastErr?.name, lastErr?.message);
        const perm = isPermErr(lastErr);
        // Wait through the first quick warmup retry before flashing "Camera not found"
        if (perm || tries >= 1) {
          setErrorObj(lastErr);
          setError(describe(lastErr, tr));
        }
        if (!perm) schedule();
      }
    };

    const schedule = () => {
      if (cancelled || timer) return;
      timer = setTimeout(() => { timer = null; void open(); }, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
    };

    // A camera that appears later (USB plugged in, driver ready, camera key pressed) is picked up at once
    const onDeviceChange = () => { if (!opened) { tries = 0; void open(); } };
    navigator.mediaDevices.addEventListener?.('devicechange', onDeviceChange);
    setError('');
    void open();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      navigator.mediaDevices.removeEventListener?.('devicechange', onDeviceChange);
      opened?.getTracks().forEach(t => t.stop());
      setStream(null);
    };
    // tr is read through describe() when an error happens; a language switch re-labels below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, attempt]);

  // Keep the message in the current UI language
  useEffect(() => { if (errorObj) setError(describe(errorObj, tr)); }, [tr, errorObj]);

  return { stream, error, retry };
}
