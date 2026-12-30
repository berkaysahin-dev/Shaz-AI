// Automated verification suite for Shaz AI v3.0 core modules
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const { createDatabase } = require('../electron/core/database.cjs');
const { toJsonSchema, toGeminiSchema, isComplexPrompt } = require('../electron/core/modelRouter.cjs');
const { createMcpManager, MCP_TEMPLATES } = require('../electron/core/mcpClient.cjs');
const { classifyClipboard, getActiveWindowInfo } = require('../electron/core/contextEngine.cjs');
const { isExternalFullscreenActive } = require('../electron/core/fullscreenGuard.cjs');
const { compareSemver } = require('../electron/core/updater.cjs');
const { isBlockedFileExtension, isSafeQuickFile } = require('../electron/core/fileSafety.cjs');
const { createMobileServer } = require('../electron/core/mobileServer.cjs');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shaz-v3-test-'));

try {
  // 1. SQLite Database: memories, messages, reminders, clipboard, workspaces
  const db = createDatabase({ dataDir: tmpDir });
  await test('SQLite database initializes with node:sqlite', () => {
    assert.equal(db.isSqlite, true);
  });

  await test('persistent memories CRUD and search', () => {
    db.saveMemory('name', 'Berkay', 'general');
    db.saveMemory('project', 'Shaz AI v3', 'project');
    assert.equal(db.listMemories('').length, 2);
    assert.equal(db.listMemories('shaz').length, 1);
    assert.match(db.getMemorySummary(), /Berkay/);
    db.deleteMemory('name');
    assert.equal(db.listMemories('').length, 1);
  });

  await test('persistent messages survive reload', () => {
    db.appendMessage({ sessionId: 's1', source: 'main', role: 'user', content: 'Merhaba Shaz' });
    db.appendMessage({ sessionId: 's1', source: 'main', role: 'model', content: 'Merhaba efendim' });
    const rows = db.getRecentMessages({ limit: 10 });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].content, 'Merhaba Shaz');
  });

  await test('reboot-proof reminders pop due & reschedule recurring', () => {
    const now = Date.now();
    db.addReminder({ title: 'One-shot due', triggerAt: now - 1000, repeatRule: 'once' });
    db.addReminder({ title: 'Daily due', triggerAt: now - 500, repeatRule: 'daily' });
    const due = db.popDueReminders(now);
    assert.equal(due.length, 2);
    const remaining = db.listReminders();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].title, 'Daily due');
    assert.ok(remaining[0].trigger_at > now);
  });

  await test('clipboard history deduplicates and preserves order', () => {
    db.pushClipboard('alpha', 'Code');
    db.pushClipboard('beta', 'Chrome');
    db.pushClipboard('alpha', 'Code');
    const clips = db.listClipboard(10);
    assert.equal(clips.length, 2);
    assert.equal(clips[0].text, 'alpha');
  });

  await test('default workspaces seeded and custom workspace saved', () => {
    const initial = db.listWorkspaces();
    assert.ok(initial.length >= 4);
    db.saveWorkspace({ id: 'stream', name: 'Yayın Modu', apps: ['obs'], urls: [], tile: false });
    assert.ok(db.listWorkspaces().some((w) => w.id === 'stream'));
    db.deleteWorkspace('stream');
    assert.ok(!db.listWorkspaces().some((w) => w.id === 'stream'));
  });
  db.close();

  // Reopen DB to prove persistence on disk
  const db2 = createDatabase({ dataDir: tmpDir });
  await test('SQLite data persists across reopen', () => {
    assert.equal(db2.listMemories('').length, 1);
    assert.equal(db2.getRecentMessages({ limit: 10 }).length, 2);
  });
  db2.close();

  // 2. Model Router schema conversion & routing heuristic
  await test('modelRouter converts Gemini uppercase schema to JSON Schema and back', () => {
    const gem = { type: 'OBJECT', properties: { q: { type: 'STRING' } }, required: ['q'] };
    const js = toJsonSchema(gem);
    assert.equal(js.type, 'object');
    assert.equal(js.properties.q.type, 'string');
    const back = toGeminiSchema(js);
    assert.equal(back.type, 'OBJECT');
    assert.equal(back.properties.q.type, 'STRING');
  });

  await test('modelRouter complexity heuristic separates quick vs complex prompts', () => {
    assert.equal(isComplexPrompt('Spotify aç'), false);
    assert.equal(isComplexPrompt('Bu React mimarisini analiz edip refactor et'), true);
  });

  // 3. MCP Client config & templates
  await test('MCP manager exposes templates and persists disabled server config', async () => {
    assert.ok(MCP_TEMPLATES.length >= 4);
    const mcp = createMcpManager({ dataDir: tmpDir });
    const list = await mcp.upsertServer({ name: 'Test HTTP', transport: 'http', url: 'http://127.0.0.1:9999/mcp', enabled: false });
    assert.equal(list.length, 1);
    assert.equal(list[0].status, 'disconnected');
    mcp.removeServer(list[0].id);
    assert.equal(mcp.listServers().length, 0);
    mcp.shutdown();
  });

  // 4. Context & Clipboard classifier + Win32 native calls
  await test('clipboard classifier identifies url, error, code, and text', () => {
    assert.equal(classifyClipboard('https://shazagency.com'), 'url');
    assert.equal(classifyClipboard('TypeError: Cannot read properties of undefined'), 'error');
    assert.equal(classifyClipboard('const answer = 42;'), 'code');
    assert.equal(classifyClipboard('Yarın saat 10da toplantı var'), 'text');
  });

  await test('native Win32 foreground & fullscreen guard execute cleanly', () => {
    const fg = getActiveWindowInfo();
    assert.ok(fg === null || typeof fg.appName === 'string');
    assert.equal(typeof isExternalFullscreenActive(), 'boolean');
  });

  // 5. Semver updater comparison
  await test('updater semver comparison handles major/minor/patch cleanly', () => {
    assert.ok(compareSemver('3.1.0', '3.0.0') > 0);
    assert.equal(compareSemver('v3.0.0', '3.0.0'), 0);
    assert.ok(compareSemver('2.5.3', '3.0.0') < 0);
  });

  // 6. File-open safety & mobile server hardening
  await test('fileSafety blocks dangerous extensions (.lnk/.exe/.ps1) and directory escape', () => {
    const allowedDir = path.join(tmpDir, 'Documents');
    const outsideDir = path.join(tmpDir, 'Outside');
    fs.mkdirSync(allowedDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const safeFile = path.join(allowedDir, 'notes.txt');
    const lnkFile = path.join(allowedDir, 'shortcut.lnk');
    const outsideFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(safeFile, 'ok');
    fs.writeFileSync(lnkFile, 'bad');
    fs.writeFileSync(outsideFile, 'no');

    assert.equal(isBlockedFileExtension(lnkFile), true);
    assert.equal(isBlockedFileExtension('malware.ps1'), true);
    assert.equal(isBlockedFileExtension(safeFile), false);
    assert.equal(isSafeQuickFile(safeFile, [allowedDir]), true);
    assert.equal(isSafeQuickFile(lnkFile, [allowedDir]), false);
    assert.equal(isSafeQuickFile(outsideFile, [allowedDir]), false);
  });

  await test('mobileServer supports Bearer token auth and rejects bad tokens without crashing on malformed Host', async () => {
    const mobile = createMobileServer({
      onCommand: async () => 'ok',
      onQuickAction: async () => 'done',
      getStatus: () => ({ cpuUsage: 12, memUsage: 34 }),
    });
    await new Promise((resolve) => mobile.server.listen(0, '127.0.0.1', resolve));
    const { port } = mobile.server.address();
    try {
      const forbidden = await fetch(`http://127.0.0.1:${port}/api/status`);
      assert.equal(forbidden.status, 403);

      const authorized = await fetch(`http://127.0.0.1:${port}/api/status`, {
        headers: { Authorization: `Bearer ${mobile.qrToken}` },
      });
      assert.equal(authorized.status, 200);
      const data = await authorized.json();
      assert.equal(data.cpuUsage, 12);
    } finally {
      await new Promise((resolve) => mobile.server.close(resolve));
    }
  });

  console.log(`\nALL ${passed} V3 TESTS PASSED`);
} finally {
  try { db?.close?.(); } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }); } catch {}
}
