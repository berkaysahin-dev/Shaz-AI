// Ambient Context Engine:
// 1. Native Win32 active foreground window title & process detection (<0.2ms, zero child processes).
// 2. Clipboard monitor that stores history in SQLite and notifies Dynamic Island for instant actions.

const path = require('path');
const ffi = require('koffi');

let winApi = null;
function loadWinApi() {
  if (winApi !== null) return winApi;
  if (process.platform !== 'win32') {
    winApi = false;
    return winApi;
  }
  try {
    const user32 = ffi.load('user32.dll');
    const kernel32 = ffi.load('kernel32.dll');
    const getForeground = user32.func('void *GetForegroundWindow()');
    const getWindowTextW = user32.func('int GetWindowTextW(void *, void *, int)');
    const getWindowPid = user32.func('uint32_t GetWindowThreadProcessId(void *, uint32_t *)');
    const openProcess = kernel32.func('void *OpenProcess(uint32_t, int, uint32_t)');
    const queryImageNameW = kernel32.func('int QueryFullProcessImageNameW(void *, uint32_t, void *, uint32_t *)');
    const closeHandle = kernel32.func('int CloseHandle(void *)');
    winApi = { getForeground, getWindowTextW, getWindowPid, openProcess, queryImageNameW, closeHandle };
  } catch (e) {
    console.warn('[ContextEngine] Win32 unavailable:', e.message);
    winApi = false;
  }
  return winApi;
}

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

function readUtf16(buf, charLen) {
  return buf.subarray(0, charLen * 2).toString('utf16le').replace(/\0+$/, '');
}

function getActiveWindowInfo() {
  const api = loadWinApi();
  if (!api) return null;
  try {
    const hwnd = api.getForeground();
    if (!hwnd) return null;

    const pidBuf = Buffer.alloc(4);
    api.getWindowPid(hwnd, pidBuf);
    const pid = pidBuf.readUInt32LE(0);
    if (pid === process.pid) return { isSelf: true, pid, title: 'Shaz', appName: 'Shaz' };

    const titleBuf = Buffer.alloc(512 * 2);
    const titleLen = api.getWindowTextW(hwnd, titleBuf, 512);
    const title = titleLen > 0 ? readUtf16(titleBuf, titleLen) : '';

    let appName = '';
    const hProc = api.openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if (hProc) {
      try {
        const pathBuf = Buffer.alloc(512 * 2);
        const sizeBuf = Buffer.alloc(4);
        sizeBuf.writeUInt32LE(512, 0);
        if (api.queryImageNameW(hProc, 0, pathBuf, sizeBuf)) {
          const full = readUtf16(pathBuf, sizeBuf.readUInt32LE(0));
          appName = path.basename(full, path.extname(full));
        }
      } finally {
        api.closeHandle(hProc);
      }
    }

    return {
      isSelf: false,
      pid,
      appName: appName || 'Desktop',
      title: title || appName || 'Desktop',
    };
  } catch {
    return null;
  }
}

function classifyClipboard(text) {
  const s = String(text || '').trim();
  if (!s) return 'empty';
  if (/^https?:\/\/\S+$/i.test(s)) return 'url';
  if (/(?:Error:|Exception|Traceback|at\s+\S+\s*\(.+:\d+:\d+\)|TypeError|ReferenceError|SyntaxError|ENOENT)/i.test(s)) return 'error';
  if (/(?:function\s+\w+|const\s+\w+\s*=|import\s+.+\s+from|def\s+\w+\(|class\s+\w+\s*[{:]|SELECT\s+.+\s+FROM)/i.test(s)) return 'code';
  return 'text';
}

function createContextEngine({ clipboard, db, onContextUpdate, onClipboardChange }) {
  let lastExternalApp = { appName: 'Desktop', title: 'Desktop', pid: 0 };
  let lastClipText = '';
  let timer = null;

  try {
    lastClipText = clipboard?.readText?.() || '';
  } catch {
    lastClipText = '';
  }

  const tick = () => {
    // 1. Track latest non-Shaz active window
    const active = getActiveWindowInfo();
    if (active && !active.isSelf && active.title) {
      const changed = active.title !== lastExternalApp.title || active.appName !== lastExternalApp.appName;
      lastExternalApp = { appName: active.appName, title: active.title, pid: active.pid };
      if (changed) {
        onContextUpdate?.(lastExternalApp);
      }
    }

    // 2. Track clipboard updates
    if (clipboard) {
      try {
        const text = clipboard.readText() || '';
        const trimmed = text.trim();
        if (trimmed && trimmed !== lastClipText && trimmed.length <= 16000) {
          lastClipText = trimmed;
          db?.pushClipboard(trimmed, lastExternalApp.appName);
          onClipboardChange?.({
            text: trimmed,
            preview: trimmed.slice(0, 140),
            kind: classifyClipboard(trimmed),
            appName: lastExternalApp.appName,
            at: Date.now(),
          });
        }
      } catch { /* clipboard temporarily locked by another app */ }
    }
  };

  return {
    start() {
      if (timer) return;
      tick();
      timer = setInterval(tick, 1200);
      timer.unref();
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    getCurrentContext() {
      return {
        activeApp: lastExternalApp.appName,
        activeTitle: lastExternalApp.title,
        clipboardPreview: lastClipText.slice(0, 140),
        clipboardKind: classifyClipboard(lastClipText),
        clipboardLength: lastClipText.length,
      };
    },
    getLatestClipboard() {
      return {
        text: lastClipText,
        preview: lastClipText.slice(0, 140),
        kind: classifyClipboard(lastClipText),
      };
    },
  };
}

module.exports = {
  getActiveWindowInfo,
  classifyClipboard,
  createContextEngine,
};
