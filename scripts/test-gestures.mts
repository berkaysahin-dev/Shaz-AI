// Synthetic hand paths for the gesture classifier and the air pointer.
// Run: npm test
import { GestureTracker } from '../src/lib/gestureTracker.ts';
import { HandPointer, mapToWindow } from '../src/lib/handPointer.ts';

type Path = (t: number) => { x: number; y: number; open: boolean } | null;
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
type PPath = (t: number) => { x: number; y: number; closed: boolean };
function pointer(durationMs: number, path: PPath) {
  const p = new HandPointer();
  const clicks: { x: number; y: number; t: number }[] = [];
  let last = { x: 0, y: 0 };
  for (let t = 0; t <= durationMs; t += 33) {
    const s = p.update({ t, ...path(t) });
    if (s.click) clicks.push({ ...s.click, t });
    last = { x: s.x, y: s.y };
  }
  return { clicks, last };
}
const near = (a: number, b: number, eps = 0.03) => Math.abs(a - b) <= eps;

{
  // Aim at a button (camera 0.62, 0.40), hold still, then close the fingers. Closing
  // drags the knuckles down a bit; the click must still land on the button.
  const aim = mapToWindow(0.62, 0.4);
  const r = pointer(2000, t => ({
    x: t < 400 ? 0.4 + (t / 400) * 0.22 : 0.62 + (t > 1200 ? 0.015 : 0),
    y: 0.4 + (t > 1200 ? 0.03 : 0),
    closed: t > 1200,
  }));
  check('click lands where the user aimed', r.clicks.length === 1 && near(r.clicks[0].x, aim.x) && near(r.clicks[0].y, aim.y),
    JSON.stringify({ clicks: r.clicks, aim }));
}
{
  const r = pointer(3000, t => ({ x: 0.5, y: 0.45, closed: t > 1000 }));
  check('holding the fingers closed clicks once', r.clicks.length === 1, JSON.stringify(r.clicks));
}
{
  const r = pointer(3000, t => ({ x: 0.5, y: 0.45, closed: (t > 600 && t < 900) || (t > 1500 && t < 1800) }));
  check('two separate closes click twice', r.clicks.length === 2, JSON.stringify(r.clicks));
}
{
  const r = pointer(1200, t => ({ x: 0.5, y: 0.45, closed: t > 60 }));
  check('hand arriving already closed does not click', r.clicks.length === 0, JSON.stringify(r.clicks));
}
{
  const r = pointer(1500, t => ({ x: 0.5, y: 0.45, closed: (t > 600 && t < 700) || (t > 760 && t < 900) }));
  check('a flicker while closing clicks once', r.clicks.length === 1, JSON.stringify(r.clicks));
}
{
  const r = pointer(2000, t => ({ x: 0.5 + jitter(t) * 2, y: 0.45 + jitter(t + 3) * 2, closed: false }));
  const c = mapToWindow(0.5, 0.45);
  check('pointer stays steady on a still hand', near(r.last.x, c.x, 0.02) && near(r.last.y, c.y, 0.02), JSON.stringify(r.last));
}
{
  const r = pointer(800, t => ({ x: 0.2 + Math.min(1, t / 300) * 0.6, y: 0.45, closed: false }));
  check('pointer follows a fast move', r.last.x > 0.95, JSON.stringify(r.last));
}
{
  const corner = mapToWindow(0.85, 0.75);
  check('frame edges reach the window corners', corner.x === 1 && corner.y === 1, JSON.stringify(corner));
}

console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
