import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { HandStore } from '../hooks/useHandGestures';
import { useHandState } from '../hooks/useHandGestures';
import './handPro.css';

const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

/* --------------------------------------------------------------------------
   Minimal Translucent Hand Skeleton Telemetry HUD
   -------------------------------------------------------------------------- */
export function HandSkeletonHud({
  store,
  visible,
  osAirMouse,
  tr,
}: {
  store: HandStore;
  visible: boolean;
  osAirMouse: boolean;
  tr: boolean;
}) {
  const hand = useHandState(store);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    if (!hand.visible || !hand.landmarks) return;
    const pts = hand.landmarks;

    ctx.lineWidth = 1.25;
    ctx.lineCap = 'round';
    ctx.strokeStyle = hand.clutched
      ? 'rgba(255, 255, 255, 0.28)'
      : hand.mode === 'volume'
        ? 'rgba(10, 132, 255, 0.72)'
        : hand.mode === 'right'
          ? 'rgba(255, 159, 10, 0.75)'
          : 'rgba(255, 255, 255, 0.52)';

    ctx.beginPath();
    for (const [a, b] of HAND_CONNECTIONS) {
      const pa = pts[a];
      const pb = pts[b];
      if (!pa || !pb) continue;
      ctx.moveTo(pa.x * w, pa.y * h);
      ctx.lineTo(pb.x * w, pb.y * h);
    }
    ctx.stroke();

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, isTip ? 2.6 : 1.5, 0, Math.PI * 2);
      if (i === 8) {
        ctx.fillStyle = hand.pressed ? '#0a84ff' : '#ffffff';
      } else if (i === 12 && hand.mode === 'right') {
        ctx.fillStyle = '#ff9f0a';
      } else if (i === 16 && hand.mode === 'volume') {
        ctx.fillStyle = '#30d158';
      } else {
        ctx.fillStyle = isTip ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.42)';
      }
      ctx.fill();
    }
  }, [hand, visible]);

  if (!visible) return null;

  const modeLabel = (() => {
    if (!hand.visible) return tr ? 'BEKLENİYOR' : 'IDLE';
    if (hand.mode === 'clutch') return tr ? 'KİLİTLİ' : 'CLUTCH';
    if (hand.mode === 'volume') return tr ? 'SES KADRANI' : 'VOLUME';
    if (hand.mode === 'scroll') return tr ? 'KAYDIRMA' : 'SCROLL';
    if (hand.mode === 'right') return tr ? 'SAĞ TIK' : 'R-CLICK';
    if (hand.mode === 'drag') return tr ? 'SÜRÜKLE' : 'DRAG';
    return osAirMouse ? 'OS AIR' : (tr ? 'İMLEÇ' : 'POINTER');
  })();

  return (
    <div className={`hp-skeleton ${hand.visible ? 'live' : ''}`} aria-hidden="true">
      <div className="hp-skel-head">
        <span className={`hp-skel-dot ${hand.visible ? (hand.clutched ? 'muted' : 'on') : ''}`} />
        <span className="hp-skel-mode">{modeLabel}</span>
      </div>
      <canvas ref={canvasRef} width={132} height={84} className="hp-skel-canvas" />
    </div>
  );
}

/* --------------------------------------------------------------------------
   Analog Air Volume Dial HUD (appears only while adjusting volume)
   -------------------------------------------------------------------------- */
export function AirVolumeDial({
  active,
  deltaAccum,
  tr,
}: {
  active: boolean;
  deltaAccum: number;
  tr: boolean;
}) {
  const norm = Math.max(-1, Math.min(1, deltaAccum / 12));
  const pct = Math.round(50 + norm * 50);
  const r = 34;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - pct / 100);

  return (
    <AnimatePresence>
      {active && (
        <motion.div
          className="hp-vol-dial"
          initial={{ opacity: 0, scale: 0.9, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.94, y: 6 }}
          transition={{ type: 'spring', bounce: 0, duration: 0.24 }}
          role="status"
          aria-live="polite"
        >
          <div className="hp-vol-ring">
            <svg width="84" height="84" viewBox="0 0 84 84" aria-hidden="true">
              <circle cx="42" cy="42" r={r} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="4.5" />
              <circle
                cx="42"
                cy="42"
                r={r}
                fill="none"
                stroke="#ffffff"
                strokeWidth="4.5"
                strokeLinecap="round"
                strokeDasharray={c}
                strokeDashoffset={offset}
                transform="rotate(-90 42 42)"
              />
            </svg>
            <div className="hp-vol-center">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
              </svg>
              <span>{deltaAccum > 0 ? `+${deltaAccum * 2}` : deltaAccum < 0 ? `${deltaAccum * 2}` : '0'}</span>
            </div>
          </div>
          <div className="hp-vol-label">{tr ? 'Hava Ses Kadranı' : 'Air Volume Dial'}</div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* --------------------------------------------------------------------------
   3-Second Comfort-Box Calibration Overlay
   -------------------------------------------------------------------------- */
export function HandCalibrationOverlay({
  open,
  store,
  onComplete,
  onReset,
  onClose,
  tr,
}: {
  open: boolean;
  store: HandStore;
  onComplete: (boxX: [number, number], boxY: [number, number]) => void;
  onReset: () => void;
  onClose: () => void;
  tr: boolean;
}) {
  const hand = useHandState(store);
  const [step, setStep] = useState<'tl' | 'br'>('tl');
  const [progress, setProgress] = useState(0);
  const tlRef = useRef<{ x: number; y: number } | null>(null);
  const holdStartRef = useRef<number | null>(null);
  const samplesRef = useRef<{ x: number; y: number }[]>([]);

  useEffect(() => {
    if (!open) {
      setStep('tl');
      setProgress(0);
      tlRef.current = null;
      holdStartRef.current = null;
      samplesRef.current = [];
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!hand.visible) {
      holdStartRef.current = null;
      samplesRef.current = [];
      setProgress(0);
      return;
    }

    const now = performance.now();
    if (!holdStartRef.current) {
      holdStartRef.current = now;
      samplesRef.current = [];
    }
    samplesRef.current.push({ x: hand.rawX, y: hand.rawY });
    const elapsed = now - holdStartRef.current;
    const pct = Math.min(1, elapsed / 1300);
    setProgress(pct);

    if (elapsed >= 1300 && samplesRef.current.length >= 6) {
      const avgX = samplesRef.current.reduce((s, p) => s + p.x, 0) / samplesRef.current.length;
      const avgY = samplesRef.current.reduce((s, p) => s + p.y, 0) / samplesRef.current.length;
      holdStartRef.current = null;
      samplesRef.current = [];
      setProgress(0);

      if (step === 'tl') {
        tlRef.current = { x: avgX, y: avgY };
        setStep('br');
      } else {
        const tl = tlRef.current || { x: 0.25, y: 0.2 };
        const x0 = Math.max(0.05, Math.min(tl.x, avgX));
        const x1 = Math.min(0.95, Math.max(tl.x, avgX));
        const y0 = Math.max(0.05, Math.min(tl.y, avgY));
        const y1 = Math.min(0.95, Math.max(tl.y, avgY));
        const finalBoxX: [number, number] = x1 - x0 >= 0.16 ? [x0, x1] : [0.25, 0.75];
        const finalBoxY: [number, number] = y1 - y0 >= 0.14 ? [y0, y1] : [0.20, 0.68];
        onComplete(finalBoxX, finalBoxY);
      }
    }
  }, [hand.rawX, hand.rawY, hand.visible, onComplete, open, step]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="hp-cal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <div className="hp-cal-card" onClick={(e) => e.stopPropagation()}>
            <div className={`hp-cal-corner ${step === 'tl' ? 'tl active' : 'br active'}`} />
            <div className="hp-cal-step">{step === 'tl' ? '1 / 2' : '2 / 2'}</div>
            <h3>{tr ? 'Rahat Alan Kalibrasyonu' : 'Comfort-Box Calibration'}</h3>
            <p>
              {step === 'tl'
                ? (tr ? 'Elinizi rahatça ulaştığınız ÜST-SOL konuma tutun (1.3 sn).' : 'Hold your hand comfortably at your TOP-LEFT reach (1.3s).')
                : (tr ? 'Şimdi rahatça ulaştığınız ALT-SAĞ konuma tutun (1.3 sn).' : 'Now hold your hand comfortably at your BOTTOM-RIGHT reach (1.3s).')}
            </p>
            <div className="hp-cal-bar">
              <div className="hp-cal-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
            <div className="hp-cal-actions">
              <button className="btn btn-secondary btn-sm" onClick={() => { onReset(); onClose(); }}>
                {tr ? 'Varsayılana Sıfırla' : 'Reset Default'}
              </button>
              <button className="btn btn-plain btn-sm" onClick={onClose}>
                {tr ? 'Vazgeç' : 'Cancel'}
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
