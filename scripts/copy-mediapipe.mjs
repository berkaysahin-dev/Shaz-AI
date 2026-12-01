// Copies the MediaPipe hand-tracking runtime (wasm) next to the app so it works
// offline from the packaged build. Runs before `vite` and `vite build`.
import { cpSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const from = path.join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const to = path.join(root, 'public', 'mediapipe');

if (!existsSync(from)) {
  console.error('[copy-mediapipe] @mediapipe/tasks-vision is not installed. Run npm install.');
  process.exit(1);
}
mkdirSync(to, { recursive: true });
cpSync(from, to, { recursive: true });
console.log('[copy-mediapipe] wasm runtime copied to public/mediapipe');
