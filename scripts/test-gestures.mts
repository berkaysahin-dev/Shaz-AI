import { GestureTracker } from '../src/lib/gestureTracker.ts';

type Path = (t: number) => { x: number; y: number; open: boolean } | null;

function run(name: string, durationMs: number, path: Path, expect: string[]) {
  const tr = new GestureTracker();
  const got: string[] = [];
  for (let t = 0; t <= durationMs; t += 45) {
    const p = path(t);
    if (!p) { tr.lost(t + 1000); continue; }
    const g = tr.push({ t: t + 1000, ...p });
    if (g) got.push(g);
  }
  const ok = JSON.stringify(got) === JSON.stringify(expect);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: got ${JSON.stringify(got)} expected ${JSON.stringify(expect)}`);
  return ok;
}

const jitter = (n: number) => (Math.sin(n * 12.9898) * 43758.5453 % 1) * 0.006;
const results = [
  // Hand sweeps from left to right in ~350ms, then rests
  run('swipe right', 1500, t => ({ x: t < 350 ? 0.25 + (t / 350) * 0.5 : 0.75, y: 0.5 + jitter(t), open: false }), ['swipe-right']),
  run('swipe left', 1500, t => ({ x: t < 350 ? 0.8 - (t / 350) * 0.5 : 0.3, y: 0.55, open: true }), ['swipe-left']),
  // Open hand waving: 2.5 Hz, amplitude 0.09
  run('wave', 1400, t => ({ x: 0.5 + 0.09 * Math.sin((t / 1000) * 2 * Math.PI * 2.5), y: 0.45, open: true }), ['wave']),
  // Open palm held still for 1.2s: one palm, not repeated while still held
  run('palm hold (once)', 2500, t => ({ x: 0.5 + jitter(t), y: 0.5 + jitter(t + 7), open: true }), ['palm']),
  // Palm, close the hand, palm again: two palms
  run('palm twice with re-arm', 3200, t => ({ x: 0.5, y: 0.5, open: !(t > 1000 && t < 1500) }), ['palm', 'palm']),
  // Slow drift across the frame (reaching for the mouse): nothing
  run('slow drift = nothing', 3000, t => ({ x: 0.2 + (t / 3000) * 0.5, y: 0.6, open: false }), []),
  // Closed fist held still: nothing
  run('still fist = nothing', 2000, () => ({ x: 0.5, y: 0.5, open: false }), []),
  // Vertical move: nothing
  run('vertical move = nothing', 1500, t => ({ x: 0.5, y: t < 350 ? 0.2 + (t / 350) * 0.5 : 0.7, open: false }), []),
  // Hand disappears mid-swipe: no gesture from stale samples
  run('hand lost = nothing', 1500, t => (t < 150 ? { x: 0.3 + t / 1000, y: 0.5, open: false } : t > 800 ? { x: 0.8, y: 0.5, open: false } : null), []),
];
const failed = results.filter(r => !r).length;
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
