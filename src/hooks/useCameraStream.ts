import { useEffect, useState } from 'react';

/**
 * One shared webcam stream for the mirror background and hand tracking.
 * Opened while `active` is true and released (camera light off) as soon as it is not.
 */
export function useCameraStream(active: boolean) {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let opened: MediaStream | null = null;
    setError('');
    navigator.mediaDevices
      .getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user', frameRate: { ideal: 30 } }, audio: false })
      .then(s => {
        if (cancelled) { s.getTracks().forEach(t => t.stop()); return; }
        opened = s;
        setStream(s);
      })
      .catch((e: any) => {
        if (cancelled) return;
        const denied = e?.name === 'NotAllowedError' || e?.name === 'SecurityError';
        const missing = e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError';
        setError(denied
          ? 'Kamera izni verilmedi. Windows Ayarlar › Gizlilik › Kamera’dan izin verin.'
          : missing ? 'Kamera bulunamadı.' : `Kamera açılamadı: ${e?.message || e}`);
      });
    return () => {
      cancelled = true;
      opened?.getTracks().forEach(t => t.stop());
      setStream(null);
    };
  }, [active]);

  return { stream, error };
}
