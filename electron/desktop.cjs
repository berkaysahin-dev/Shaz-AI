const ffi = require('koffi');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { statSync, realpathSync } = require('node:fs');
const { win32: winPath } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

const VK_MAP = {
  enter: 13, return: 13,
  tab: 9,
  space: 32,
  escape: 27, esc: 27,
  backspace: 8,
  delete: 46, del: 46,
  left: 37, up: 38, right: 39, down: 40,
  home: 36, end: 35, pageup: 33, pagedown: 34,
  insert: 45,
  ctrl: 17, control: 17, primary: 17,
  shift: 16,
  alt: 18,
  meta: 91, win: 91, super: 91,
  '-': 189, '=': 187, ',': 188, '.': 190, '/': 191, '[': 219, ']': 221,
};
for (let i = 0; i < 26; i++) VK_MAP[String.fromCharCode(97 + i)] = 65 + i;
for (let i = 0; i < 10; i++) VK_MAP[String(i)] = 48 + i;
for (let i = 1; i <= 12; i++) VK_MAP[`f${i}`] = 111 + i;

const EXTENDED_VKS = new Set([33, 34, 35, 36, 37, 38, 39, 40, 45, 46, 91]);
const MODIFIERS = new Set(['ctrl', 'control', 'primary', 'shift', 'alt', 'meta', 'win', 'super']);

let user32;
function getWin32() {
  if (user32) return user32;
  const lib = ffi.load('user32.dll');
  const move = lib.func('int SetCursorPos(int, int)');
  const mouse = lib.func('void mouse_event(uint32_t, uint32_t, uint32_t, uint32_t, uintptr_t)');
  const send = lib.func('uint32_t SendInput(uint32_t, const void *, int)');
  const active = lib.func('void *GetForegroundWindow()');
  const focus = lib.func('int SetForegroundWindow(void *)');
  const held = lib.func('int16_t GetAsyncKeyState(int)');
  const metric = lib.func('int GetSystemMetrics(int)');
  const clip = lib.func('int ClipCursor(const void *)');

  function sendKey(code, down, unicode = false) {
    const b = Buffer.alloc(40);
    b.writeUInt32LE(1, 0); // INPUT_KEYBOARD
    b.writeUInt16LE(code, unicode ? 10 : 8);
    b.writeUInt32LE((unicode ? 4 : EXTENDED_VKS.has(code) ? 1 : 0) | (down ? 0 : 2), 12);
    if (!send(1, b, 40)) throw new Error('Windows blocked keyboard input.');
  }

  function clickPhysical(p, button = 'left', count = 1) {
    const flag = button === 'right' ? 8 : 2;
    const area = [76, 77, 78, 79].map((idx) => metric(idx));
    const [left, top, width, height] = area;
    const step = (val, size) => Math.ceil((val * 65536) / Math.max(1, size));
    const flags = [0xc001]; // MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK
    for (let i = 0; i < count; i++) flags.push(flag, flag * 2);
    const events = Buffer.alloc(flags.length * 40);
    flags.forEach((value, i) => {
      if (i === 0) {
        events.writeInt32LE(step(p.x - left, width), 8);
        events.writeInt32LE(step(p.y - top, height), 12);
      }
      events.writeUInt32LE(value, i * 40 + 20);
    });
    const n = flags.length;
    if (send(n, events, 40) !== n) throw new Error('Windows blocked mouse input.');
  }

  user32 = {
    active,
    focus,
    pressing: () => [1, 2, 4].some((b) => held(b) < 0),
    move: (p) => {
      if (!move(Math.round(p.x), Math.round(p.y))) {
        throw new Error('Windows could not move the pointer.');
      }
    },
    pin: ({ x, y }) => {
      const area = Buffer.alloc(16);
      [x, y, x + 1, y + 1].forEach((v, i) => area.writeInt32LE(Math.round(v), i * 4));
      clip(area);
    },
    unpin: () => clip(null),
    clickPhysical,
    mouseButton(button = 'left', down = true) {
      const flag = button === 'right' ? (down ? 8 : 16) : (down ? 2 : 4);
      const ev = Buffer.alloc(40);
      ev.writeUInt32LE(flag, 20);
      send(1, ev, 40);
    },
    scroll: (dy) => mouse(0x0800, 0, 0, (-dy) >>> 0, 0),
    sendKey,
  };
  return user32;
}

function normalizeShortcut(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/control/g, 'ctrl')
    .replace(/command|cmd/g, 'meta')
    .replace(/return/g, 'enter');
}

function pressShortcut(value) {
  const win = getWin32();
  const chord = normalizeShortcut(value).split('+').filter(Boolean);
  if (!chord.length || chord.length > 5) throw new Error('Unsupported shortcut');
  for (let i = 0; i < chord.length; i++) {
    const k = chord[i];
    if (!Object.hasOwn(VK_MAP, k)) throw new Error(`Unsupported key: ${k}`);
    if (i < chord.length - 1 && !MODIFIERS.has(k)) throw new Error(`Invalid modifier order: ${value}`);
  }
  const held = [];
  try {
    for (const k of chord) {
      win.sendKey(VK_MAP[k], true, false);
      held.unshift(k);
    }
  } finally {
    for (const k of held) {
      win.sendKey(VK_MAP[k], false, false);
    }
  }
}

async function typeText(text) {
  const win = getWin32();
  const str = String(text || '');
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    win.sendKey(code, true, true);
    win.sendKey(code, false, true);
    if (i % 4 === 3) await wait(12);
  }
}

async function borrowPointerAndClick(screen, display, normX, normY, { button = 'left', count = 1, onMove, onTap } = {}) {
  const win = getWin32();
  for (let i = 0; i < 60; i++) {
    if (!win.pressing()) break;
    await wait(50);
  }
  const dipTarget = {
    x: Math.round(display.bounds.x + (normX / 1000) * display.bounds.width),
    y: Math.round(display.bounds.y + (normY / 1000) * display.bounds.height),
  };
  const physTarget = screen.dipToScreenPoint(dipTarget);
  const home = screen.getCursorScreenPoint();
  const physHome = screen.dipToScreenPoint(home);

  if (onMove) onMove(normX, normY);
  win.move(physTarget);
  try {
    win.pin(physTarget);
    await wait(25);
    if (onTap) onTap();
    win.clickPhysical(physTarget, button, count);
    await wait(35);
  } finally {
    win.unpin();
    win.move(physHome);
  }
}

async function scrollAt(screen, display, direction, amount = 4, normX, normY) {
  const win = getWin32();
  const delta = (direction === 'up' ? -1 : 1) * Math.max(1, Math.min(20, Math.round(amount))) * 120;
  if (typeof normX === 'number' && typeof normY === 'number') {
    const dipTarget = {
      x: Math.round(display.bounds.x + (normX / 1000) * display.bounds.width),
      y: Math.round(display.bounds.y + (normY / 1000) * display.bounds.height),
    };
    const physTarget = screen.dipToScreenPoint(dipTarget);
    const home = screen.getCursorScreenPoint();
    const physHome = screen.dipToScreenPoint(home);
    win.move(physTarget);
    await wait(20);
    win.scroll(delta);
    await wait(20);
    win.move(physHome);
  } else {
    win.scroll(delta);
  }
}

/* --------------------------------------------------------------------------
   OS-Wide Air-Mouse primitives (direct Win32 cursor, buttons, drag, scroll)
   -------------------------------------------------------------------------- */
function moveCursorNormalized(screen, display, norm01X, norm01Y) {
  const win = getWin32();
  const nx = Math.max(0, Math.min(1, Number(norm01X) || 0));
  const ny = Math.max(0, Math.min(1, Number(norm01Y) || 0));
  const dip = {
    x: Math.round(display.bounds.x + nx * display.bounds.width),
    y: Math.round(display.bounds.y + ny * display.bounds.height),
  };
  const phys = screen.dipToScreenPoint(dip);
  win.move(phys);
}

function clickCurrentCursor(button = 'left', count = 1) {
  const win = getWin32();
  const n = Math.max(1, Math.min(2, Number(count) || 1));
  for (let i = 0; i < n; i++) {
    win.mouseButton(button, true);
    win.mouseButton(button, false);
  }
}

function setMouseButtonState(button = 'left', down = true) {
  const win = getWin32();
  win.mouseButton(button, !!down);
}

function smoothScrollDelta(wheelDelta) {
  const win = getWin32();
  const clamped = Math.max(-480, Math.min(480, Math.round(Number(wheelDelta) || 0)));
  if (clamped !== 0) win.scroll(clamped);
}

function adjustVolumeKey(steps) {
  const win = getWin32();
  const n = Math.max(-6, Math.min(6, Math.round(Number(steps) || 0)));
  if (!n) return;
  const vk = n > 0 ? 175 : 174; // VK_VOLUME_UP : VK_VOLUME_DOWN
  const count = Math.abs(n);
  for (let i = 0; i < count; i++) {
    win.sendKey(vk, true, false);
    win.sendKey(vk, false, false);
  }
}

// Dynamic Windows app launcher (UWP Store apps + standard install paths)
const office = (exe) => [`Microsoft Office/root/Office16/${exe}`, `Microsoft Office/Office16/${exe}`];
const EXTRA_APPS = {
  edge: { label: 'Microsoft Edge', paths: ['Microsoft/Edge/Application/msedge.exe'] },
  word: { label: 'Word', paths: office('WINWORD.EXE') },
  excel: { label: 'Excel', paths: office('EXCEL.EXE') },
  powerpoint: { label: 'PowerPoint', paths: office('POWERPNT.EXE') },
  vscode: { label: 'VS Code', paths: ['Microsoft VS Code/Code.exe'], user: 'Programs/Microsoft VS Code/Code.exe' },
  whatsapp: { label: 'WhatsApp', id: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App' },
  teams: { label: 'Teams', id: 'MSTeams_8wekyb3d8bbwe!MSTeams' },
};

function isFile(file) {
  try {
    return statSync(file).isFile() && realpathSync.native(file).toLowerCase() === file.toLowerCase();
  } catch {
    return false;
  }
}

let getPackages;
function isPackageRegistered(family) {
  getPackages ??= ffi.load('kernel32.dll').func(
    'int GetPackagesByPackageFamily(const char16_t *, void *, void *, void *, void *)',
  );
  const count = Buffer.alloc(4);
  const result = getPackages(family, count, null, Buffer.alloc(4), null);
  return result === 122 && count.readUInt32LE() > 0;
}

async function openWindowsApp(name) {
  const key = String(name || '').toLowerCase().trim();
  const appInfo = EXTRA_APPS[key];
  if (!appInfo) return null;
  const env = process.env;
  const candidates = [];
  const args = [];
  const add = (root, rel) => {
    if (root && /^[a-z]:[\\/]/i.test(root) && !root.split(/[\\/]/).includes('..')) {
      candidates.push(winPath.join(root, rel));
    }
  };
  if (appInfo.id) {
    if (isPackageRegistered(appInfo.id.split('!')[0])) {
      add(env.SystemRoot, 'explorer.exe');
      args.push(`shell:AppsFolder\\${appInfo.id}`);
    }
  } else {
    for (const root of new Set([env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']])) {
      for (const rel of appInfo.paths) add(root, rel);
    }
    if (appInfo.user) add(env.LOCALAPPDATA, appInfo.user);
  }
  const file = candidates.find(isFile);
  if (!file) return null;
  const child = spawn(file, args, { detached: true, stdio: 'ignore', shell: false });
  await once(child, 'spawn');
  child.unref();
  return `${appInfo.label} açıldı.`;
}

module.exports = {
  borrowPointerAndClick,
  scrollAt,
  typeText,
  pressShortcut,
  openWindowsApp,
  moveCursorNormalized,
  clickCurrentCursor,
  setMouseButtonState,
  smoothScrollDelta,
  adjustVolumeKey,
};
