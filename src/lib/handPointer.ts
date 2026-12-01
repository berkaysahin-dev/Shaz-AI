// Air mouse: the hand moves an on-screen pointer, closing the fingers clicks.
// Pure logic (no camera) so it can be tested with synthetic hand paths.

export interface PointerSample {
  /** Milliseconds, monotonic */
  t: number;
  /** Knuckle point in mirrored camera space, 0..1 (stays put while the fingers close) */
  x: number;
  y: number;
  /** Thumb and index tips touching, or a fist */
  closed: boolean;
}

export interface PointerState {
  /** Pointer position in window space, 0..1 */
  x: number;
  y: number;
  pressed: boolean;
  /** Set on the frame a click happens, at the spot the user aimed at before closing the hand */
  click: { x: number; y: number } | null;
}

export const POINTER_TUNING = {
  // Only the middle of the camera frame is needed to reach every corner of the window
  boxX: [0.18, 0.82] as [number, number],
  boxY: [0.14, 0.72] as [number, number],
  /** Smoothing: lower = steadier, higher = snappier */
  minAlpha: 0.18,
  maxAlpha: 0.65,
  /** Speed (window widths per second) at which smoothing reaches maxAlpha */
  fastSpeed: 1.6,
  /** The hand must be open this long before a close counts as a click */
  armMs: 180,
  /** Clicks land where the pointer was this long before the fingers closed */
  aimLagMs: 140,
  debounceMs: 380,
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export function mapToWindow(x: number, y: number): { x: number; y: number } {
  const [x0, x1] = POINTER_TUNING.boxX;
  const [y0, y1] = POINTER_TUNING.boxY;
  return { x: clamp01((x - x0) / (x1 - x0)), y: clamp01((y - y0) / (y1 - y0)) };
}

export class HandPointer {
  private px = 0.5;
  private py = 0.5;
  private lastT = 0;
  private started = false;
  private trail: { t: number; x: number; y: number }[] = [];
  private openSince = 0;
  private pressed = false;
  private lastClick = -Infinity;

  reset() {
    this.started = false;
    this.trail.length = 0;
    this.openSince = 0;
    this.pressed = false;
  }

  update(s: PointerSample): PointerState {
    const T = POINTER_TUNING;
    const target = mapToWindow(s.x, s.y);

    if (!this.started) {
      this.px = target.x;
      this.py = target.y;
      this.started = true;
    } else if (!this.pressed) {
      // Adaptive smoothing: steady when the hand is nearly still, responsive when it moves.
      // While the fingers are closed the pointer is held still so the click does not slide.
      const dt = Math.max(1, s.t - this.lastT) / 1000;
      const speed = Math.hypot(target.x - this.px, target.y - this.py) / dt;
      const k = Math.min(1, speed / T.fastSpeed);
      const alpha = T.minAlpha + (T.maxAlpha - T.minAlpha) * k;
      this.px += (target.x - this.px) * alpha;
      this.py += (target.y - this.py) * alpha;
    }
    this.lastT = s.t;
    this.trail.push({ t: s.t, x: this.px, y: this.py });
    while (this.trail.length && s.t - this.trail[0].t > 600) this.trail.shift();

    let click: PointerState['click'] = null;
    if (!s.closed) {
      if (!this.openSince) this.openSince = s.t;
      this.pressed = false;
    } else if (!this.pressed) {
      this.pressed = true;
      const armed = this.openSince && s.t - this.openSince >= T.armMs;
      if (armed && s.t - this.lastClick >= T.debounceMs) {
        // Closing the fingers drags the knuckles a little: aim at where the pointer was just before
        const aim = [...this.trail].reverse().find(p => s.t - p.t >= T.aimLagMs) || this.trail[0];
        click = { x: aim.x, y: aim.y };
        this.px = aim.x;
        this.py = aim.y;
        this.lastClick = s.t;
      }
      this.openSince = 0;
    }
    return { x: this.px, y: this.py, pressed: this.pressed, click };
  }
}
