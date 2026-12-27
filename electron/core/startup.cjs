const fs = require('fs');
const path = require('path');
const { app, shell } = require('electron');

function startupShortcutPath() {
  return path.join(
    app.getPath('appData'),
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Startup',
    'Shaz.lnk',
  );
}

function getStartupArgs(startupMode) {
  if (startupMode === 'full') return [];
  if (startupMode === 'tray') return ['--hidden', '--tray'];
  return ['--hidden', '--mini'];
}

function getLocalVbsPath() {
  const repoRoot = path.resolve(__dirname, '../..');
  const vbs = path.join(repoRoot, 'launch.vbs');
  return fs.existsSync(vbs) ? vbs : null;
}

function canAutoStart() {
  if (process.platform !== 'win32') return false;
  return app.isPackaged || !!getLocalVbsPath();
}

function applyAutoStart(settings) {
  if (process.platform !== 'win32') {
    return { ok: false, canAutoStart: false, method: 'unsupported' };
  }

  const enabled = !!settings.openAtLogin;
  const mode = settings.startupMode || 'mini';
  const args = getStartupArgs(mode);
  const lnk = startupShortcutPath();

  if (app.isPackaged) {
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    try {
      app.setLoginItemSettings({
        openAtLogin: enabled,
        path: exe,
        args,
      });
    } catch (e) {
      console.warn('[Startup] setLoginItemSettings failed:', e.message);
    }

    try {
      if (enabled) {
        shell.writeShortcutLink(lnk, 'create', {
          target: exe,
          args: args.join(' '),
          cwd: path.dirname(exe),
          description: 'Shaz AI Assistant',
          icon: exe,
          iconIndex: 0,
        });
      } else if (fs.existsSync(lnk)) {
        fs.unlinkSync(lnk);
      }
    } catch (e) {
      console.warn('[Startup] shortcut update failed:', e.message);
    }

    return { ok: true, canAutoStart: true, method: 'packaged', enabled, mode, shortcutExists: fs.existsSync(lnk) };
  }

  // Unpacked/local installation support: use launch.vbs via Windows Startup folder
  const vbs = getLocalVbsPath();
  if (!vbs) {
    return { ok: false, canAutoStart: false, method: 'none', enabled: false, mode };
  }

  const wscript = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
  const icon = path.resolve(__dirname, '../icon.ico');
  const argLine = `"${vbs}"${args.length ? ' ' + args.join(' ') : ''}`;

  try {
    if (enabled) {
      shell.writeShortcutLink(lnk, 'create', {
        target: wscript,
        args: argLine,
        cwd: path.dirname(vbs),
        description: 'Shaz AI Assistant (Background)',
        icon: fs.existsSync(icon) ? icon : wscript,
        iconIndex: 0,
      });
    } else if (fs.existsSync(lnk)) {
      fs.unlinkSync(lnk);
    }
    return { ok: true, canAutoStart: true, method: 'local-vbs', enabled, mode, shortcutExists: fs.existsSync(lnk) };
  } catch (e) {
    console.warn('[Startup] local shortcut update failed:', e.message);
    return { ok: false, canAutoStart: true, method: 'local-vbs', enabled, mode, error: e.message };
  }
}

function getAutoStartStatus(settings) {
  const lnk = startupShortcutPath();
  return {
    canAutoStart: canAutoStart(),
    isPackaged: app.isPackaged,
    enabled: !!settings.openAtLogin,
    startupMode: settings.startupMode || 'mini',
    shortcutExists: process.platform === 'win32' ? fs.existsSync(lnk) : false,
    shortcutPath: lnk,
  };
}

module.exports = {
  applyAutoStart,
  getAutoStartStatus,
  canAutoStart,
  getStartupArgs,
};
