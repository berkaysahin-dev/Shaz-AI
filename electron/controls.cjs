const { spawn } = require('node:child_process');
const { win32: path } = require('node:path');

const ROLES = new Set(['button', 'link', 'tab', 'radio', 'checkbox', 'menuitem', 'switch']);

function cleanName(name) {
  if (typeof name !== 'string' || name.length > 96) return '';
  if (/[\p{Cc}\p{Cf}]/u.test(name)) return '';
  if (/\b(?:sk-|gh[pousr]_|xox[baprs]-|bearer\b|otp\b)/iu.test(name)) return '';
  if (/(?:@|:\/\/|www\.|\b(?:password|passcode|secret|token|api[ _-]?key|verification code)\b|[\w-]{26}|(?:\d[ -]?){6})/iu.test(name)) return '';
  return name.trim().replace(/\s+/gu, ' ');
}

const uiaScript = String.raw`
$ErrorActionPreference = 'Stop'
$writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
$writer.AutoFlush = $true
$wpf = [IO.Path]::Combine([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory(), 'WPF')
$references = foreach ($lib in 'WindowsBase', 'UIAutomationTypes', 'UIAutomationClient') {
  $file = [IO.Path]::Combine($wpf, $lib + '.dll')
  [void][Reflection.Assembly]::LoadFrom($file)
  $file
}
Import-Module -Name ([IO.Path]::Combine($PSHOME, 'Modules', 'Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Utility.psd1'))
Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Windows;
using System.Windows.Automation;

public sealed class ControlInfo {
  public string id, role, name;
  public double x, y, width, height;
}

public sealed class ActiveWindow {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, int flags);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Pixel point);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int val, int size);
  struct Pixel { public int x, y; }

  public string window;
  public List<ControlInfo> controls = new List<ControlInfo>();
  readonly IntPtr handle;
  readonly int owner, self;
  readonly AutomationElement root;
  readonly CacheRequest cache = new CacheRequest();
  readonly TreeWalker walker = TreeWalker.ControlViewWalker;
  readonly Stopwatch timer = Stopwatch.StartNew();
  int remaining = 512;

  static string Identity(AutomationElement element, string prefix) {
    int[] id = element.GetRuntimeId();
    if (id == null || id.Length == 0) throw new InvalidOperationException();
    using (var sha = SHA256.Create()) {
      var bytes = Encoding.UTF8.GetBytes(prefix + ":" + String.Join(".", id));
      return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }
  }

  static bool IsUsableWindow(IntPtr hwnd, int selfPid, out int pid) {
    pid = 0;
    if (hwnd == IntPtr.Zero) return false;
    GetWindowThreadProcessId(hwnd, out pid);
    if (pid <= 0 || pid == selfPid) return false;
    if (!IsWindowVisible(hwnd) || !IsWindowEnabled(hwnd) || IsIconic(hwnd)) return false;
    if (GetWindowTextLength(hwnd) == 0) return false;
    int cloaked = 0;
    if (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return false;
    return true;
  }

  static IntPtr PickTargetWindow(int selfPid, out int ownerPid) {
    IntPtr fg = GetForegroundWindow();
    if (IsUsableWindow(fg, selfPid, out ownerPid)) return fg;
    IntPtr cur = GetTopWindow(IntPtr.Zero);
    for (int i = 0; i < 200 && cur != IntPtr.Zero; i++) {
      if (IsUsableWindow(cur, selfPid, out ownerPid)) return cur;
      cur = GetWindow(cur, 2 /* GW_HWNDNEXT */);
    }
    ownerPid = 0;
    return IntPtr.Zero;
  }

  public ActiveWindow(int self) {
    this.self = self;
    if (self <= 0) throw new InvalidOperationException();
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    handle = PickTargetWindow(self, out owner);
    if (handle == IntPtr.Zero || owner <= 0 || !Active()) throw new InvalidOperationException();
    root = AutomationElement.FromHandle(handle);
    if (root.Current.ProcessId == self || root.Current.IsPassword || root.Current.IsOffscreen)
      throw new InvalidOperationException();
    using (var app = Process.GetProcessById(owner))
      window = Identity(root, owner + ":" + app.StartTime.Ticks + ":" + handle);
    cache.Add(AutomationElement.ControlTypeProperty);
    cache.Add(AutomationElement.ProcessIdProperty);
    cache.Add(AutomationElement.IsPasswordProperty);
    cache.Add(AutomationElement.IsOffscreenProperty);
    cache.Add(AutomationElement.IsEnabledProperty);
    cache.Add(AutomationElement.BoundingRectangleProperty);
  }

  public bool Active() {
    int pid;
    return handle != IntPtr.Zero &&
      GetWindowThreadProcessId(handle, out pid) != 0 && pid == owner &&
      IsWindowVisible(handle) && IsWindowEnabled(handle) && !IsIconic(handle);
  }

  bool Allowed(AutomationElement element) {
    var info = element.Cached;
    var type = info.ControlType;
    return info.ProcessId > 0 && info.ProcessId != self && info.IsEnabled && !info.IsPassword && !info.IsOffscreen &&
      type != ControlType.Edit && type != ControlType.ComboBox && type != ControlType.Spinner &&
      type != ControlType.Window;
  }

  static string Role(ControlType type) {
    if (type == ControlType.Button) return "button";
    if (type == ControlType.Hyperlink) return "link";
    if (type == ControlType.CheckBox) return "checkbox";
    if (type == ControlType.TabItem) return "tab";
    if (type == ControlType.RadioButton) return "radio";
    if (type == ControlType.MenuItem) return "menuitem";
    return null;
  }

  AutomationElement Hit(int x, int y) {
    var hwnd = WindowFromPoint(new Pixel { x = x, y = y });
    if (hwnd == IntPtr.Zero || GetAncestor(hwnd, 2) != handle) return null;
    var element = AutomationElement.FromPoint(new Point(x, y));
    for (int i = 0; i < 4 && element != null; i++) {
      var type = element.Current.ControlType;
      if (type != ControlType.Text && type != ControlType.Image) return element;
      element = walker.GetParent(element);
    }
    return null;
  }

  ControlInfo Read(AutomationElement element) {
    var info = element.Cached;
    string role = Role(info.ControlType);
    var box = info.BoundingRectangle;
    if (role == null || box.IsEmpty || box.Width < 1 || box.Height < 1) return null;
    int x = checked((int)Math.Floor(box.X + box.Width / 2));
    int y = checked((int)Math.Floor(box.Y + box.Height / 2));
    var hit = Hit(x, y);
    if (hit == null || !Automation.Compare(element, hit)) return null;
    if (role == "button" && (bool)element.GetCurrentPropertyValue(AutomationElement.IsTogglePatternAvailableProperty))
      role = "switch";
    string name = element.Current.Name;
    if (String.IsNullOrWhiteSpace(name) || name.Length > 96) return null;
    return new ControlInfo {
      id = Identity(element, info.ProcessId.ToString()), role = role, name = name,
      x = box.X, y = box.Y, width = box.Width, height = box.Height
    };
  }

  bool Done() {
    return remaining <= 0 || timer.ElapsedMilliseconds >= 1200 || controls.Count >= 96;
  }

  public void Walk() { Visit(root, 0); }

  void Visit(AutomationElement parent, int depth) {
    if (depth >= 32 || Done()) return;
    var node = walker.GetFirstChild(parent, cache);
    while (node != null && !Done()) {
      remaining--;
      if (Allowed(node)) {
        var row = Read(node);
        if (row != null) controls.Add(row);
        Visit(node, depth + 1);
      }
      if (Done()) return;
      node = walker.GetNextSibling(node, cache);
    }
  }
}
'@
$line = [Console]::ReadLine()
if ($null -eq $line) { exit 0 }
$request = ConvertFrom-Json -InputObject $line
$view = [ActiveWindow]::new($request.self)
$view.Walk()
if (!$view.Active()) { exit 1 }
$writer.WriteLine((ConvertTo-Json -InputObject $view -Depth 4 -Compress))
`;

function snapshotWindows() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const { SystemRoot = 'C:\\Windows', TEMP, TMP } = process.env;
  const dir = path.join(SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0');

  return new Promise((resolve) => {
    let child, buffer = '', result = null, done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (child?.exitCode === null) child.kill();
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 4500);
    try {
      child = spawn(
        path.join(dir, 'powershell.exe'),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Mta', '-Command', uiaScript],
        {
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'ignore'],
          cwd: dir,
          env: {
            SystemRoot,
            WINDIR: SystemRoot,
            TEMP,
            TMP,
            USERPROFILE: process.env.USERPROFILE,
            APPDATA: process.env.APPDATA,
            LOCALAPPDATA: process.env.LOCALAPPDATA,
            ProgramData: process.env.ProgramData,
            ProgramFiles: process.env.ProgramFiles,
            ComSpec: path.join(SystemRoot, 'System32', 'cmd.exe'),
            PATH: [path.join(SystemRoot, 'System32'), SystemRoot, dir].join(';'),
            PSModulePath: path.join(dir, 'Modules'),
          },
        },
      );
      child.once('error', () => finish(null));
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        buffer += chunk;
        if (buffer.length > 96 * 1024) return finish(null);
        if (!buffer.includes('\n')) return;
        try {
          result = JSON.parse(buffer.trim());
          buffer = '';
        } catch {
          finish(null);
        }
      });
      child.once('close', () => finish(result));
      child.stdin.end(JSON.stringify({ self: process.pid }) + '\n');
    } catch {
      finish(null);
    }
  });
}

function controlMap(snapshot, screen, display) {
  const items = [];
  if (!snapshot || !Array.isArray(snapshot.controls)) return items;
  // UIA returns physical pixels; convert display bounds to physical pixels
  const topLeft = screen.dipToScreenPoint({ x: display.bounds.x, y: display.bounds.y });
  const bottomRight = screen.dipToScreenPoint({
    x: display.bounds.x + display.bounds.width,
    y: display.bounds.y + display.bounds.height,
  });
  const bounds = {
    x: topLeft.x,
    y: topLeft.y,
    width: Math.max(1, bottomRight.x - topLeft.x),
    height: Math.max(1, bottomRight.y - topLeft.y),
  };

  for (const c of snapshot.controls.slice(0, 96)) {
    if (!ROLES.has(c?.role)) continue;
    const name = cleanName(c.name);
    const { x, y, width, height } = c;
    if (!name || ![x, y, width, height].every(Number.isFinite) || width < 3 || height < 3) continue;
    if (x < bounds.x - 4 || y < bounds.y - 4 || x + width > bounds.x + bounds.width + 4 || y + height > bounds.y + bounds.height + 4) {
      continue;
    }
    const left = ((x - bounds.x) * 1000) / bounds.width;
    const top = ((y - bounds.y) * 1000) / bounds.height;
    const w = (width * 1000) / bounds.width;
    const h = (height * 1000) / bounds.height;
    items.push({
      name,
      role: c.role,
      left,
      top,
      w,
      h,
      x: Math.round(left + w / 2),
      y: Math.round(top + h / 2),
    });
  }
  return items;
}

function hints(items) {
  if (!items.length) return '';
  return items
    .slice(0, 48)
    .map((c, i) => `${i + 1}. [${c.role}] "${c.name}" @ (${c.x}, ${c.y})`)
    .join('\n');
}

function findControlByName(items, query) {
  const q = String(query || '').toLowerCase().trim();
  if (!q) return null;
  const exact = items.filter((c) => c.name.toLowerCase() === q || `${c.name.toLowerCase()} ${c.role}` === q);
  if (exact.length === 1) return exact[0];
  const partial = items.filter((c) => c.name.toLowerCase().includes(q));
  if (partial.length === 1) return partial[0];
  return exact[0] || null;
}

const LIMIT = 48;
const HALF = 14;
function layoutNumbers(items, { width, height }) {
  const points = [];
  const targets = [];
  const ordered = items.slice().sort((a, b) => a.top - b.top || a.left - b.left);
  const rects = ordered.map((item) => ({
    left: (item.left * width) / 1000,
    top: (item.top * height) / 1000,
    right: ((item.left + item.w) * width) / 1000,
    bottom: ((item.top + item.h) * height) / 1000,
  }));
  const crowded = (x, y) => points.some((p) => Math.abs(p.x - x) < 33 && Math.abs(p.y - y) < 32);
  const free = ([x, y]) =>
    x >= HALF + 2 &&
    y >= HALF + 2 &&
    x <= width - HALF - 2 &&
    y <= height - HALF - 2 &&
    !crowded(x, y) &&
    !rects.some((r) => x + HALF > r.left && x - HALF < r.right && y + HALF > r.top && y - HALF < r.bottom);

  for (const [i, item] of ordered.entries()) {
    const r = rects[i];
    const middle = (r.top + r.bottom) / 2;
    const center = (r.left + r.right) / 2;
    const beside = [
      [r.left - HALF - 5, middle],
      [r.right + HALF + 5, middle],
      [center, r.bottom + HALF + 3],
      [center, r.top - HALF - 3],
    ].find(free);
    const [x, y] = (
      beside || [
        Math.max(HALF + 2, Math.min(width - HALF - 2, r.left)),
        Math.max(HALF + 2, Math.min(height - HALF - 2, r.top)),
      ]
    ).map(Math.round);
    if (!beside && crowded(x, y)) continue;
    points.push({ x, y });
    targets.push(item);
    if (targets.length === LIMIT) break;
  }
  return { points, targets };
}

// Guard: detect potentially destructive, financial, or irreversible UI actions
const RISKY_RE = /\b(delete|remove|erase|trash|uninstall|format|buy|purchase|pay|checkout|order|send|submit|publish|post|transfer|confirm|sil|kaldır|temizle|satın al|öde|ödeme|sipariş|gönder|yayınla|havale|eft|onayla)\b/i;
function isRiskyAction(description) {
  return RISKY_RE.test(String(description || ''));
}

module.exports = {
  snapshotWindows,
  controlMap,
  hints,
  findControlByName,
  layoutNumbers,
  isRiskyAction,
};
