// Air mouse: the hand moves an on-screen pointer, closing the fingers clicks.
// Pure logic (no camera) so it can be tested with synthetic, noisy hand paths.

export interface PointerSample {
  /** Milliseconds, monotonic */
  t: number;
  /** Pointer point in mirrored camera space, 0..1 (or already window-mapped when `mapped` is true) */
  x: number;
  y: number;
  /** Raw per-frame reading: thumb and index tips touching (see pinchClosed) */
  closed: boolean;
  /** Thumb-to-index distance over palm length; only a pinch from a clearly open hand clicks */
  ratio?: number;
  /** When true, x/y are already exact window coordinates (skip boxX/boxY remapping) */
  mapped?: boolean;
  /** Cursor travel speed multiplier (0.5..2.0, default 1.0) */
  speed?: number;
  /** Filter responsiveness / sensitivity multiplier (0.5..2.0, default 1.0) */
  sensitivity?: number;
  /** Optional calibrated comfort box in mirrored camera space */
  boxX?: [number, number];
  boxY?: [number, number];
  /** Closed-fist clutch: freezes cursor in place so the user can reposition their hand */
  clutch?: boolean;
  /** Secondary pinch (thumb + middle tip): triggers right-click */
  middleClosed?: boolean;
}

/**
 * Pinch thresholds on thumb-to-index distance over palm length (3D world landmarks).
 * Measured on a real webcam: a deliberate pinch reads 0.1–0.25, a relaxed or half-curled
 * hand drifts around 0.3–0.45, an open hand 0.5+.
 */
export const PINCH = {
  press: 0.27,
  release: 0.45,
  /** The hand counts as clearly open above this; a click needs it shortly before the pinch */
  open: 0.50,
};

/** Hysteresis on the pinch ratio, one frame at a time. */
export function pinchClosed(ratio: number, wasClosed: boolean): boolean {
  return wasClosed ? ratio < PINCH.release : ratio < PINCH.press;
}

export interface PointerState {
  /** False until the hand has been tracked steadily for a moment */
  active: boolean;
  /** Pointer position in window space, 0..1 */
  x: number;
  y: number;
  pressed: boolean;
  /** True once a pinch transitions into a deliberate drag */
  dragging: boolean;
  /** True while cursor is frozen by a fist clutch */
  clutched: boolean;
  /** Set on the frame a click happens, at the spot the user aimed at before closing the hand */
  click: { x: number; y: number } | null;
  /** Set when two deliberate clicks happen within doubleClickMs */
  doubleClick: { x: number; y: number } | null;
  /** Set when a deliberate middle-finger pinch triggers a right-click */
  rightClick: { x: number; y: number } | null;
  /** Set on the frame a pinch-drag begins */
  dragStart: { x: number; y: number } | null;
  /** Per-frame movement delta in window space while dragging */
  dragDelta: { dx: number; dy: number } | null;
  /** True on the frame a pinch-drag releases */
  dragEnd: boolean;
}

export const POINTER_TUNING = {
  // Only the comfortable middle of the camera frame is needed to reach every corner of the window.
  // Kept well inside the frame so reaching edges never pushes fingers out of view.
  boxX: [0.25, 0.75] as [number, number],
  boxY: [0.20, 0.68] as [number, number],
  // One Euro filter (window units / Hz): low cutoff kills jitter on a still hand,
  // beta lets fast moves through without lag. No dead zone: it makes the pointer stick and jump.
  minCutoff: 0.62,
  beta: 2.35,
  dCutoff: 1.0,
  /** The hand must be tracked this long before the pointer appears and can click */
  settleMs: 220,
  /** A pinch must last this long to count (single-frame misreads are ignored) */
  closeMs: 65,
  /** ...and the hand must have been open at least this long before it */
  armMs: 150,
  /** ...and clearly open (ratio above PINCH.open) no longer ago than this: a deliberate pinch is quick */
  intentMs: 1200,
  /** A gap in tracking longer than this disarms clicking until the hand is seen open again */
  gapMs: 150,
  /** A pinch that starts while the hand is sweeping faster than this (windows/s) is not a click */
  maxClickSpeed: 1.25,
  /** The pointer holds still this long after a press unless the user intentionally drags */
  freezeMs: 320,
  /** Hand movement (window units) while pinched that switches from click-hold into pinch-drag */
  dragThreshold: 0.028,
  /** An open hand must last this long to release a press */
  releaseMs: 120,
  /** Clicks land where the pointer was this long before the fingers started closing */
  aimLagMs: 65,
  debounceMs: 320,
  /** Two clicks within this window trigger a double-click */
  doubleClickMs: 520,
  /** Middle-finger pinch hold duration before right-click triggers */
  rightClickMs: 85,
  rightDebounceMs: 480,
  /** Fist hold duration before clutch freezes the pointer */
  clutchMs: 170,
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export function mapToWindow(
  x: number,
  y: number,
  speed = 1,
  boxX: [number, number] = POINTER_TUNING.boxX,
  boxY: [number, number] = POINTER_TUNING.boxY,
): { x: number; y: number } {
  const [x0, x1] = boxX;
  const [y0, y1] = boxY;
  const cx = (x0 + x1) * 0.5;
  const cy = (y0 + y1) * 0.5;
  const hw = (Math.max(0.14, x1 - x0) * 0.5) / Math.max(0.4, Math.min(2.5, speed));
  const hh = (Math.max(0.14, y1 - y0) * 0.5) / Math.max(0.4, Math.min(2.5, speed));
  return { x: clamp01((x - (cx - hw)) / (2 * hw)), y: clamp01((y - (cy - hh)) / (2 * hh)) };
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
  snap(v: number) { this.x = v; this.dx = 0; }
  filter(v: number, dt: number, minCutoff = POINTER_TUNING.minCutoff, beta = POINTER_TUNING.beta): number {
    const T = POINTER_TUNING;
    if (this.x === null) { this.x = v; return v; }
    const rawDx = (v - this.x) / dt;
    this.dx += smoothingFactor(dt, T.dCutoff) * (rawDx - this.dx);
    const cutoff = minCutoff + beta * Math.abs(this.dx);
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
  private dragging = false;
  private dragArmed = false;
  private dragAnchor = { x: 0.5, y: 0.5 };
  private openSince = 0;
  private closedSince = 0;
  private lastClick = -Infinity;
  private prevClickAt = -Infinity;
  private lastOpenRun = 0;
  private pressedAt = 0;
  private lastWideOpen = -Infinity;

  // Clutch (fist freeze) & right-click (middle pinch) states
  private clutchSince = 0;
  private clutched = false;
  private clutchOffset = { x: 0, y: 0 };
  private middleSince = 0;
  private rightPressed = false;
  private lastRightClick = -Infinity;

  private speedAround(t: number): number {
    const pts = this.trail.filter(p => p.t >= t - 150);
    let max = 0;
    for (let i = 1; i < pts.length; i++) {
      const j = Math.max(0, i - 3);
      max = Math.max(max, Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) / Math.max(0.033, (pts[i].t - pts[j].t) / 1000));
    }
    return max;
  }

  reset() {
    this.fx.reset();
    this.fy.reset();
    this.firstSeen = 0;
    this.trail.length = 0;
    this.pressed = false;
    this.dragging = false;
    this.dragArmed = false;
    this.openSince = 0;
    this.closedSince = 0;
    this.lastOpenRun = 0;
    this.lastWideOpen = -Infinity;
    this.clutchSince = 0;
    this.clutched = false;
    this.clutchOffset = { x: 0, y: 0 };
    this.middleSince = 0;
    this.rightPressed = false;
  }

  update(s: PointerSample): PointerState {
    const T = POINTER_TUNING;
    if (!this.firstSeen) this.firstSeen = s.t;
    if (this.lastT && s.t - this.lastT > T.gapMs) {
      this.openSince = 0;
      this.lastOpenRun = 0;
      this.closedSince = 0;
      this.lastWideOpen = -Infinity;
      this.dragging = false;
      this.dragArmed = false;
      this.clutchSince = 0;
      this.clutched = false;
      this.middleSince = 0;
      this.rightPressed = false;
    }

    const ratio = s.ratio ?? (s.closed ? 0.1 : 0.9);
    if (ratio >= PINCH.open) this.lastWideOpen = s.t;
    const dt = Math.max(0.008, (s.t - (this.lastT || s.t - 33)) / 1000);
    this.lastT = s.t;

    const speed = Math.max(0.4, Math.min(2.5, s.speed ?? 1));
    const sens = Math.max(0.4, Math.min(2.5, s.sensitivity ?? 1));
    const rawTarget = s.mapped
      ? {
          x: clamp01(0.5 + (s.x - 0.5) * speed),
          y: clamp01(0.5 + (s.y - 0.5) * speed),
        }
      : mapToWindow(s.x, s.y, speed, s.boxX ?? T.boxX, s.boxY ?? T.boxY);

    // Handle Fist Clutch: freezes pointer at pre-fist position while hand repositions
    if (s.clutch && !this.dragging) {
      if (!this.clutchSince) this.clutchSince = s.t;
      if (!this.clutched && s.t - this.clutchSince >= T.clutchMs) {
        const anchorT = this.clutchSince - 40;
        const anchor = [...this.trail].reverse().find(p => p.t <= anchorT) || { x: this.px, y: this.py };
        this.px = anchor.x;
        this.py = anchor.y;
        this.fx.snap(this.px);
        this.fy.snap(this.py);
        this.clutched = true;
        this.pressed = false;
        this.dragArmed = false;
        this.closedSince = 0;
      }
    } else {
      if (this.clutched) {
        // Re-anchor smoothly where the cursor stayed frozen, clamped softly to avoid drift traps
        this.clutchOffset = {
          x: Math.max(-0.35, Math.min(0.35, this.px - rawTarget.x)),
          y: Math.max(-0.35, Math.min(0.35, this.py - rawTarget.y)),
        };
        this.fx.snap(this.px);
        this.fy.snap(this.py);
      }
      this.clutchSince = 0;
      this.clutched = false;
    }

    // Gently decay clutch offset as user moves so edges remain 100% reachable
    if (!this.clutched && (Math.abs(this.clutchOffset.x) > 0.001 || Math.abs(this.clutchOffset.y) > 0.001)) {
      const decay = Math.max(0, 1 - dt * 0.45);
      this.clutchOffset.x *= decay;
      this.clutchOffset.y *= decay;
    }

    const target = {
      x: clamp01(rawTarget.x + this.clutchOffset.x),
      y: clamp01(rawTarget.y + this.clutchOffset.y),
    };

    const minCut = (s.mapped ? 1.4 : T.minCutoff) * sens;
    const beta = (s.mapped ? 4.0 : T.beta) * sens;
    const fx = this.clutched ? this.px : this.fx.filter(target.x, dt, minCut, beta);
    const fy = this.clutched ? this.py : this.fy.filter(target.y, dt, minCut, beta);
    const prevPx = this.px;
    const prevPy = this.py;

    const active = s.t - this.firstSeen >= T.settleMs;

    let click: PointerState['click'] = null;
    let doubleClick: PointerState['doubleClick'] = null;
    let rightClick: PointerState['rightClick'] = null;
    let dragStart: PointerState['dragStart'] = null;
    let dragDelta: PointerState['dragDelta'] = null;
    let dragEnd = false;

    if (!this.clutched) {
      // Secondary middle-finger pinch -> Right-click
      if (s.middleClosed && !s.closed && !this.pressed) {
        if (!this.middleSince) this.middleSince = s.t;
        if (!this.rightPressed && active && s.t - this.middleSince >= T.rightClickMs && s.t - this.lastRightClick >= T.rightDebounceMs) {
          this.rightPressed = true;
          this.lastRightClick = s.t;
          rightClick = { x: this.px, y: this.py };
        }
      } else {
        this.middleSince = 0;
        this.rightPressed = false;
      }

      // Primary thumb-index pinch -> Click / Double-Click / Drag
      if (s.closed) {
        this.openSince = 0;
        if (!this.closedSince) this.closedSince = s.t;
        if (!this.pressed && s.t - this.closedSince >= T.closeMs) {
          const armedFor = this.lastOpenRun;
          const calm = this.speedAround(this.closedSince) <= T.maxClickSpeed;
          const deliberate = this.closedSince - this.lastWideOpen <= T.intentMs;
          if (active && calm && deliberate && armedFor >= T.armMs && s.t - this.lastClick >= T.debounceMs) {
            this.pressed = true;
            this.pressedAt = s.t;
            const aimT = this.closedSince - T.aimLagMs;
            const aim = [...this.trail].reverse().find(p => p.t <= aimT) || this.trail[0] || { x: fx, y: fy };
            click = { x: aim.x, y: aim.y };
            if (s.t - this.prevClickAt <= T.doubleClickMs) {
              doubleClick = { x: aim.x, y: aim.y };
              this.prevClickAt = -Infinity;
            } else {
              this.prevClickAt = s.t;
            }
            this.px = aim.x;
            this.py = aim.y;
            this.lastClick = s.t;
            this.dragArmed = true;
            this.dragAnchor = { x: aim.x, y: aim.y };
          }
        }
      } else {
        if (!this.openSince) this.openSince = s.t;
        this.lastOpenRun = s.t - this.openSince;
        this.closedSince = 0;
        if (this.pressed && s.t - this.openSince >= T.releaseMs) {
          this.pressed = false;
          this.dragArmed = false;
          if (this.dragging) {
            this.dragging = false;
            dragEnd = true;
          }
        }
      }

      if (this.pressed && this.dragArmed && !this.dragging) {
        const moved = Math.hypot(fx - this.dragAnchor.x, fy - this.dragAnchor.y);
        if (moved >= T.dragThreshold) {
          this.dragging = true;
          dragStart = { x: this.dragAnchor.x, y: this.dragAnchor.y };
        }
      }

      if (!this.pressed || this.dragging || s.t - this.pressedAt > T.freezeMs) {
        this.px = fx;
        this.py = fy;
      }

      if (this.dragging) {
        const dx = this.px - prevPx;
        const dy = this.py - prevPy;
        if (Math.abs(dx) > 1e-5 || Math.abs(dy) > 1e-5) {
          dragDelta = { dx, dy };
        }
      }
    }

    this.trail.push({ t: s.t, x: this.px, y: this.py });
    while (this.trail.length && s.t - this.trail[0].t > 800) this.trail.shift();

    return {
      active,
      x: this.px,
      y: this.py,
      pressed: this.pressed,
      dragging: this.dragging,
      clutched: this.clutched,
      click,
      doubleClick,
      rightClick,
      dragStart,
      dragDelta,
      dragEnd,
    };
  }
}
