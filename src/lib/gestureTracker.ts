// Turns a stream of palm positions into gestures. Pure logic (no camera, no MediaPipe)
// so it can be tested with synthetic hand paths.

export type Gesture = 'swipe-left' | 'swipe-right' | 'palm' | 'wave' | 'peace' | 'thumb-up' | 'thumb-down';

export interface HandSample {
  /** Milliseconds, monotonic */
  t: number;
  /** Palm centre in mirrored screen space, 0..1 */
  x: number;
  y: number;
  /** All four fingers extended */
  open: boolean;
  /** Two-finger victory/peace pose (index + middle up, ring + pinky curled) */
  peace?: boolean;
  /** Thumb pointing clearly upward with all other fingers curled */
  thumbUp?: boolean;
  /** Thumb pointing clearly downward with all other fingers curled */
  thumbDown?: boolean;
}

export const GESTURE_TUNING = {
  swipeWindowMs: 400,
  swipeMinDx: 0.3,
  waveWindowMs: 1300,
  waveStep: 0.035,
  waveReversals: 3,
  holdMs: 750,
  holdStill: 0.05,
  peaceHoldMs: 360,
  thumbHoldMs: 420,
  cooldownMs: 1100,
  lostAfterMs: 260,
  rearmClosedMs: 300,
};

export class GestureTracker {
  private readonly opts: { palm?: boolean };
  constructor(opts: { palm?: boolean } = {}) { this.opts = opts; }

  private history: HandSample[] = [];
  private cooldownUntil = 0;
  private palmLatched = false;
  private peaceLatched = false;
  private thumbLatched = false;
  private notOpenSince = 0;
  private notPeaceSince = 0;
  private notThumbSince = 0;
  private lastSeen = 0;
  /** 0..1 progress of the current palm hold, for the UI ring */
  hold = 0;
  /** 0..1 progress of the current two-finger hold, for opening the radial hub */
  peaceProgress = 0;
  /** 0..1 progress of thumb-up / thumb-down hold */
  thumbProgress = 0;

  lost(t: number) {
    this.hold = 0;
    this.peaceProgress = 0;
    this.thumbProgress = 0;
    if (t - this.lastSeen > GESTURE_TUNING.lostAfterMs) {
      this.history.length = 0;
      this.palmLatched = false;
      this.peaceLatched = false;
      this.thumbLatched = false;
    }
  }

  push(s: HandSample): Gesture | null {
    const T = GESTURE_TUNING;
    this.lastSeen = s.t;
    this.history.push(s);
    while (this.history.length && s.t - this.history[0].t > T.waveWindowMs + 200) this.history.shift();

    if (!s.open) {
      if (!this.notOpenSince) this.notOpenSince = s.t;
      if (s.t - this.notOpenSince > T.rearmClosedMs) this.palmLatched = false;
    } else this.notOpenSince = 0;

    if (!s.peace) {
      if (!this.notPeaceSince) this.notPeaceSince = s.t;
      if (s.t - this.notPeaceSince > T.rearmClosedMs) this.peaceLatched = false;
    } else this.notPeaceSince = 0;

    if (!s.thumbUp && !s.thumbDown) {
      if (!this.notThumbSince) this.notThumbSince = s.t;
      if (s.t - this.notThumbSince > T.rearmClosedMs) this.thumbLatched = false;
    } else this.notThumbSince = 0;

    const g = this.detect(s.t);
    if (g) {
      this.cooldownUntil = s.t + T.cooldownMs;
      this.history.length = 0;
      this.hold = 0;
      this.peaceProgress = 0;
      this.thumbProgress = 0;
      this.palmLatched = true;
      if (g === 'peace') this.peaceLatched = true;
      if (g === 'thumb-up' || g === 'thumb-down') this.thumbLatched = true;
    }
    return g;
  }

  private detect(now: number): Gesture | null {
    const T = GESTURE_TUNING;
    const h = this.history;
    const cur = h[h.length - 1];
    this.hold = 0;
    this.peaceProgress = 0;
    this.thumbProgress = 0;

    // Thumbs-up / Thumbs-down hold (confirm / cancel / quick media)
    if ((cur.thumbUp || cur.thumbDown) && !this.thumbLatched) {
      const wantUp = !!cur.thumbUp;
      const recent = h.filter(s => now - s.t <= T.thumbHoldMs);
      const span = recent[recent.length - 1].t - recent[0].t;
      const xs = recent.map(s => s.x), ys = recent.map(s => s.y);
      const matched = recent.filter(s => (wantUp ? s.thumbUp : s.thumbDown)).length;
      const still = recent.length >= 4
        && matched >= recent.length * 0.8
        && Math.max(...xs) - Math.min(...xs) < 0.09
        && Math.max(...ys) - Math.min(...ys) < 0.09;
      if (still) {
        this.thumbProgress = Math.min(1, span / T.thumbHoldMs);
        if (span >= T.thumbHoldMs * 0.9 && now >= this.cooldownUntil) {
          return wantUp ? 'thumb-up' : 'thumb-down';
        }
      }
    }

    // Two-finger peace pose held steadily: toggles the spatial quick wheel
    if (cur.peace && !this.peaceLatched) {
      const recent = h.filter(s => now - s.t <= T.peaceHoldMs);
      const span = recent[recent.length - 1].t - recent[0].t;
      const xs = recent.map(s => s.x), ys = recent.map(s => s.y);
      const still = recent.length >= 4
        && recent.filter(s => s.peace).length >= recent.length * 0.8
        && Math.max(...xs) - Math.min(...xs) < 0.08
        && Math.max(...ys) - Math.min(...ys) < 0.08;
      if (still) {
        this.peaceProgress = Math.min(1, span / T.peaceHoldMs);
        if (span >= T.peaceHoldMs * 0.9 && now >= this.cooldownUntil) return 'peace';
      }
    }

    // Palm hold: open and nearly still
    if (this.opts.palm !== false && cur.open && !this.palmLatched) {
      const recent = h.filter(s => now - s.t <= T.holdMs);
      const span = recent[recent.length - 1].t - recent[0].t;
      const xs = recent.map(s => s.x), ys = recent.map(s => s.y);
      const still = recent.every(s => s.open)
        && Math.max(...xs) - Math.min(...xs) < T.holdStill
        && Math.max(...ys) - Math.min(...ys) < T.holdStill;
      if (still) {
        this.hold = Math.min(1, span / T.holdMs);
        if (span >= T.holdMs * 0.92 && now >= this.cooldownUntil) return 'palm';
      }
    }
    if (now < this.cooldownUntil) return null;

    // Wave: an open hand changing direction several times in a small area
    const wave = h.filter(s => now - s.t <= T.waveWindowMs);
    if (wave.length >= 8 && wave.filter(s => s.open).length >= wave.length * 0.7) {
      let reversals = 0, dir = 0, anchor = wave[0].x;
      for (const s of wave) {
        const d = s.x - anchor;
        if (Math.abs(d) < T.waveStep) continue;
        const nd = Math.sign(d);
        if (dir && nd !== dir) reversals++;
        dir = nd;
        anchor = s.x;
      }
      const xs = wave.map(s => s.x);
      if (reversals >= T.waveReversals && Math.max(...xs) - Math.min(...xs) < 0.4) return 'wave';
    }

    // Swipe: quick, mostly horizontal, one direction
    const sw = h.filter(s => now - s.t <= T.swipeWindowMs);
    if (sw.length >= 4) {
      const dx = sw[sw.length - 1].x - sw[0].x;
      const dy = sw[sw.length - 1].y - sw[0].y;
      let backtrack = 0;
      for (let i = 1; i < sw.length; i++) {
        const step = sw[i].x - sw[i - 1].x;
        if (Math.sign(step) !== Math.sign(dx)) backtrack += Math.abs(step);
      }
      const openShare = sw.filter(s => s.open).length / sw.length;
      if (Math.abs(dx) > T.swipeMinDx && Math.abs(dy) < Math.abs(dx) * 0.6 && backtrack < 0.04 && openShare >= 0.6) {
        return dx > 0 ? 'swipe-right' : 'swipe-left';
      }
    }
    return null;
  }
}
