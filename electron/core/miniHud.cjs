const path = require('path');
const { BrowserWindow, screen } = require('electron');

const SNAP_MARGIN = 22;

function createMiniHudController({ isDev, preloadPath, getSettings, patchSettings, onReadyState }) {
  let miniWindow = null;
  let miniSize = { width: 290, height: 38 };
  let miniAnchor = null;
  let miniGrab = null;
  let miniWatchdog = null;
  let isExpanded = false;
  let hiddenByFullscreen = false;

  function applyBounds(bounds) {
    if (!miniWindow || miniWindow.isDestroyed()) return;
    const target = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    };
    try {
      miniWindow.setResizable(true);
      miniWindow.setMinimumSize(140, 34);
      miniWindow.setBounds(target);
      miniWindow.setResizable(false);
    } catch {
      miniWindow.setBounds(target);
    }
  }

  function place(fromSaved = false) {
    if (!miniWindow || miniWindow.isDestroyed()) return;
    const settings = getSettings();
    if (fromSaved || !miniAnchor) {
      miniAnchor = settings.miniPos ? { cx: settings.miniPos.cx, y: settings.miniPos.y } : null;
    }
    const saved = miniAnchor;
    const display = saved
      ? screen.getDisplayNearestPoint({ x: Math.round(saved.cx), y: Math.round(saved.y) })
      : screen.getPrimaryDisplay();
    const wa = display.workArea;
    const cx = saved ? saved.cx : wa.x + wa.width / 2;
    const top = saved ? saved.y : wa.y + 8;

    const x = Math.min(Math.max(wa.x + 4, Math.round(cx - miniSize.width / 2)), wa.x + wa.width - miniSize.width - 4);
    const y = Math.min(Math.max(wa.y + 4, Math.round(top)), wa.y + wa.height - miniSize.height - 4);
    if (!miniAnchor) miniAnchor = { cx: x + miniSize.width / 2, y };
    applyBounds({ x, y, width: miniSize.width, height: miniSize.height });
  }

  function create() {
    if (miniWindow && !miniWindow.isDestroyed()) return miniWindow;

    miniWindow = new BrowserWindow({
      ...miniSize,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      focusable: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });

    miniWindow.setAlwaysOnTop(true, 'floating');

    // Grant mic permission to Dynamic Island for direct headless voice input
    const ses = miniWindow.webContents.session;
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(['media', 'audioCapture', 'videoCapture', 'notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(permission));
    });
    ses.setPermissionCheckHandler((_wc, permission) =>
      ['media', 'audioCapture', 'videoCapture', 'notifications', 'fullscreen'].includes(permission),
    );

    miniWindow.on('hide', () => {
      setTimeout(() => {
        if (getSettings().miniBar && !hiddenByFullscreen && miniWindow && !miniWindow.isDestroyed()) {
          miniWindow.showInactive();
        }
      }, 300);
    });

    miniWindow.webContents.on('render-process-gone', () => {
      destroy();
      if (getSettings().miniBar) setTimeout(() => create(), 1000);
    });

    clearInterval(miniWatchdog);
    miniWatchdog = setInterval(() => {
      if (!getSettings().miniBar || hiddenByFullscreen || !miniWindow || miniWindow.isDestroyed()) return;
      if (!miniWindow.isVisible()) miniWindow.showInactive();
      miniWindow.setAlwaysOnTop(true, isExpanded ? 'pop-up-menu' : 'floating');
    }, 3000);
    miniWatchdog.unref();

    if (isDev) {
      miniWindow.loadURL('https://localhost:5173/#mini');
    } else {
      miniWindow.loadFile(path.join(__dirname, '../../dist/index.html'), { hash: 'mini' });
    }

    miniWindow.webContents.on('did-finish-load', () => {
      if (onReadyState) onReadyState(miniWindow);
    });

    miniWindow.once('ready-to-show', () => {
      place(true);
      if (!hiddenByFullscreen) miniWindow.showInactive();
    });

    miniWindow.on('closed', () => {
      miniWindow = null;
      isExpanded = false;
    });

    return miniWindow;
  }

  function destroy() {
    clearInterval(miniWatchdog);
    miniWatchdog = null;
    isExpanded = false;
    if (miniWindow && !miniWindow.isDestroyed()) miniWindow.destroy();
    miniWindow = null;
  }

  function send(channel, payload) {
    if (miniWindow && !miniWindow.isDestroyed()) {
      miniWindow.webContents.send(channel, payload);
    }
  }

  function setExpanded(expanded, focusWindow = false) {
    isExpanded = !!expanded;
    if (!miniWindow || miniWindow.isDestroyed()) return;
    miniWindow.setAlwaysOnTop(true, isExpanded ? 'pop-up-menu' : 'floating');
    if (isExpanded && focusWindow) {
      if (!miniWindow.isVisible()) miniWindow.show();
      miniWindow.focus();
    }
  }

  function toggleExpand({ focus = true, mode = 'text' } = {}) {
    if (!miniWindow || miniWindow.isDestroyed()) {
      create();
      miniWindow.once('ready-to-show', () => {
        if (!miniWindow || miniWindow.isDestroyed()) return;
        miniWindow.show();
        miniWindow.focus();
        send('hud-toggle-expand', { force: true, mode });
      });
      return;
    }
    if (hiddenByFullscreen) {
      hiddenByFullscreen = false;
    }
    if (!miniWindow.isVisible()) miniWindow.show();
    if (focus) miniWindow.focus();
    send('hud-toggle-expand', { toggle: true, mode });
  }

  function setHiddenByFullscreen(hidden) {
    hiddenByFullscreen = !!hidden;
    if (!miniWindow || miniWindow.isDestroyed()) return;
    if (hiddenByFullscreen) {
      if (!isExpanded && miniWindow.isVisible()) {
        miniWindow.hide();
      }
    } else if (getSettings().miniBar) {
      if (!miniWindow.isVisible()) miniWindow.showInactive();
    }
    send('hud-fullscreen-state', { hidden: hiddenByFullscreen });
  }

  function startMove() {
    if (!miniWindow || miniWindow.isDestroyed()) return;
    const c = screen.getCursorScreenPoint();
    const b = miniWindow.getBounds();
    miniGrab = { ox: c.x - b.x, oy: c.y - b.y };
  }

  function move() {
    if (!miniWindow || miniWindow.isDestroyed()) return;
    const c = screen.getCursorScreenPoint();
    if (!miniGrab) {
      const b = miniWindow.getBounds();
      miniGrab = { ox: c.x - b.x, oy: c.y - b.y };
    }
    const ox = Math.min(miniGrab.ox, miniSize.width - 4);
    const oy = Math.min(miniGrab.oy, miniSize.height - 4);
    miniWindow.setBounds({
      x: c.x - ox,
      y: c.y - oy,
      width: miniSize.width,
      height: miniSize.height,
    });
  }

  function endMove() {
    miniGrab = null;
    if (!miniWindow || miniWindow.isDestroyed()) return;
    const b = miniWindow.getBounds();
    const display = screen.getDisplayNearestPoint({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y) });
    const wa = display.workArea;

    let nx = b.x;
    let ny = b.y;

    if (getSettings().edgeSnap) {
      // Snap horizontally to left, center, or right edge
      const centerX = wa.x + (wa.width - b.width) / 2;
      if (Math.abs(nx - wa.x) < SNAP_MARGIN) nx = wa.x + 8;
      else if (Math.abs(nx + b.width - (wa.x + wa.width)) < SNAP_MARGIN) nx = wa.x + wa.width - b.width - 8;
      else if (Math.abs(nx - centerX) < SNAP_MARGIN) nx = Math.round(centerX);

      // Snap vertically to top or bottom edge
      if (Math.abs(ny - wa.y) < SNAP_MARGIN) ny = wa.y + 8;
      else if (Math.abs(ny + b.height - (wa.y + wa.height)) < SNAP_MARGIN) ny = wa.y + wa.height - b.height - 8;
    }

    miniAnchor = { cx: Math.round(nx + b.width / 2), y: Math.round(ny) };
    patchSettings({ miniPos: { ...miniAnchor } });
    place();
    const nb = miniWindow.getBounds();
    miniAnchor = { cx: Math.round(nb.x + nb.width / 2), y: Math.round(nb.y) };
    patchSettings({ miniPos: { ...miniAnchor } });
  }

  function resize(size) {
    const w = Math.max(140, Math.min(620, Math.round(Number(size?.width) || 290)));
    const h = Math.max(34, Math.min(540, Math.round(Number(size?.height) || 38)));
    if (w === miniSize.width && h === miniSize.height) return;
    miniSize = { width: w, height: h };
    if (miniGrab && miniWindow && !miniWindow.isDestroyed()) {
      const b = miniWindow.getBounds();
      applyBounds({ x: b.x, y: b.y, width: w, height: h });
    } else {
      place();
    }
  }

  function recenter() {
    miniAnchor = null;
    patchSettings({ miniPos: null });
    place(true);
  }

  return {
    create,
    destroy,
    place,
    recenter,
    send,
    setExpanded,
    toggleExpand,
    setHiddenByFullscreen,
    startMove,
    move,
    endMove,
    resize,
    getWindow: () => miniWindow,
    isExpanded: () => isExpanded,
  };
}

module.exports = {
  createMiniHudController,
};
