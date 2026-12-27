// Synthetic hand paths for the gesture classifier and the air pointer.
// Run: npm test
import { GestureTracker } from '../src/lib/gestureTracker.ts';
import { readFileSync } from 'node:fs';
import { HandPointer, mapToWindow, pinchClosed, POINTER_TUNING } from '../src/lib/handPointer.ts';

type Path = (t: number) => { x: number; y: number; open: boolean; peace?: boolean } | null;
let failed = 0;

function check(name: string, ok: boolean, detail: string) {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `: ${detail}`}`);
}

function gestures(name: string, durationMs: number, path: Path, expect: string[], palm = true) {
  const tr = new GestureTracker({ palm });
  const got: string[] = [];
  for (let t = 0; t <= durationMs; t += 33) {
    const p = path(t);
    if (!p) { tr.lost(t + 1000); continue; }
    const g = tr.push({ t: t + 1000, ...p });
    if (g) got.push(g);
  }
  check(name, JSON.stringify(got) === JSON.stringify(expect), `got ${JSON.stringify(got)} expected ${JSON.stringify(expect)}`);
}

const jitter = (n: number) => (Math.sin(n * 12.9898) * 43758.5453 % 1) * 0.006;

// ---- swipe / wave / palm ------------------------------------------------------
gestures('swipe right (open hand)', 1500, t => ({ x: t < 300 ? 0.25 + (t / 300) * 0.5 : 0.75, y: 0.5 + jitter(t), open: true }), ['swipe-right']);
gestures('swipe left (open hand)', 1500, t => ({ x: t < 300 ? 0.8 - (t / 300) * 0.5 : 0.3, y: 0.55, open: true }), ['swipe-left']);
gestures('closed-hand sweep = nothing', 1500, t => ({ x: t < 300 ? 0.25 + (t / 300) * 0.5 : 0.75, y: 0.5, open: false }), []);
gestures('pointer move across window = nothing', 2000, t => ({ x: 0.3 + Math.min(1, t / 600) * 0.3, y: 0.4, open: true }), [], false);
gestures('wave', 1400, t => ({ x: 0.5 + 0.09 * Math.sin((t / 1000) * 2 * Math.PI * 2.5), y: 0.45, open: true }), ['wave']);
gestures('palm hold (once)', 2500, t => ({ x: 0.5 + jitter(t), y: 0.5 + jitter(t + 7), open: true }), ['palm']);
gestures('palm off in pointer mode', 2500, t => ({ x: 0.5 + jitter(t), y: 0.5, open: true }), [], false);
gestures('palm twice with re-arm', 3200, t => ({ x: 0.5, y: 0.5, open: !(t > 1000 && t < 1500) }), ['palm', 'palm']);
gestures('slow drift = nothing', 3000, t => ({ x: 0.2 + (t / 3000) * 0.5, y: 0.6, open: true }), [], false);
gestures('still fist = nothing', 2000, () => ({ x: 0.5, y: 0.5, open: false }), []);
gestures('vertical move = nothing', 1500, t => ({ x: 0.5, y: t < 350 ? 0.2 + (t / 350) * 0.5 : 0.7, open: true }), [], false);
gestures('hand lost = nothing', 1500, t => (t < 150 ? { x: 0.3 + t / 1000, y: 0.5, open: true } : t > 800 ? { x: 0.8, y: 0.5, open: true } : null), []);

// ---- air pointer --------------------------------------------------------------
type PPath = (t: number) => { x: number; y: number; closed: boolean } | null;

// Deterministic noise in -1..1, standing in for MediaPipe's frame-to-frame landmark jitter
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647) * 2 - 1; };
const noisy = (v: number, amp: number) => v + rnd() * amp;

function pointer(durationMs: number, path: PPath) {
  const p = new HandPointer();
  const clicks: { x: number; y: number; t: number }[] = [];
  const shown: { x: number; y: number }[] = [];
  let last = { x: 0, y: 0, active: false };
  let lostAt = 0;
  for (let t = 0; t <= durationMs; t += 33) {
    const smp = path(t);
    if (!smp) { if (!lostAt) lostAt = t; if (t - lostAt > 300) p.reset(); continue; }
    lostAt = 0;
    const s = p.update({ t, ...smp });
    if (s.click) clicks.push({ ...s.click, t });
    if (s.active) shown.push({ x: s.x, y: s.y });
    last = { x: s.x, y: s.y, active: s.active };
  }
  return { clicks, last, shown };
}
const near = (a: number, b: number, eps = 0.03) => Math.abs(a - b) <= eps;
const spread = (pts: { x: number; y: number }[]) => {
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
};

{
  // Aim at a button, hold, then make a fist. Closing drags the knuckles down a bit and the
  // reading is noisy; the click must still land on the button.
  const aim = mapToWindow(0.62, 0.4);
  const r = pointer(2400, t => ({
    x: noisy(t < 400 ? 0.4 + (t / 400) * 0.22 : 0.62 + (t > 1400 ? 0.02 : 0), 0.004),
    y: noisy(0.4 + (t > 1400 ? 0.035 : 0), 0.004),
    closed: t > 1400,
  }));
  check('click lands where the user aimed', r.clicks.length === 1 && near(r.clicks[0].x, aim.x) && near(r.clicks[0].y, aim.y),
    JSON.stringify({ clicks: r.clicks, aim }));
}
{
  // A still hand with realistic camera jitter: the pointer must not wander
  const r = pointer(4000, () => ({ x: noisy(0.5, 0.008), y: noisy(0.45, 0.008), closed: false }));
  const settled = r.shown.slice(20);
  // ±0.008 camera-space noise is far rougher than MediaPipe's palm centre; scaled by the mapping box
  check('pointer does not drift on a still, noisy hand', spread(settled) < 0.012 * (0.6 / (POINTER_TUNING.boxX[1] - POINTER_TUNING.boxX[0])), `spread ${spread(settled).toFixed(4)}`);
}
{
  // Single wrong "closed" frames every half second (misread fingers) must never click
  const r = pointer(5000, t => ({ x: noisy(0.5, 0.006), y: noisy(0.45, 0.006), closed: t % 495 < 33 && t > 600 }));
  check('one-frame misreads never click', r.clicks.length === 0, JSON.stringify(r.clicks));
}
{
  // Two-frame flickers (~66 ms) are still noise
  const r = pointer(4000, t => ({ x: 0.5, y: 0.45, closed: t > 600 && (t % 700) < 66 }));
  check('two-frame flickers never click', r.clicks.length === 0, JSON.stringify(r.clicks));
}
{
  // A ghost hand seen for 200 ms (shadow, face) shows nothing and never clicks
  const r = pointer(1500, t => (t >= 300 && t < 500 ? { x: 0.3, y: 0.3, closed: t > 400 } : null));
  check('brief ghost detection stays hidden and silent', r.clicks.length === 0 && r.shown.length === 0, JSON.stringify(r));
}
{
  const r = pointer(3000, t => ({ x: 0.5, y: 0.45, closed: t > 1000 }));
  check('holding the fingers closed clicks once', r.clicks.length === 1, JSON.stringify(r.clicks));
}
{
  const r = pointer(3600, t => ({ x: 0.5, y: 0.45, closed: (t > 700 && t < 1000) || (t > 1700 && t < 2000) }));
  check('two deliberate closes click twice', r.clicks.length === 2, JSON.stringify(r.clicks));
}
{
  const r = pointer(1500, t => ({ x: 0.5, y: 0.45, closed: t > 60 }));
  check('hand arriving already closed does not click', r.clicks.length === 0, JSON.stringify(r.clicks));
}
{
  const r = pointer(1000, t => ({ x: 0.2 + Math.min(1, t / 300) * 0.6, y: 0.45, closed: false }));
  check('pointer follows a fast move', r.last.x > 0.95, JSON.stringify(r.last));
}
{
  // Fingers that look pinched in the middle of a fast sweep are not a click
  const r = pointer(2000, t => ({ x: t < 600 ? 0.5 : 0.3 + ((t - 600) / 300) * 0.4, y: 0.45, closed: t > 750 && t < 1000 }));
  check('pinch during a fast sweep does not click', r.clicks.length === 0, JSON.stringify(r.clicks));
}
{
  // A hand misread as pinched for a long time must not leave the pointer frozen
  const r = pointer(3000, t => ({ x: t < 1000 ? 0.4 : 0.4 + Math.min(1, (t - 1000) / 1500) * 0.3, y: 0.45, closed: t > 700 }));
  check('pointer keeps following during a long false pinch', r.last.x > mapToWindow(0.65, 0.45).x - 0.03, JSON.stringify(r.last));
}
// Pinch ratios as the camera reports them (see PINCH in handPointer.ts)
type RPath = (t: number) => { x: number; y: number; ratio: number } | null;
function ratioPointer(durationMs: number, path: RPath) {
  let closed = false;
  return pointer(durationMs, t => {
    const p = path(t);
    if (!p) { closed = false; return null; }
    closed = pinchClosed(p.ratio, closed);
    return { x: p.x, y: p.y, closed, ratio: p.ratio } as any;
  });
}
{
  // Open hand, then a quick deliberate pinch
  const r = ratioPointer(2000, t => ({ x: 0.5, y: 0.45, ratio: t < 1000 ? 0.85 : t < 1150 ? 0.85 - ((t - 1000) / 150) * 0.7 : 0.15 }));
  check('quick pinch from an open hand clicks', r.clicks.length === 1, JSON.stringify(r.clicks));
}
{
  // Relaxed hand hovering around 0.35 that dips under the threshold (seen on a real webcam)
  const r = ratioPointer(4000, t => ({ x: 0.5, y: 0.45, ratio: 0.36 + 0.06 * Math.sin(t / 180) - (t > 2500 ? 0.14 : 0) }));
  check('relaxed hand sinking into a pinch does not click', r.clicks.length === 0, JSON.stringify(r.clicks));
}
{
  // Hand open, vanishes for half a second, comes back already pinched (seen on a real webcam)
  const r = ratioPointer(2500, t => (t > 800 && t < 1350 ? null : { x: 0.5, y: 0.45, ratio: t < 800 ? 0.8 : 0.2 }));
  check('hand returning already pinched after a gap does not click', r.clicks.length === 0, JSON.stringify(r.clicks));
}
{
  // Replay of 100 s of real webcam frames with a hand in view and no click intended
  const frames: number[][] = JSON.parse(readFileSync(new URL('./fixtures-idle-hand.json', import.meta.url), 'utf8'));
  const p = new HandPointer();
  let closed = false, lastSeen = -Infinity, clicks = 0;
  for (const f of frames) {
    const [t, ratio, inFrame] = f;
    if (f.length < 2) { closed = false; if (t - lastSeen > 700) p.reset(); continue; }
    lastSeen = t;
    closed = !!inFrame && pinchClosed(ratio, closed);
    const st = p.update({ t, x: 0.5, y: 0.45, closed, ratio });
    if (st.active && st.click) clicks++;
  }
  check(`real idle-hand recording (${frames.length} frames) never clicks`, clicks === 0, `${clicks} clicks`);
}
{
  const corner = mapToWindow(0.85, 0.75);
  check('frame edges reach the window corners', corner.x === 1 && corner.y === 1, JSON.stringify(corner));
}
{
  // Pinch and move starts a drag and releases cleanly on open
  const p = new HandPointer();
  let starts = 0, moves = 0, ends = 0;
  for (let t = 0; t <= 1800; t += 33) {
    const closed = t > 400 && t < 1300;
    const x = t > 600 && t < 1300 ? 0.45 + ((t - 600) / 700) * 0.2 : 0.45;
    const s = p.update({ t, x, y: 0.45, closed, ratio: closed ? 0.15 : 0.85 });
    if (s.dragStart) starts++;
    if (s.dragDelta) moves++;
    if (s.dragEnd) ends++;
  }
  check('pinch and move triggers drag lifecycle', starts === 1 && moves > 3 && ends === 1, JSON.stringify({ starts, moves, ends }));
}
{
  // Direct mapped coordinates stay 1:1 with the fingertip in mirror mode
  const p = new HandPointer();
  let last = { x: 0, y: 0 };
  for (let t = 0; t <= 400; t += 33) {
    last = p.update({ t, x: 0.62, y: 0.34, closed: false, mapped: true });
  }
  check('direct mirror mapping keeps cursor on fingertip', near(last.x, 0.62, 0.01) && near(last.y, 0.34, 0.01), JSON.stringify(last));
}
gestures('peace pose held toggles hub once', 1500, t => ({ x: 0.5, y: 0.5, open: false, peace: t > 200 && t < 900 }), ['peace'], false);
gestures('thumb-up held triggers confirm gesture once', 1500, t => ({ x: 0.5, y: 0.5, open: false, thumbUp: t > 200 && t < 950 }), ['thumb-up'], false);
gestures('thumb-down held triggers cancel gesture once', 1500, t => ({ x: 0.5, y: 0.5, open: false, thumbDown: t > 200 && t < 950 }), ['thumb-down'], false);
{
  // Fist clutch freezes cursor so user can reposition hand cleanly
  const p = new HandPointer();
  let frozenAt = { x: 0, y: 0 };
  let movedDuringClutch = false;
  for (let t = 0; t <= 1200; t += 33) {
    const clutch = t >= 450 && t <= 950;
    const x = clutch ? 0.5 + ((t - 450) / 500) * 0.25 : 0.5;
    const s = p.update({ t, x, y: 0.45, closed: false, clutch });
    if (t >= 400 && t < 450) frozenAt = { x: s.x, y: s.y };
    if (s.clutched && Math.hypot(s.x - frozenAt.x, s.y - frozenAt.y) > 0.03) movedDuringClutch = true;
  }
  check('fist clutch freezes cursor during hand reposition', !movedDuringClutch, JSON.stringify(frozenAt));
}
{
  // Middle-finger pinch emits a debounced right-click
  const p = new HandPointer();
  let rightClicks = 0;
  for (let t = 0; t <= 1000; t += 33) {
    const middleClosed = t > 420 && t < 680;
    const s = p.update({ t, x: 0.5, y: 0.45, closed: false, middleClosed, ratio: 0.85 });
    if (s.rightClick) rightClicks++;
  }
  check('middle-finger pinch triggers right-click once', rightClicks === 1, `${rightClicks} rightClicks`);
}
{
  // Two deliberate pinches within doubleClickMs emit doubleClick
  const p = new HandPointer();
  let clicks = 0, doubles = 0;
  for (let t = 0; t <= 1800; t += 33) {
    const closed = (t > 400 && t < 520) || (t > 800 && t < 920);
    const s = p.update({ t, x: 0.5, y: 0.45, closed, ratio: closed ? 0.14 : 0.85 });
    if (s.click) clicks++;
    if (s.doubleClick) doubles++;
  }
  check('two rapid pinches trigger double-click', clicks === 2 && doubles === 1, JSON.stringify({ clicks, doubles }));
}
{
  // Custom calibrated comfort box maps user edges to full 0..1 window range
  const mapped = mapToWindow(0.65, 0.55, 1, [0.35, 0.65], [0.25, 0.55]);
  check('custom calibration box maps user corners to full screen', near(mapped.x, 1, 0.01) && near(mapped.y, 1, 0.01), JSON.stringify(mapped));
}

console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
