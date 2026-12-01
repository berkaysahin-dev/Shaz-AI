// Air mouse: the hand moves an on-screen pointer, closing the fingers clicks.
// Pure logic (no camera) so it can be tested with synthetic, noisy hand paths.

export interface PointerSample {
  /** Milliseconds, monotonic */
  t: number;
  /** Knuckle point in mirrored camera space, 0..1 (stays put while the fingers close) */
  x: number;
  y: number;
  /** Raw per-frame reading: thumb and index tips touching, or a fist */
  closed: boolean;
}

export interface PointerState {
  /** False until the hand has been tracked steadily for a moment */
  active: boolean;
  /** Pointer position in window space, 0..1 */
  x: number;
  y: number;
  pressed: boolean;
  /** Set on the frame a click happens, at the spot the user aimed at before closing the hand */
  click: { x: number; y: number } | null;
}

export const POINTER_TUNING = {
  // Only the middle of the camera frame is needed to reach every corner of the window
  boxX: [0.2, 0.8] as [number, number],
  boxY: [0.16, 0.7] as [number, number],
  // One Euro filter (window units / Hz): low cutoff kills jitter on a still hand,
  // beta lets fast moves through without lag
  minCutoff: 0.9,
  beta: 2.4,
  dCutoff: 1.0,
  /** Moves smaller than this (window units) are camera noise: the pointer stays put */
  deadZone: 0.0045,
  /** The hand must be tracked this long before the pointer appears and can click */
  settleMs: 260,
  /** A close must last this long to count (single-frame misreads are ignored) */
  closeMs: 90,
  /** ...and the hand must have been open at least this long before it */
  armMs: 260,
  /** An open hand must last this long to release a press */
  releaseMs: 140,
  /** Clicks land where the pointer was this long before the fingers started closing */
  aimLagMs: 120,
  debounceMs: 450,
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export function mapToWindow(x: number, y: number): { x: number; y: number } {
  const [x0, x1] = POINTER_TUNING.boxX;
  const [y0, y1] = POINTER_TUNING.boxY;
  return { x: clamp01((x - x0) / (x1 - x0)), y: clamp01((y - y0) / (y1 - y0)) };
}

const smoothingFactor = (dt: number, cutoff: number) => {
  const r = 2 * Math.PI * cutoff * dt;
  return r / (r + 1);
};

/** One Euro filter for one axis (Casiez et al.): adaptive low-pass for noisy pointers. */
class OneEuro {
  private x: number | null = null;
  private dx = 0;
  reset() { this.x = null; this.dx = 0; }
  filter(v: number, dt: number): number {
    const T = POINTER_TUNING;
    if (this.x === null) { this.x = v; return v; }
    const rawDx = (v - this.x) / dt;
    this.dx += smoothingFactor(dt, T.dCutoff) * (rawDx - this.dx);
    const cutoff = T.minCutoff + T.beta * Math.abs(this.dx);
    this.x += smoothingFactor(dt, cutoff) * (v - this.x);
    return this.x;
  }
}

export class HandPointer {
  private fx = new OneEuro();
  private fy = new OneEuro();
  private px = 0.5;
  private py = 0.5;
  private lastT = 0;
  private firstSeen = 0;
  private trail: { t: number; x: number; y: number }[] = [];
  private pressed = false;
  private openSince = 0;
  private closedSince = 0;
  private lastClick = -Infinity;
  /** How long the hand was open before the current close began */
  private lastOpenRun = 0;

  reset() {
    this.fx.reset();
    this.fy.reset();
    this.firstSeen = 0;
    this.trail.length = 0;
    this.pressed = false;
    this.openSince = 0;
    this.closedSince = 0;
    this.lastOpenRun = 0;
  }

  update(s: PointerSample): PointerState {
    const T = POINTER_TUNING;
    if (!this.firstSeen) this.firstSeen = s.t;
    const dt = Math.max(0.008, (s.t - (this.lastT || s.t - 33)) / 1000);
    this.lastT = s.t;

    const target = mapToWindow(s.x, s.y);
    const fx = this.fx.filter(target.x, dt);
    const fy = this.fy.filter(target.y, dt);
    // Frozen while pressed, so closing the fingers never drags the pointer off the button
    if (!this.pressed && (this.trail.length === 0 || Math.hypot(fx - this.px, fy - this.py) > T.deadZone)) {
      this.px = fx;
      this.py = fy;
    }
    this.trail.push({ t: s.t, x: this.px, y: this.py });
    while (this.trail.length && s.t - this.trail[0].t > 800) this.trail.shift();

    const active = s.t - this.firstSeen >= T.settleMs;

    // Debounced open/closed: one odd frame never changes the state
    let click: PointerState['click'] = null;
    if (s.closed) {
      this.openSince = 0;
      if (!this.closedSince) this.closedSince = s.t;
      if (!this.pressed && s.t - this.closedSince >= T.closeMs) {
        this.pressed = true;
        const armedFor = this.lastOpenRun;
        if (active && armedFor >= T.armMs && s.t - this.lastClick >= T.debounceMs) {
          // Aim at where the pointer was just before the fingers began to close
          const aimT = this.closedSince - T.aimLagMs;
          const aim = [...this.trail].reverse().find(p => p.t <= aimT) || this.trail[0];
          click = { x: aim.x, y: aim.y };
          this.px = aim.x;
          this.py = aim.y;
          this.lastClick = s.t;
        }
      }
    } else {
      if (!this.openSince) this.openSince = s.t;
      this.lastOpenRun = s.t - this.openSince;
      this.closedSince = 0;
      if (this.pressed && s.t - this.openSince >= T.releaseMs) this.pressed = false;
    }
    return { active, x: this.px, y: this.py, pressed: this.pressed, click };
  }
}
