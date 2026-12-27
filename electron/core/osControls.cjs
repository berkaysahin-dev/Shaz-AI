// Deep Windows OS Controls: Workspace launcher, window tiling, open window enumeration,
// clipboard read/write, and approval-gated command runner.

const { execFile } = require('child_process');
const os = require('os');
const { shell, clipboard, screen } = require('electron');

function runPowerShell(script, timeoutMs = 8000) {
  if (process.platform !== 'win32') return Promise.resolve({ ok: false, stdout: '', stderr: 'Windows only' });
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 256 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout || '').trim(),
          stderr: String(stderr || err?.message || '').trim(),
        });
      },
    );
  });
}

async function listOpenWindows() {
  const ps = `
    Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } |
    Select-Object -First 25 Id, ProcessName, MainWindowTitle |
    ConvertTo-Json -Compress
  `;
  const res = await runPowerShell(ps, 5000);
  if (!res.ok || !res.stdout) return [];
  try {
    const parsed = JSON.parse(res.stdout);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.map((w) => ({
      pid: w.Id,
      app: w.ProcessName,
      title: w.MainWindowTitle,
    }));
  } catch {
    return [];
  }
}

async function focusWindowByQuery(query) {
  const clean = String(query || '').trim().replace(/'/g, "''");
  if (!clean) return { ok: false, message: 'Pencere adı belirtilmedi.' };
  const ps = `
    Add-Type @"
      using System;
      using System.Runtime.InteropServices;
      public class WFocus {
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
      }
"@
    $p = Get-Process | Where-Object {
      $_.MainWindowHandle -ne 0 -and (
        $_.MainWindowTitle -like '*${clean}*' -or $_.ProcessName -like '*${clean}*'
      )
    } | Select-Object -First 1
    if ($p) {
      [WFocus]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
      [WFocus]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
      Write-Output $p.MainWindowTitle
    }
  `;
  const res = await runPowerShell(ps, 5000);
  if (res.ok && res.stdout) return { ok: true, message: `"${res.stdout}" öne getirildi.` };
  return { ok: false, message: `"${query}" ile eşleşen açık pencere bulunamadı.` };
}

async function tileTopTwoWindows() {
  const wa = screen.getPrimaryDisplay().workArea;
  const halfW = Math.floor(wa.width / 2);
  const ps = `
    Add-Type @"
      using System;
      using System.Runtime.InteropServices;
      public class WTile {
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
        [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int ht, bool r);
      }
"@
    $wins = Get-Process | Where-Object {
      $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -and $_.ProcessName -notmatch '^(electron|Shaz|TextInputHost|ApplicationFrameHost)$'
    } | Select-Object -First 2
    $i = 0
    foreach ($w in $wins) {
      [WTile]::ShowWindow($w.MainWindowHandle, 9) | Out-Null
      $x = ${wa.x} + ($i * ${halfW})
      [WTile]::MoveWindow($w.MainWindowHandle, $x, ${wa.y}, ${halfW}, ${wa.height}, $true) | Out-Null
      $i++
    }
    Write-Output $i
  `;
  const res = await runPowerShell(ps, 6000);
  const count = parseInt(res.stdout, 10) || 0;
  return {
    ok: count > 0,
    message: count >= 2 ? 'İki pencere yan yana hizalandı.' : count === 1 ? 'Aktif pencere sola yaslandı.' : 'Hizalanacak pencere bulunamadı.',
  };
}

async function activateWorkspace(workspace, runSystemTool) {
  if (!workspace) return { ok: false, message: 'Çalışma modu bulunamadı.' };
  const results = [];

  for (const appName of workspace.apps || []) {
    try {
      const msg = await runSystemTool('open_app', { appName });
      results.push(msg);
    } catch { /* ignore */ }
  }

  for (const rawUrl of workspace.urls || []) {
    try {
      const parsed = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        await shell.openExternal(parsed.href);
        results.push(`${parsed.hostname} açıldı.`);
      }
    } catch { /* ignore */ }
  }

  if (workspace.mediaAction) {
    try {
      const msg = await runSystemTool('control_media', { action: workspace.mediaAction });
      results.push(msg);
    } catch { /* ignore */ }
  }

  if (workspace.tile) {
    await new Promise((r) => setTimeout(r, 900));
    const t = await tileTopTwoWindows();
    results.push(t.message);
  }

  return {
    ok: true,
    message: `${workspace.name} başlatıldı. ${results.slice(0, 3).join(' ')}`.trim(),
  };
}

function getSystemHealthExtended() {
  const total = os.totalmem();
  const used = total - os.freemem();
  const nets = os.networkInterfaces();
  const activeNets = [];
  for (const [name, list] of Object.entries(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) {
        activeNets.push(`${name}: ${net.address}`);
      }
    }
  }
  return {
    hostname: os.hostname(),
    uptimeHours: Math.floor(os.uptime() / 3600),
    cores: os.cpus().length,
    memUsedGb: (used / 1024 ** 3).toFixed(1),
    memTotalGb: (total / 1024 ** 3).toFixed(1),
    memPercent: Math.round((used / total) * 100),
    networks: activeNets,
  };
}

function readClipboardText() {
  try {
    return clipboard.readText() || '';
  } catch {
    return '';
  }
}

function writeClipboardText(text) {
  try {
    clipboard.writeText(String(text || ''));
    return true;
  } catch {
    return false;
  }
}

async function runApprovedShellCommand(command) {
  const clean = String(command || '').trim().slice(0, 1000);
  if (!clean) return { ok: false, output: 'Komut boş.' };
  const res = await runPowerShell(clean, 15000);
  const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').slice(0, 4000);
  return {
    ok: res.ok,
    output: combined || (res.ok ? 'Komut başarıyla tamamlandı (çıktı yok).' : 'Komut hata ile sonlandı.'),
  };
}

module.exports = {
  listOpenWindows,
  focusWindowByQuery,
  tileTopTwoWindows,
  activateWorkspace,
  getSystemHealthExtended,
  readClipboardText,
  writeClipboardText,
  runApprovedShellCommand,
};
