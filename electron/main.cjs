const { app, BrowserWindow, ipcMain, Tray, Menu, nativeTheme, session, screen, shell, dialog, Notification, globalShortcut, desktopCapturer, clipboard } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { exec, execFileSync } = require('child_process');

const { registerMediaHandlers } = require('./media.cjs');
const {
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
} = require('./desktop.cjs');
const { snapshotWindows, controlMap, hints, findControlByName, layoutNumbers, isRiskyAction } = require('./controls.cjs');
const settingsStore = require('./core/settings.cjs');
const startup = require('./core/startup.cjs');
const { createFullscreenGuard } = require('./core/fullscreenGuard.cjs');
const { createMiniHudController } = require('./core/miniHud.cjs');
const { createAudioDucker } = require('./core/audioDucker.cjs');
const { createDatabase } = require('./core/database.cjs');
const { createContextEngine } = require('./core/contextEngine.cjs');
const osControls = require('./core/osControls.cjs');
const { createModelRouter, listOllamaModels } = require('./core/modelRouter.cjs');
const { createMcpManager } = require('./core/mcpClient.cjs');
const { createAiBridge } = require('./core/aiBridge.cjs');
const { createMobileServer } = require('./core/mobileServer.cjs');
const { isBlockedFileExtension, isSafeQuickFile } = require('./core/fileSafety.cjs');
const { checkForUpdates } = require('./core/updater.cjs');

const isDev = process.env.NODE_ENV === 'development';
const customUserData = process.argv.find((a) => a.startsWith('--user-data-dir='));
if (customUserData) {
  const dir = customUserData.slice('--user-data-dir='.length);
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
  app.setPath('userData', dir);
}

const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');
const OVERLAY_PRELOAD_PATH = path.join(__dirname, 'overlayPreload.cjs');

const startHidden = process.argv.includes('--hidden');
const startTrayOnly = process.argv.includes('--tray');
const startMiniFlag = process.argv.includes('--mini');

let mainWindow = null;
let mainEverShown = false;
let tray = null;
let miniHud = null;
let fullscreenGuard = null;
let audioDucker = null;
let db = null;
let contextEngine = null;
let modelRouter = null;
let mcpManager = null;
let aiBridge = null;
let mobileServer = null;
let reminderTimer = null;

let lastShazState = null;
let uiTr = true;
const L = (tr, en) => (uiTr ? tr : en);

/* --------------------------------------------------------------------------
   CPU Sampling (fixed 1s clock)
   -------------------------------------------------------------------------- */
let lastCpuSample = null;
let cpuLoad = 0;

function sampleCpu() {
  let busy = 0, total = 0;
  os.cpus().forEach((cpu) => {
    const t = cpu.times;
    busy += t.user + t.nice + t.sys + t.irq;
    total += t.user + t.nice + t.sys + t.irq + t.idle;
  });
  if (lastCpuSample) {
    const dTotal = total - lastCpuSample.total;
    if (dTotal > 0) {
      const raw = Math.max(0, Math.min(100, ((busy - lastCpuSample.busy) / dTotal) * 100));
      cpuLoad = cpuLoad === 0 ? raw : cpuLoad * 0.6 + raw * 0.4;
    }
  }
  lastCpuSample = { busy, total };
}
sampleCpu();
setInterval(sampleCpu, 1000).unref();

/* --------------------------------------------------------------------------
   App Launcher Allowlist & Registry Check
   -------------------------------------------------------------------------- */
function regKeyExists(key) {
  try {
    execFileSync('reg', ['query', key], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function isInstalled(entry) {
  if (entry.exe) {
    const sub = `Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${entry.exe}`;
    return regKeyExists(`HKCU\\${sub}`) || regKeyExists(`HKLM\\${sub}`);
  }
  if (entry.proto) return regKeyExists(`HKCR\\${entry.proto}`);
  return true;
}

const APP_COMMANDS = [
  { keys: ['youtube'], cmd: 'start https://www.youtube.com', label: 'YouTube' },
  { keys: ['brave'], cmd: 'start "" brave', label: 'Brave', exe: 'brave.exe', browser: true },
  { keys: ['edge', 'msedge'], cmd: 'start "" msedge', label: 'Microsoft Edge', exe: 'msedge.exe', browser: true },
  { keys: ['firefox'], cmd: 'start "" firefox', label: 'Firefox', exe: 'firefox.exe', browser: true },
  { keys: ['operagx', 'opera'], cmd: 'start "" opera', label: 'Opera GX', exe: 'opera.exe', browser: true },
  { keys: ['chrome'], cmd: 'start "" chrome', label: 'Google Chrome', exe: 'chrome.exe', browser: true },
  { keys: ['tarayıcı', 'browser', 'google', 'internet'], cmd: 'start https://www.google.com', label: 'Tarayıcı' },
  { keys: ['spotify'], cmd: 'start spotify:', label: 'Spotify', proto: 'spotify' },
  { keys: ['discord'], cmd: 'start discord:', label: 'Discord', proto: 'discord' },
  { keys: ['steam'], cmd: 'start steam:', label: 'Steam', proto: 'steam' },
  { keys: ['whatsapp'], cmd: 'start whatsapp:', label: 'WhatsApp', proto: 'whatsapp' },
  { keys: ['telegram'], cmd: 'start tg:', label: 'Telegram', proto: 'tg' },
  { keys: ['vscode', 'code'], cmd: 'code', label: 'VS Code' },
  { keys: ['notepad', 'not defteri'], cmd: 'start notepad', label: 'Not Defteri' },
  { keys: ['calc', 'calculator', 'hesap makinesi'], cmd: 'start calc', label: 'Hesap Makinesi' },
  { keys: ['downloads', 'download', 'indirilen'], cmd: 'explorer "%userprofile%\\Downloads"', label: 'İndirilenler' },
  { keys: ['desktop', 'masaüstü'], cmd: 'explorer "%userprofile%\\Desktop"', label: 'Masaüstü' },
  { keys: ['documents', 'belge'], cmd: 'explorer "%userprofile%\\Documents"', label: 'Belgeler' },
  { keys: ['explorer', 'dosya gezgini'], cmd: 'explorer', label: 'Dosya Gezgini' },
  { keys: ['settings', 'ayarlar'], cmd: 'start ms-settings:', label: 'Ayarlar' },
  { keys: ['task_manager', 'görev yöneticisi'], cmd: 'start taskmgr', label: 'Görev Yöneticisi' },
  { keys: ['paint'], cmd: 'start mspaint', label: 'Paint' },
  { keys: ['terminal'], cmd: 'start wt || start cmd', label: 'Terminal' },
  { keys: ['camera_app', 'kamera'], cmd: 'start microsoft.windows.camera:', label: 'Kamera' },
  { keys: ['mail', 'posta'], cmd: 'start outlookmail:', label: 'Posta' },
  { keys: ['calendar', 'takvim'], cmd: 'start outlookcal:', label: 'Takvim' },
];

/* --------------------------------------------------------------------------
   Lazy Main Window Management
   -------------------------------------------------------------------------- */
function notifyMainWindowState() {
  const loaded = !!(mainWindow && !mainWindow.isDestroyed());
  const visible = loaded && mainWindow.isVisible();
  miniHud?.send('hud-main-window-state', { loaded, visible });
}

function createMainWindow({ showImmediately = false } = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (showImmediately) bringWindowToFront();
    return mainWindow;
  }

  nativeTheme.themeSource = 'dark';
  const supportsMaterial = process.platform === 'win32' && Number(os.release().split('.')[2] || 0) >= 22621;

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 380,
    minHeight: 560,
    frame: false,
    ...(supportsMaterial
      ? { backgroundColor: '#00000000', backgroundMaterial: 'mica' }
      : { backgroundColor: '#050505' }),
    webPreferences: {
      preload: PRELOAD_PATH,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
    icon: path.join(__dirname, 'icon.ico'),
    titleBarStyle: 'hidden',
    show: false,
  });

  mainWindow.once('ready-to-show', () => {
    if (showImmediately) bringWindowToFront();
    notifyMainWindowState();
  });

  mainWindow.on('show', notifyMainWindowState);
  mainWindow.on('hide', notifyMainWindowState);
  mainWindow.on('closed', () => {
    mainWindow = null;
    mainEverShown = false;
    notifyMainWindowState();
  });

  mainWindow.on('close', (e) => {
    if (app.isQuitting) return;
    const s = settingsStore.getSettings();
    if (s.unloadMainOnClose) {
      if (!s.hideNoticeShown) {
        settingsStore.patchSettings({ hideNoticeShown: true });
        try {
          new Notification({
            title: L('Shaz hafif modda arka planda', 'Shaz running in lightweight mode'),
            body: L('Alt+Space ile Dynamic Island’ı açabilirsiniz. Tamamen çıkmak için tepsi simgesini kullanın.',
              'Press Alt+Space to expand Dynamic Island. Use the tray icon to quit completely.'),
          }).show();
        } catch { /* ignore */ }
      }
      return;
    }

    e.preventDefault();
    mainWindow.hide();
    if (!s.hideNoticeShown) {
      settingsStore.patchSettings({ hideNoticeShown: true });
      try {
        new Notification({
          title: L('Shaz arka planda çalışıyor', 'Shaz is still running'),
          body: L('Alt+Space ile Dynamic Island’ı açın veya “Wake Up Shaz” deyin. Tamamen kapatmak için tepsi simgesinden Çıkış’ı seçin.',
            'Press Alt+Space for Dynamic Island or say “Wake Up Shaz”. Choose Quit from the tray to exit.'),
        }).show();
      } catch { /* ignore */ }
    }
  });

  if (isDev) mainWindow.loadURL('https://localhost:5173');
  else mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));

  return mainWindow;
}

function bringWindowToFront() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow({ showImmediately: true });
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainEverShown) {
    mainWindow.maximize();
    mainEverShown = true;
  }
  mainWindow.show();
  mainWindow.setAlwaysOnTop(true);
  mainWindow.focus();
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(false);
  }, 300);
}

/* --------------------------------------------------------------------------
   Settings Snapshot & Tray
   -------------------------------------------------------------------------- */
function getPublicAppSettings() {
  const s = settingsStore.getSettings();
  return {
    ...s,
    canAutoStart: startup.canAutoStart(),
    isPackaged: app.isPackaged,
    secretsEncrypted: settingsStore.isEncryptionAvailable(),
    secretFlags: settingsStore.getSecretStatus(),
    sqliteActive: !!db?.isSqlite,
    version: app.getVersion(),
  };
}

function broadcastSettings() {
  const pub = getPublicAppSettings();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app-settings-changed', pub);
  }
  miniHud?.send('app-settings-changed', pub);
  refreshTrayMenu();
}

function refreshTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate(trayTemplate()));
}

function trayTemplate() {
  const s = settingsStore.getSettings();
  const workspaces = db?.listWorkspaces?.() || [];
  return [
    {
      label: L('Dynamic Island Komut Barı (Alt+Space)', 'Dynamic Island Command Bar (Alt+Space)'),
      click: () => miniHud?.toggleExpand({ focus: true, mode: 'text' }),
    },
    {
      label: L('Tam 3D Shaz Penceresini Aç', 'Open Full 3D Shaz Window'),
      click: () => bringWindowToFront(),
    },
    {
      label: L('Sesli Dinlemeyi Başlat (Alt+Shift+Space)', 'Start Voice Listening (Alt+Shift+Space)'),
      click: () => {
        bringWindowToFront();
        setTimeout(() => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('trigger-voice-listening');
          }
        }, 250);
      },
    },
    { type: 'separator' },
    {
      label: L('Çalışma Modları', 'Workspaces'),
      submenu: workspaces.map((ws) => ({
        label: ws.name,
        click: () => void osControls.activateWorkspace(ws, runSystemTool),
      })),
    },
    { type: 'separator' },
    {
      label: L('Dynamic Island Mini HUD', 'Dynamic Island Mini HUD'),
      type: 'checkbox',
      checked: !!s.miniBar,
      click: (item) => {
        settingsStore.patchSettings({ miniBar: item.checked });
        if (item.checked) miniHud?.create();
        else miniHud?.destroy();
        broadcastSettings();
      },
    },
    {
      label: L('Tam ekran oyun/videoda gizle', 'Hide during fullscreen games/video'),
      type: 'checkbox',
      checked: !!s.hideOnFullscreen,
      click: (item) => {
        settingsStore.patchSettings({ hideOnFullscreen: item.checked });
        fullscreenGuard?.setEnabled(item.checked);
        broadcastSettings();
      },
    },
    {
      label: L('Mini HUD’ı ortaya al', 'Re-centre Mini HUD'),
      enabled: !!s.miniBar,
      click: () => miniHud?.recenter(),
    },
    { type: 'separator' },
    {
      label: L('Bilgisayar açılınca başlat', 'Start with Windows'),
      type: 'checkbox',
      checked: !!s.openAtLogin,
      enabled: startup.canAutoStart(),
      click: (item) => {
        const next = settingsStore.patchSettings({ openAtLogin: item.checked });
        startup.applyAutoStart(next);
        broadcastSettings();
      },
    },
    {
      label: L('Başlangıç Modu', 'Startup Mode'),
      submenu: [
        {
          label: L('Küçük Mod (Dynamic Island + Tepsi)', 'Compact (Dynamic Island + Tray)'),
          type: 'radio',
          checked: (s.startupMode || 'mini') === 'mini',
          click: () => {
            const next = settingsStore.patchSettings({ startupMode: 'mini' });
            startup.applyAutoStart(next);
            broadcastSettings();
          },
        },
        {
          label: L('Sadece Sistem Tepsisi (Görünmez)', 'System Tray Only (Silent)'),
          type: 'radio',
          checked: s.startupMode === 'tray',
          click: () => {
            const next = settingsStore.patchSettings({ startupMode: 'tray' });
            startup.applyAutoStart(next);
            broadcastSettings();
          },
        },
        {
          label: L('Tam Ekran Pencere', 'Full Window'),
          type: 'radio',
          checked: s.startupMode === 'full',
          click: () => {
            const next = settingsStore.patchSettings({ startupMode: 'full' });
            startup.applyAutoStart(next);
            broadcastSettings();
          },
        },
      ],
    },
    { type: 'separator' },
    {
      label: L('Çıkış', 'Quit'),
      click: () => {
        app.isQuitting = true;
        app.quit();
      },
    },
  ];
}

function createTray() {
  try {
    tray = new Tray(path.join(__dirname, 'icon.ico'));
    tray.setToolTip(L('Shaz v3 — Alt+Space veya tıkla', 'Shaz v3 — Alt+Space or click'));
    refreshTrayMenu();
    tray.on('click', () => {
      if (settingsStore.getSettings().miniBar) miniHud?.toggleExpand({ focus: true, mode: 'text' });
      else bringWindowToFront();
    });
    tray.on('double-click', () => bringWindowToFront());
  } catch (e) {
    console.warn('[Tray Error]:', e);
  }
}

/* --------------------------------------------------------------------------
   Persistent Reminder Scheduler (survives PC reboots!)
   -------------------------------------------------------------------------- */
function startReminderScheduler() {
  const tick = () => {
    if (!db) return;
    const due = db.popDueReminders(Date.now());
    for (const rem of due) {
      try {
        if (Notification.isSupported()) {
          new Notification({
            title: L('Shaz Hatırlatma', 'Shaz Reminder'),
            body: rem.title,
          }).show();
        }
      } catch { /* ignore */ }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('reminder-triggered', { id: rem.id, title: rem.title });
      }
      miniHud?.send('hud-status', { status: 'idle', text: `⏰ ${rem.title}` });
    }
  };
  tick();
  reminderTimer = setInterval(tick, 5000);
  reminderTimer.unref();
}

/* --------------------------------------------------------------------------
   Desktop Overlay, Screen Capture & System Tools
   -------------------------------------------------------------------------- */
let overlayWindow = null;
let overlayTimer = null;
let activeNumbers = null;
let pendingDesktopAction = null;

function activeDisplay() {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

async function yieldFocusToTarget() {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.minimize();
    await new Promise((r) => setTimeout(r, 220));
  }
}

async function ensureOverlay(display) {
  const bounds = display.bounds;
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.setBounds(bounds);
    if (!overlayWindow.isVisible()) overlayWindow.showInactive();
    return overlayWindow;
  }
  overlayWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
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
    focusable: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: OVERLAY_PRELOAD_PATH,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  overlayWindow.setIgnoreMouseEvents(true);
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setContentProtection(true);
  overlayWindow.on('closed', () => { overlayWindow = null; });
  await overlayWindow.loadFile(path.join(__dirname, 'overlay.html'));
  overlayWindow.showInactive();
  return overlayWindow;
}

function clearOverlay() {
  clearTimeout(overlayTimer);
  overlayTimer = null;
  activeNumbers = null;
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send('overlay-clear');
    overlayWindow.hide();
  }
}

async function sendOverlayMark(display, payload, autoClearMs = 0) {
  const win = await ensureOverlay(display);
  win.webContents.send('overlay-mark', payload);
  if (autoClearMs > 0) {
    clearTimeout(overlayTimer);
    overlayTimer = setTimeout(clearOverlay, autoClearMs);
  }
}

async function captureScreenData(display) {
  const miniWin = miniHud?.getWindow();
  const ours = [mainWindow, miniWin, overlayWindow].filter((w) => w && !w.isDestroyed() && w.isVisible());
  try {
    ours.forEach((w) => w.setContentProtection(true));
    await new Promise((r) => setTimeout(r, 120));
    const scale = Math.min(1, 1600 / (display.size.width * display.scaleFactor)) * display.scaleFactor;
    const thumbnailSize = {
      width: Math.round(display.size.width * scale),
      height: Math.round(display.size.height * scale),
    };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
    const source = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
    if (!source || source.thumbnail.isEmpty()) return null;
    return `data:image/jpeg;base64,${source.thumbnail.toJPEG(82).toString('base64')}`;
  } catch (e) {
    console.error('Screen capture error:', e);
    return null;
  } finally {
    ours.forEach((w) => { if (!w.isDestroyed()) w.setContentProtection(false); });
  }
}

async function executeDesktopClick({ x, y, button = 'left', count = 1, display }) {
  const targetDisplay = display || activeDisplay();
  await ensureOverlay(targetDisplay);
  await borrowPointerAndClick(screen, targetDisplay, x, y, {
    button,
    count,
    onMove: (nx, ny) => {
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send('overlay-mark', { action: 'pointer', x: nx, y: ny });
      }
    },
    onTap: () => {
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send('overlay-mark', { action: 'tap' });
      }
    },
  });
  clearTimeout(overlayTimer);
  overlayTimer = setTimeout(clearOverlay, 900);
}

async function desktopInspectAction() {
  await yieldFocusToTarget();
  const display = activeDisplay();
  const [image, snapshot] = await Promise.all([captureScreenData(display), snapshotWindows()]);
  const items = controlMap(snapshot, screen, display);
  return {
    image,
    hints: hints(items),
    controlCount: items.length,
    controls: items.slice(0, 48).map(({ name, role, x, y }) => ({ name, role, x, y })),
  };
}

const desktopOps = {
  async showNumbers(visible = true) {
    if (!visible) {
      clearOverlay();
      return { ok: true, message: L('Numaralar gizlendi.', 'Numbers hidden.') };
    }
    await yieldFocusToTarget();
    const display = activeDisplay();
    const snapshot = await snapshotWindows();
    const items = controlMap(snapshot, screen, display);
    if (!items.length) {
      return { ok: false, count: 0, message: L('Aktif pencerede numaralandırılacak kontrol bulunamadı.', 'No interactive controls found in the active window.') };
    }
    const { points, targets } = layoutNumbers(items, display.size);
    activeNumbers = { display, targets };
    await sendOverlayMark(display, { action: 'numbers', points }, 20000);
    return { ok: true, count: targets.length, message: L(`${targets.length} kontrol numaralandırıldı. "3'e tıkla" diyebilirsiniz.`, `${targets.length} controls numbered. Say "click 3" to act.`) };
  },
  async pointTo({ controlName, x, y, label }) {
    await yieldFocusToTarget();
    const display = activeDisplay();
    if (controlName) {
      const snapshot = await snapshotWindows();
      const items = controlMap(snapshot, screen, display);
      const match = findControlByName(items, controlName);
      if (match) {
        await sendOverlayMark(display, { action: 'box', x: match.left, y: match.top, w: match.w, h: match.h, text: label || match.name }, 5000);
        return { ok: true, found: true, message: L(`"${match.name}" gösterildi.`, `Highlighted "${match.name}".`) };
      }
      if (typeof x !== 'number' || typeof y !== 'number') {
        return { ok: false, found: false, message: L(`"${controlName}" kontrolü aktif pencerede bulunamadı.`, `Could not find "${controlName}" in the active window.`) };
      }
    }
    if (typeof x === 'number' && typeof y === 'number') {
      await sendOverlayMark(display, { action: 'label', x, y, text: label || controlName || '' }, 5000);
      return { ok: true, found: true, message: L('Konum işaretlendi.', 'Location highlighted.') };
    }
    return { ok: false, found: false, message: L('Gösterilecek hedef belirtilmedi.', 'No target specified.') };
  },
  async click({ x, y, button = 'left', count = 1, number, controlName, confirmed = false }) {
    let targetX = x, targetY = y, targetLabel = controlName || '', targetDisplay = activeDisplay();

    if (typeof number === 'number' && number >= 1) {
      if (!activeNumbers || !activeNumbers.targets[number - 1]) {
        return { ok: false, message: L(`${number} numaralı kontrol aktif değil. Önce "numaraları göster" deyin.`, `Number ${number} is not active. Say "show numbers" first.`) };
      }
      const item = activeNumbers.targets[number - 1];
      targetX = item.x; targetY = item.y; targetLabel = item.name; targetDisplay = activeNumbers.display;
      clearOverlay();
    } else if (controlName && (typeof targetX !== 'number' || typeof targetY !== 'number')) {
      const snapshot = await snapshotWindows();
      const items = controlMap(snapshot, screen, targetDisplay);
      const match = findControlByName(items, controlName);
      if (!match) return { ok: false, message: L(`"${controlName}" bulunamadı.`, `Could not find "${controlName}".`) };
      targetX = match.x; targetY = match.y; targetLabel = match.name;
    }

    if (typeof targetX !== 'number' || typeof targetY !== 'number') {
      return { ok: false, message: L('Tıklanacak koordinat belirlenemedi.', 'Could not determine click coordinates.') };
    }
    if (!confirmed && isRiskyAction(targetLabel)) {
      pendingDesktopAction = { type: 'click', params: { x: targetX, y: targetY, button, count, targetLabel, display: targetDisplay } };
      return {
        ok: false,
        needsConfirm: true,
        description: L(`"${targetLabel}" üzerine tıklamak üzeresiniz. Onaylıyor musunuz?`, `About to click "${targetLabel}". Confirm?`),
      };
    }

    await executeDesktopClick({ x: targetX, y: targetY, button, count, display: targetDisplay });
    return {
      ok: true,
      message: targetLabel
        ? L(`"${targetLabel}" tıklandı.`, `Clicked "${targetLabel}".`)
        : L(`(${Math.round(targetX)}, ${Math.round(targetY)}) konumuna tıklandı.`, `Clicked at (${Math.round(targetX)}, ${Math.round(targetY)}).`),
    };
  },
  async confirm({ allow }) {
    const action = pendingDesktopAction;
    pendingDesktopAction = null;
    if (!allow || !action) return { ok: false, message: L('İşlem iptal edildi.', 'Action cancelled.') };
    if (action.type === 'click') {
      await executeDesktopClick(action.params);
      return { ok: true, message: L(`"${action.params.targetLabel || 'Hedef'}" onaylandı ve tıklandı.`, `Confirmed and clicked "${action.params.targetLabel || 'target'}".`) };
    }
    return { ok: false, message: L('Bekleyen işlem bulunamadı.', 'No pending action.') };
  },
  async type({ text }) {
    const val = String(text || '');
    if (!val) return { ok: false, message: L('Yazılacak metin boş.', 'Text is empty.') };
    await typeText(val);
    return { ok: true, message: L('Metin yazıldı.', 'Typed text.') };
  },
  async press({ key }) {
    const k = String(key || '').trim();
    if (!k) return { ok: false, message: L('Tuş belirtilmedi.', 'No key specified.') };
    pressShortcut(k);
    return { ok: true, message: L(`"${k}" tuşuna basıldı.`, `Pressed "${k}".`) };
  },
  async scroll({ direction = 'down', amount = 4, x, y }) {
    await scrollAt(screen, activeDisplay(), direction, amount, x, y);
    return { ok: true, message: L(direction === 'up' ? 'Yukarı kaydırıldı.' : 'Aşağı kaydırıldı.', `Scrolled ${direction}.`) };
  },
};

function getSystemStatsSnapshot() {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  return {
    cpuUsage: Math.round(cpuLoad),
    cores: os.cpus().length,
    memUsage: Math.round((usedMem / totalMem) * 100),
    usedMemGB: (usedMem / (1024 ** 3)).toFixed(1),
    totalMemGB: (totalMem / (1024 ** 3)).toFixed(1),
  };
}

async function runSystemTool(name, args = {}) {
  const notesPath = path.join(app.getPath('userData'), 'shaz_notes.json');

  if (name === 'routine_action') {
    const type = String(args?.type || '');
    const value = String(args?.value || '').trim().slice(0, 1000);
    if (type === 'app') { name = 'open_app'; args = { appName: value }; }
    else if (type === 'search') { name = 'web_search'; args = { query: value, site: 'google' }; }
    else if (type === 'youtube') { name = 'web_search'; args = { query: value, site: 'youtube' }; }
    else if (type === 'media') { name = 'control_media'; args = { action: value || 'playpause' }; }
    else if (type === 'url') {
      try {
        const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('protocol');
        await shell.openExternal(url.href);
        return `${url.hostname} açıldı.`;
      } catch {
        return 'Geçersiz web adresi.';
      }
    } else if (type === 'file') {
      if (!value) return 'Dosya seçilmedi.';
      if (isBlockedFileExtension(value)) return 'Güvenlik nedeniyle yürütülebilir veya kısayol dosyaları açılamaz.';
      if (!fs.existsSync(value)) return 'Belirtilen dosya bulunamadı.';
      const err = await shell.openPath(value);
      return err ? `Açılamadı: ${err}` : `${path.basename(value)} açıldı.`;
    } else {
      return 'Bilinmeyen işlem.';
    }
  }

  if (name === 'open_app') {
    const appName = String(args.appName || '').toLowerCase();
    const match = APP_COMMANDS.find((a) => a.keys.some((k) => appName === k || appName.includes(k)));
    if (!match) {
      const dynamicMsg = await openWindowsApp(appName).catch(() => null);
      if (dynamicMsg) return dynamicMsg;
      return `${appName} için tanımlı bir kısayol yok.`;
    }
    if (!isInstalled(match)) {
      const dynamicMsg = await openWindowsApp(appName).catch(() => null);
      if (dynamicMsg) return dynamicMsg;
      if (match.browser) {
        await shell.openExternal('https://www.google.com');
        return `${match.label} yüklü değil; varsayılan tarayıcı açıldı.`;
      }
      return `${match.label} bu bilgisayarda yüklü değil.`;
    }
    return new Promise((resolve) => {
      exec(match.cmd, { windowsHide: true }, (err) => {
        resolve(err ? `${match.label} açılamadı.` : `${match.label} açıldı.`);
      });
    });
  }

  if (name === 'web_search') {
    const query = String(args.query || '').slice(0, 300);
    const q = encodeURIComponent(query);
    const sites = {
      google: `https://www.google.com/search?q=${q}`,
      youtube: `https://www.youtube.com/results?search_query=${q}`,
      maps: `https://www.google.com/maps/search/${q}`,
      wikipedia: `https://tr.wikipedia.org/w/index.php?search=${q}`,
      translate: `https://translate.google.com/?sl=auto&tl=tr&text=${q}`,
    };
    const site = Object.prototype.hasOwnProperty.call(sites, args.site) ? args.site : 'google';
    await shell.openExternal(sites[site]);
    return `"${query}" için ${site === 'youtube' ? 'YouTube' : site === 'maps' ? 'haritada' : 'tarayıcıda'} arama açıldı.`;
  }

  if (name === 'lock_screen') {
    exec('rundll32.exe user32.dll,LockWorkStation', { windowsHide: true });
    return 'Bilgisayar kilitlendi.';
  }

  if (name === 'get_system_status') {
    const health = osControls.getSystemHealthExtended();
    return `İşlemci yükü %${Math.round(cpuLoad)}, ${health.cores} çekirdek. Bellek %${health.memPercent} dolu (${health.memUsedGb} / ${health.memTotalGb} GB). Sistem ${health.uptimeHours} saattir açık.`;
  }

  if (name === 'save_memory') {
    db?.saveMemory(args.key, args.value, args.category || 'general');
    return `Kalıcı hafızaya kaydedildi: ${args.key} = ${args.value}`;
  }

  if (name === 'get_memory') {
    const rows = db?.listMemories('') || [];
    if (!rows.length) return 'Hafızada henüz kayıtlı bilgi yok.';
    const obj = {};
    for (const r of rows) obj[r.key] = { value: r.value, category: r.category, updatedAt: r.updated_at };
    return JSON.stringify(obj);
  }

  if (name === 'search_file') {
    const fileName = (args.fileName || args.query || '').toLowerCase();
    const targetFolder = (args.targetFolder || '').toLowerCase();
    const userHome = app.getPath('home');
    let searchPaths = [
      path.join(userHome, 'Downloads'),
      path.join(userHome, 'Desktop'),
      path.join(userHome, 'Documents'),
    ];
    if (targetFolder.includes('download') || targetFolder.includes('indirilen')) searchPaths = [path.join(userHome, 'Downloads')];
    else if (targetFolder.includes('desktop') || targetFolder.includes('masaüstü')) searchPaths = [path.join(userHome, 'Desktop')];
    else if (targetFolder.includes('document') || targetFolder.includes('belge')) searchPaths = [path.join(userHome, 'Documents')];

    for (const dirPath of searchPaths) {
      try {
        if (!fs.existsSync(dirPath)) continue;
        const files = fs.readdirSync(dirPath);
        const blocked = /\.(exe|msi|bat|cmd|com|scr|ps1|vbs|vbe|js|jse|wsf|wsh|hta|pif|cpl|jar|reg|lnk)$/i;
        const found = fileName && files.find((f) => f.toLowerCase().includes(fileName) && !blocked.test(f));
        if (found) {
          await shell.openPath(path.join(dirPath, found));
          return `${found} dosyası bulundu ve açıldı.`;
        }
      } catch { /* skip */ }
    }
    return `${fileName} adlı dosya veya klasör bulunamadı.`;
  }

  if (name === 'set_reminder') {
    const title = args.title || 'Anımsatıcı';
    const delaySeconds = Math.max(5, parseInt(args.delaySeconds || 60, 10));
    const repeatRule = ['once', 'hourly', 'daily'].includes(args.repeat) ? args.repeat : 'once';
    db?.addReminder({ title, triggerAt: Date.now() + delaySeconds * 1000, repeatRule });
    const repLabel = repeatRule === 'daily' ? ' (her gün)' : repeatRule === 'hourly' ? ' (her saat)' : '';
    return `Kalıcı hatırlatma ayarlandı: ${delaySeconds} saniye sonra "${title}"${repLabel}.`;
  }

  if (name === 'control_media') {
    const action = String(args.action || '').toLowerCase();
    const keys = [
      { match: ['play', 'pause', 'durdur', 'başlat'], code: 179, label: 'Oynat/duraklat' },
      { match: ['next', 'sonraki', 'geç'], code: 176, label: 'Sonraki parça' },
      { match: ['prev', 'önceki'], code: 177, label: 'Önceki parça' },
      { match: ['mute', 'sessiz'], code: 173, label: 'Ses kapatıldı/açıldı' },
      { match: ['volume_up', 'volup', 'yükselt', 'arttır'], code: 175, label: 'Ses yükseltildi', repeat: 3 },
      { match: ['volume_down', 'voldown', 'kıs', 'azalt'], code: 174, label: 'Ses kısıldı', repeat: 3 },
    ];
    const k = keys.find((x) => x.match.some((m) => action.includes(m)));
    if (k) {
      const presses = Array(k.repeat || 1).fill(`$w.SendKeys([char]${k.code})`).join('; ');
      exec(`powershell -NoProfile -Command "$w = New-Object -ComObject WScript.Shell; ${presses}"`, { windowsHide: true });
      return `${k.label}.`;
    }
    return 'Medya aksiyonu anlaşılamadı.';
  }

  if (name === 'save_note') {
    try {
      let notes = [];
      if (fs.existsSync(notesPath)) notes = JSON.parse(fs.readFileSync(notesPath, 'utf-8'));
      const newNote = { id: Date.now().toString(), text: args.text, date: new Date().toLocaleString('tr-TR') };
      notes.unshift(newNote);
      fs.writeFileSync(notesPath, JSON.stringify(notes, null, 2));
      return `Not kaydedildi: "${args.text}"`;
    } catch (e) {
      return `Not kaydetme hatası: ${e.message}`;
    }
  }

  if (name === 'get_notes') {
    try {
      if (!fs.existsSync(notesPath)) return JSON.stringify([]);
      return fs.readFileSync(notesPath, 'utf-8');
    } catch {
      return JSON.stringify([]);
    }
  }

  if (name === 'delete_note') {
    try {
      if (fs.existsSync(notesPath)) {
        let notes = JSON.parse(fs.readFileSync(notesPath, 'utf-8'));
        notes = notes.filter((n) => n.id !== args.id);
        fs.writeFileSync(notesPath, JSON.stringify(notes, null, 2));
      }
      return 'Not silindi.';
    } catch {
      return 'Not silinemedi.';
    }
  }

  return 'Bilinmeyen sistem fonksiyonu.';
}

async function synthesizeEdgeTts({ text, voice, rate, pitch }) {
  const allowed = /^[a-z]{2}-[A-Z]{2}-[A-Za-z]+Neural$/;
  const selectedVoice = allowed.test(voice || '') ? voice : (uiTr ? 'tr-TR-AhmetNeural' : 'en-US-AndrewMultilingualNeural');
  const pct = (v) => {
    const n = Math.round(((Number(v) || 1) - 1) * 100);
    return `${n >= 0 ? '+' : ''}${Math.max(-50, Math.min(50, n))}%`;
  };
  try {
    const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
    const tts = new MsEdgeTTS();
    await tts.setMetadata(selectedVoice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(String(text || '').slice(0, 3000), { rate: pct(rate), pitch: pct(pitch) });
    return await new Promise((resolve, reject) => {
      const chunks = [];
      const timer = setTimeout(() => reject(new Error('TTS timeout')), 15000);
      audioStream.on('data', (chunk) => chunks.push(chunk));
      audioStream.on('end', () => {
        clearTimeout(timer);
        const buffer = Buffer.concat(chunks);
        resolve(buffer.length ? buffer.toString('base64') : null);
      });
      audioStream.on('error', (err) => { clearTimeout(timer); reject(err); });
    });
  } catch (e) {
    console.error('[Edge TTS Error]:', e);
    return null;
  }
}

/* --------------------------------------------------------------------------
   Global IPC Registration (Registered ONCE — safe across lazy window cycles)
   -------------------------------------------------------------------------- */
function registerIpcHandlers() {
  ipcMain.on('window-minimize', () => mainWindow && !mainWindow.isDestroyed() && mainWindow.minimize());
  ipcMain.on('window-maximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('window-close', () => mainWindow && !mainWindow.isDestroyed() && mainWindow.close());
  ipcMain.on('show-and-focus-window', () => bringWindowToFront());

  ipcMain.handle('open-external', async (_e, rawUrl) => {
    try {
      const parsed = new URL(String(rawUrl || ''));
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
      await shell.openExternal(parsed.href);
      return true;
    } catch {
      return false;
    }
  });

  // Encrypted Secrets
  ipcMain.handle('get-secret', (_e, key) => settingsStore.getSecret(key));
  ipcMain.handle('set-secret', (_e, { key, value }) => {
    const res = settingsStore.setSecret(key, value);
    broadcastSettings();
    return res;
  });
  ipcMain.handle('get-secret-status', () => settingsStore.getSecretStatus());

  // App Settings & Auto-Start
  ipcMain.handle('get-app-settings', () => getPublicAppSettings());
  ipcMain.handle('get-auto-start-status', () => startup.getAutoStartStatus(settingsStore.getSettings()));
  ipcMain.handle('set-app-settings', (_e, patch) => {
    const next = settingsStore.patchSettings(patch);
    if (typeof patch?.openAtLogin === 'boolean' || typeof patch?.startupMode === 'string') {
      startup.applyAutoStart(next);
    }
    if (typeof patch?.miniBar === 'boolean') {
      if (patch.miniBar) miniHud?.create();
      else miniHud?.destroy();
    }
    if (typeof patch?.hideOnFullscreen === 'boolean') {
      fullscreenGuard?.setEnabled(patch.hideOnFullscreen);
    }
    if (patch?.language === 'tr-TR' || patch?.language === 'en-US') {
      uiTr = patch.language === 'tr-TR';
    }
    broadcastSettings();
    return getPublicAppSettings();
  });

  ipcMain.handle('focus-app', () => { bringWindowToFront(); return true; });

  // State mirror from main window -> Dynamic Island
  ipcMain.on('shaz-state', (_e, state) => {
    lastShazState = state;
    const tr = (state?.language || 'tr-TR') === 'tr-TR';
    if (tr !== uiTr) {
      uiTr = tr;
      settingsStore.patchSettings({ language: tr ? 'tr-TR' : 'en-US' });
      refreshTrayMenu();
    }
    miniHud?.send('shaz-state', state);
  });
  ipcMain.on('shaz-level', (_e, level) => miniHud?.send('shaz-level', level));

  // Mini HUD interactions
  ipcMain.on('mini-action', (_e, action) => {
    const mainActive = !!(mainWindow && !mainWindow.isDestroyed());
    if (action === 'open') bringWindowToFront();
    else if (action === 'listen' && mainActive) mainWindow.webContents.send('mini-listen');
    else if (action === 'stop') {
      aiBridge?.abort();
      if (mainActive) mainWindow.webContents.send('mini-stop');
    } else if (action === 'mute' && mainActive) mainWindow.webContents.send('mini-mute');
    else if (action === 'screen' && mainActive) mainWindow.webContents.send('mini-screen');
    else if (action === 'center') miniHud?.recenter();
    else if (action === 'hide') {
      settingsStore.patchSettings({ miniBar: false });
      miniHud?.destroy();
      broadcastSettings();
    }
  });

  ipcMain.on('mini-move-start', () => miniHud?.startMove());
  ipcMain.on('mini-move', () => miniHud?.move());
  ipcMain.on('mini-move-end', () => miniHud?.endMove());
  ipcMain.on('mini-resize', (_e, size) => miniHud?.resize(size));

  // Dynamic Island Headless AI Bridge
  ipcMain.handle('hud-get-state', () => ({
    settings: getPublicAppSettings(),
    hasApiKey: settingsStore.hasSecret('geminiApiKey') || settingsStore.hasSecret('openaiApiKey') || settingsStore.hasSecret('anthropicApiKey') || settingsStore.getSettings().aiProvider === 'ollama',
    mainLoaded: !!(mainWindow && !mainWindow.isDestroyed()),
    lastState: lastShazState,
    context: contextEngine?.getCurrentContext?.() || null,
    workspaces: db?.listWorkspaces?.() || [],
    mcpToolCount: mcpManager?.getAggregatedTools?.().length || 0,
  }));
  ipcMain.handle('hud-set-expanded', (_e, { expanded, focus }) => {
    miniHud?.setExpanded(!!expanded, !!focus);
    return true;
  });
  ipcMain.handle('hud-ask', (_e, payload) => aiBridge.ask(payload || {}));
  ipcMain.handle('hud-voice-ask', (_e, payload) => aiBridge.voiceAsk(payload || {}));
  ipcMain.handle('hud-abort', () => { aiBridge.abort(); return true; });
  ipcMain.handle('hud-clear', () => { aiBridge.clearHistory(); return true; });
  ipcMain.handle('hud-confirm', (_e, payload) => aiBridge.confirmPending(payload || {}));
  ipcMain.handle('hud-tts', (_e, payload) => synthesizeEdgeTts(payload || {}));

  // Audio Ducking
  ipcMain.handle('audio-duck', () => audioDucker?.duck());
  ipcMain.handle('audio-unduck', (_e, immediate) => audioDucker?.unduck(!!immediate));

  // Persistent Database, Reminders, Context, Clipboard & Workspaces
  ipcMain.handle('db-list-memories', (_e, q) => db?.listMemories(q || '') || []);
  ipcMain.handle('db-save-memory', (_e, { key, value, category }) => db?.saveMemory(key, value, category || 'general'));
  ipcMain.handle('db-delete-memory', (_e, key) => db?.deleteMemory(key));
  ipcMain.handle('db-get-messages', (_e, opts) => db?.getRecentMessages(opts || {}) || []);
  ipcMain.handle('db-append-message', (_e, msg) => db?.appendMessage(msg || {}));
  ipcMain.handle('db-clear-messages', () => db?.clearMessages());
  ipcMain.handle('db-list-reminders', (_e, opts) => db?.listReminders(opts || {}) || []);
  ipcMain.handle('db-add-reminder', (_e, r) => db?.addReminder(r || {}));
  ipcMain.handle('db-delete-reminder', (_e, id) => db?.deleteReminder(id));
  ipcMain.handle('db-list-clipboard', (_e, limit) => db?.listClipboard(limit || 20) || []);
  ipcMain.handle('db-clear-clipboard', () => db?.clearClipboard());
  ipcMain.handle('db-write-clipboard', (_e, text) => osControls.writeClipboardText(text));
  ipcMain.handle('context-get', () => contextEngine?.getCurrentContext?.() || null);

  ipcMain.handle('workspace-list', () => db?.listWorkspaces() || []);
  ipcMain.handle('workspace-save', (_e, ws) => {
    const saved = db?.saveWorkspace(ws || {});
    refreshTrayMenu();
    return saved;
  });
  ipcMain.handle('workspace-delete', (_e, id) => {
    db?.deleteWorkspace(id);
    refreshTrayMenu();
    return true;
  });
  ipcMain.handle('workspace-activate', async (_e, id) => {
    const ws = (db?.listWorkspaces() || []).find((w) => w.id === id);
    return osControls.activateWorkspace(ws, runSystemTool);
  });
  ipcMain.handle('os-list-windows', () => osControls.listOpenWindows());
  ipcMain.handle('os-focus-window', (_e, query) => osControls.focusWindowByQuery(query));
  ipcMain.handle('os-tile-windows', () => osControls.tileTopTwoWindows());

  // Ollama & MCP Client
  ipcMain.handle('ollama-list-models', (_e, url) => listOllamaModels(url || settingsStore.getSettings().ollamaUrl));
  ipcMain.handle('mcp-list-servers', () => mcpManager?.listServers() || []);
  ipcMain.handle('mcp-get-templates', () => mcpManager?.templates || []);
  ipcMain.handle('mcp-upsert-server', (_e, srv) => mcpManager?.upsertServer(srv));
  ipcMain.handle('mcp-remove-server', (_e, id) => mcpManager?.removeServer(id));
  ipcMain.handle('mcp-reconnect-server', (_e, id) => mcpManager?.connectServer(id));
  ipcMain.handle('mcp-list-tools', () => mcpManager?.getAggregatedTools() || []);
  ipcMain.handle('mcp-call-tool', (_e, { name, args }) => mcpManager?.callPrefixedTool(name, args));

  // Update checker
  ipcMain.handle('check-updates', () => checkForUpdates(app.getVersion()));

  // Safe allowlisted reader for MediaPipe WASM & hand model in packaged file:// builds
  const MEDIAPIPE_ASSETS = {
    wasm: path.join(__dirname, '../dist/mediapipe/vision_wasm_internal.wasm'),
    model: path.join(__dirname, '../dist/models/hand_landmarker.task'),
  };
  ipcMain.handle('read-mediapipe-asset', (_e, kind) => {
    const filePath = MEDIAPIPE_ASSETS[kind];
    if (!filePath || !fs.existsSync(filePath)) return null;
    try {
      return fs.readFileSync(filePath);
    } catch {
      return null;
    }
  });

  // OS-Wide Air-Mouse IPC (high-frequency one-way move/scroll/volume + click/switch)
  let airMouseDragging = false;
  ipcMain.on('airmouse-move', (_e, { x, y }) => {
    try {
      moveCursorNormalized(screen, screen.getPrimaryDisplay(), x, y);
    } catch { /* ignore */ }
  });
  ipcMain.handle('airmouse-click', (_e, { button = 'left', count = 1 } = {}) => {
    try {
      clickCurrentCursor(button === 'right' ? 'right' : 'left', count);
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.on('airmouse-drag-state', (_e, { down, button = 'left' } = {}) => {
    try {
      airMouseDragging = !!down;
      setMouseButtonState(button === 'right' ? 'right' : 'left', !!down);
    } catch { /* ignore */ }
  });
  ipcMain.on('airmouse-scroll', (_e, { delta } = {}) => {
    try { smoothScrollDelta(delta); } catch { /* ignore */ }
  });
  ipcMain.on('airmouse-volume', (_e, { steps } = {}) => {
    try { adjustVolumeKey(steps); } catch { /* ignore */ }
  });
  ipcMain.handle('airmouse-desktop-switch', (_e, direction) => {
    try {
      pressShortcut(direction === 'left' ? 'win+ctrl+left' : 'win+ctrl+right');
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.handle('airmouse-maximize', () => {
    try {
      pressShortcut('win+up');
      return true;
    } catch {
      return false;
    }
  });
  app.on('before-quit', () => {
    if (airMouseDragging) {
      try { setMouseButtonState('left', false); } catch { /* ignore */ }
    }
  });

  // File pickers & Quick Files
  ipcMain.handle('pick-file', async () => {
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const res = await dialog.showOpenDialog(parent, {
      title: 'Açılacak program veya dosyayı seçin',
      properties: ['openFile'],
      filters: [
        { name: 'Programlar ve kısayollar', extensions: ['exe', 'lnk', 'url', 'bat', 'cmd'] },
        { name: 'Tüm dosyalar', extensions: ['*'] },
      ],
    });
    return res.canceled ? null : res.filePaths[0] || null;
  });

  ipcMain.handle('list-quick-files', () => {
    const userHome = app.getPath('home');
    const dirs = [
      { key: 'desktop', dir: path.join(userHome, 'Desktop') },
      { key: 'downloads', dir: path.join(userHome, 'Downloads') },
      { key: 'documents', dir: path.join(userHome, 'Documents') },
    ];
    const blocked = /\.(exe|msi|bat|cmd|com|scr|ps1|vbs|vbe|js|jse|wsf|wsh|hta|pif|cpl|jar|reg|lnk|ini|tmp)$/i;
    const out = [];
    for (const d of dirs) {
      try {
        if (!fs.existsSync(d.dir)) continue;
        for (const name of fs.readdirSync(d.dir)) {
          if (name.startsWith('.') || blocked.test(name)) continue;
          const full = path.join(d.dir, name);
          try {
            const st = fs.statSync(full);
            if (!st.isFile()) continue;
            out.push({
              name,
              folder: d.key,
              ext: path.extname(name).replace('.', '').toUpperCase() || 'FILE',
              path: full,
              size: st.size,
              mtimeMs: st.mtimeMs,
            });
          } catch { /* skip */ }
        }
      } catch { /* skip */ }
    }
    out.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return out.slice(0, 14);
  });

  ipcMain.handle('open-quick-file', async (_e, filePath) => {
    const p = String(filePath || '');
    const userHome = app.getPath('home');
    const allowedDirs = [
      path.join(userHome, 'Desktop'),
      path.join(userHome, 'Downloads'),
      path.join(userHome, 'Documents'),
    ];
    if (!isSafeQuickFile(p, allowedDirs)) return { ok: false, error: 'Blocked or outside allowed folders' };
    const err = await shell.openPath(p);
    return { ok: !err, error: err || '' };
  });

  ipcMain.handle('get-qr-info', async () => mobileServer.getQrInfo());
  ipcMain.handle('execute-tool', async (_event, { name, args }) => runSystemTool(name, args));
  ipcMain.handle('get-system-stats', async () => getSystemStatsSnapshot());
  ipcMain.handle('capture-screen', async () => captureScreenData(activeDisplay()));
  ipcMain.handle('desktop-inspect', async () => desktopInspectAction());
  ipcMain.handle('desktop-show-numbers', async () => desktopOps.showNumbers(true));
  ipcMain.handle('desktop-hide-numbers', async () => desktopOps.showNumbers(false));
  ipcMain.handle('desktop-point-to', async (_e, args) => desktopOps.pointTo(args || {}));
  ipcMain.handle('desktop-click', async (_e, args) => desktopOps.click(args || {}));
  ipcMain.handle('desktop-confirm', async (_e, args) => desktopOps.confirm(args || {}));
  ipcMain.handle('desktop-type', async (_e, args) => desktopOps.type(args || {}));
  ipcMain.handle('desktop-press', async (_e, args) => desktopOps.press(args || {}));
  ipcMain.handle('desktop-scroll', async (_e, args) => desktopOps.scroll(args || {}));
  ipcMain.handle('synthesize-speech', async (_e, args) => synthesizeEdgeTts(args || {}));
}

/* --------------------------------------------------------------------------
   App Lifecycle & Single-Instance Lock
   -------------------------------------------------------------------------- */
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!argv.includes('--hidden')) bringWindowToFront();
    else if (argv.includes('--mini')) miniHud?.create();
  });
}

app.on('before-quit', () => {
  app.isQuitting = true;
  if (reminderTimer) clearInterval(reminderTimer);
  fullscreenGuard?.stop();
  contextEngine?.stop();
  aiBridge?.abort();
  void audioDucker?.unduck(true);
  mcpManager?.shutdown();
  db?.close();
});

app.on('certificate-error', (event, _webContents, url, _error, _certificate, callback) => {
  let host = '';
  try { host = new URL(url).hostname; } catch { /* ignore */ }
  if (isDev && (host === 'localhost' || host === '127.0.0.1')) {
    event.preventDefault();
    callback(true);
    return;
  }
  callback(false);
});

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
    const s = settingsStore.loadSettings();
    uiTr = (s.language || 'tr-TR') === 'tr-TR';

    const userDataDir = app.getPath('userData');
    db = createDatabase({
      dataDir: userDataDir,
      legacyMemoryPath: path.join(userDataDir, 'shaz_memory.json'),
    });

    mcpManager = createMcpManager({ dataDir: userDataDir });
    void mcpManager.connectAllEnabled();

    modelRouter = createModelRouter({
      getSecrets: settingsStore.getAllSecrets,
      getConfig: settingsStore.getSettings,
    });

    audioDucker = createAudioDucker({
      isEnabled: () => !!settingsStore.getSettings().audioDucking,
    });

    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(['media', 'audioCapture', 'videoCapture', 'notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(permission));
    });
    ses.setPermissionCheckHandler((_wc, permission) =>
      ['media', 'audioCapture', 'videoCapture', 'notifications', 'fullscreen'].includes(permission),
    );
    if (typeof ses.setDevicePermissionHandler === 'function') {
      ses.setDevicePermissionHandler(() => true);
    }
    registerMediaHandlers(ipcMain, ses);

    if (app.isPackaged) startup.applyAutoStart(s);

    miniHud = createMiniHudController({
      isDev,
      preloadPath: PRELOAD_PATH,
      getSettings: settingsStore.getSettings,
      patchSettings: settingsStore.patchSettings,
      onReadyState: (win) => {
        if (lastShazState) win.webContents.send('shaz-state', lastShazState);
        win.webContents.send('app-settings-changed', getPublicAppSettings());
        win.webContents.send('hud-main-window-state', {
          loaded: !!(mainWindow && !mainWindow.isDestroyed()),
          visible: !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()),
        });
      },
    });

    contextEngine = createContextEngine({
      clipboard,
      db,
      onContextUpdate: (ctx) => {
        miniHud?.send('context-updated', ctx);
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('context-updated', ctx);
      },
      onClipboardChange: (clip) => {
        miniHud?.send('clipboard-updated', clip);
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('clipboard-updated', clip);
      },
    });
    contextEngine.start();

    aiBridge = createAiBridge({
      modelRouter,
      mcpManager,
      db,
      contextEngine,
      osControls,
      getSecrets: settingsStore.getAllSecrets,
      getSettings: settingsStore.getSettings,
      runSystemTool,
      captureScreen: () => captureScreenData(activeDisplay()),
      inspectDesktop: desktopInspectAction,
      desktopOps,
      emit: (channel, payload) => miniHud?.send(channel, payload),
    });

    mobileServer = createMobileServer({
      getStatus: () => getSystemStatsSnapshot(),
      onCommand: async (text) => {
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
          mainWindow.webContents.send('mobile-command', { text });
          return 'Ana pencereye iletildi.';
        }
        const res = await aiBridge.ask({ text });
        return res?.text || res?.error || 'Tamamlandı.';
      },
      onQuickAction: async (action) => {
        if (action === 'screen') {
          const res = await aiBridge.ask({ text: 'Ekranda ne görüyorsun? Kısaca özetle.', includeScreen: true });
          return res?.text || 'Analiz edildi.';
        }
        if (action === 'tile') return (await osControls.tileTopTwoWindows()).message;
        if (action === 'lock') return runSystemTool('lock_screen', {});
        if (action.startsWith('ws:')) {
          const ws = (db?.listWorkspaces() || []).find((w) => w.id === action.slice(3));
          return (await osControls.activateWorkspace(ws, runSystemTool)).message;
        }
        return runSystemTool('control_media', { action });
      },
    });

    fullscreenGuard = createFullscreenGuard({
      onChange: (isFullscreen) => miniHud?.setHiddenByFullscreen(isFullscreen),
    });
    fullscreenGuard.setEnabled(!!s.hideOnFullscreen);
    fullscreenGuard.start();

    startReminderScheduler();
    registerIpcHandlers();
    createTray();

    const shouldShowMini = startMiniFlag || (s.miniBar && !startTrayOnly);
    if (shouldShowMini) miniHud.create();
    if (!startHidden) createMainWindow({ showImmediately: true });

    screen.on('display-metrics-changed', () => miniHud?.place());
    screen.on('display-added', () => miniHud?.place());
    screen.on('display-removed', () => miniHud?.place());

    globalShortcut.register('Alt+Space', () => {
      miniHud?.toggleExpand({ focus: true, mode: 'text' });
    });

    globalShortcut.register('Alt+Shift+Space', () => {
      bringWindowToFront();
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('trigger-voice-listening');
        }
      }, 250);
    });

    // Emergency panic toggle to immediately disable OS Air-Mouse from anywhere on Windows
    globalShortcut.register('CommandOrControl+Alt+H', () => {
      try { setMouseButtonState('left', false); } catch { /* ignore */ }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('airmouse-panic-off');
      }
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow({ showImmediately: true });
    });
  });
}

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (app.isQuitting && process.platform !== 'darwin') app.quit();
});
