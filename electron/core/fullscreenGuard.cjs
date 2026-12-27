const ffi = require('koffi');

let native = null;
function loadWinApi() {
  if (native !== null) return native;
  if (process.platform !== 'win32') {
    native = false;
    return native;
  }
  try {
    const shell32 = ffi.load('shell32.dll');
    const user32 = ffi.load('user32.dll');
    const queryState = shell32.func('int SHQueryUserNotificationState(int *)');
    const getForeground = user32.func('void *GetForegroundWindow()');
    const getWindowPid = user32.func('uint32_t GetWindowThreadProcessId(void *, uint32_t *)');
    const getWindowRect = user32.func('int GetWindowRect(void *, void *)');
    const getClassName = user32.func('int GetClassNameA(void *, char *, int)');
    const getSystemMetrics = user32.func('int GetSystemMetrics(int)');
    native = { queryState, getForeground, getWindowPid, getWindowRect, getClassName, getSystemMetrics };
  } catch (e) {
    console.warn('[FullscreenGuard] Win32 API unavailable:', e.message);
    native = false;
  }
  return native;
}

// QUNS_RUNNING_D3D_FULL_SCREEN (3) = exclusive fullscreen game
// QUNS_PRESENTATION_MODE (4) = presentation mode
const STRICT_FULLSCREEN_STATES = new Set([3, 4]);
const DESKTOP_SHELL_CLASSES = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Windows.UI.Core.CoreWindow']);

function getForegroundInfo(api) {
  const hwnd = api.getForeground();
  if (!hwnd) return null;

  const pidBuf = Buffer.alloc(4);
  api.getWindowPid(hwnd, pidBuf);
  const pid = pidBuf.readUInt32LE(0);

  const clsBuf = Buffer.alloc(128);
  const len = api.getClassName(hwnd, clsBuf, 128);
  const className = len > 0 ? clsBuf.toString('ascii', 0, len) : '';

  const rectBuf = Buffer.alloc(16);
  const ok = api.getWindowRect(hwnd, rectBuf);
  const rect = ok
    ? {
        left: rectBuf.readInt32LE(0),
        top: rectBuf.readInt32LE(4),
        right: rectBuf.readInt32LE(8),
        bottom: rectBuf.readInt32LE(12),
      }
    : null;

  return { hwnd, pid, className, rect };
}

function isExternalFullscreenActive() {
  const api = loadWinApi();
  if (!api) return false;
  try {
    const stateBuf = Buffer.alloc(4);
    const hr = api.queryState(stateBuf);
    if (hr !== 0) return false;
    const state = stateBuf.readInt32LE(0);

    // Normal desktop state (5 = QUNS_ACCEPTS_NOTIFICATIONS) -> never fullscreen
    if (state !== 2 && !STRICT_FULLSCREEN_STATES.has(state)) return false;

    const fg = getForegroundInfo(api);
    if (!fg) return false;

    // Never hide for our own Shaz windows or Windows desktop shell itself
    if (fg.pid === process.pid) return false;
    if (DESKTOP_SHELL_CLASSES.has(fg.className)) return false;

    if (STRICT_FULLSCREEN_STATES.has(state)) return true;

    // For QUNS_BUSY (2): verify the foreground window actually covers the full screen
    // (excludes regular maximized windows with taskbar visible or Focus Assist false positives)
    if (!fg.rect) return false;
    const screenW = api.getSystemMetrics(0); // SM_CXSCREEN
    const screenH = api.getSystemMetrics(1); // SM_CYSCREEN
    const w = fg.rect.right - fg.rect.left;
    const h = fg.rect.bottom - fg.rect.top;
    return w >= screenW && h >= screenH;
  } catch {
    return false;
  }
}

function createFullscreenGuard({ onChange, intervalMs = 2000 }) {
  let enabled = true;
  let active = false;
  let timer = null;

  const tick = () => {
    const next = enabled ? isExternalFullscreenActive() : false;
    if (next !== active) {
      active = next;
      try {
        onChange(active);
      } catch (e) {
        console.warn('[FullscreenGuard] callback error:', e.message);
      }
    }
  };

  return {
    start() {
      if (timer) return;
      tick();
      timer = setInterval(tick, intervalMs);
      timer.unref();
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (active) {
        active = false;
        try { onChange(false); } catch { /* ignore */ }
      }
    },
    setEnabled(val) {
      enabled = !!val;
      tick();
    },
    isActive() {
      return active;
    },
  };
}

module.exports = {
  isExternalFullscreenActive,
  createFullscreenGuard,
};
