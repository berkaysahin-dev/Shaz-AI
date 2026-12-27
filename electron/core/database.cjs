// Persistent local SQLite database using Node's built-in node:sqlite (zero native rebuilds).
// Stores long-term memories, searchable chat history, reboot-proof reminders, clipboard history,
// and customizable Workspace presets.

const fs = require('fs');
const path = require('path');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const DEFAULT_WORKSPACES = [
  {
    id: 'coding',
    name: 'Kodlama Modu',
    icon: 'code',
    description: 'VS Code, Terminal ve tarayıcıyı açıp odak ortamı hazırlar.',
    apps: ['vscode', 'terminal'],
    urls: ['https://github.com'],
    mediaAction: '',
    tile: true,
  },
  {
    id: 'focus',
    name: 'Odak Modu',
    icon: 'focus',
    description: 'Not Defteri açar, medyayı duraklatır ve dikkat dağıtıcıları azaltır.',
    apps: ['notepad'],
    urls: [],
    mediaAction: 'playpause',
    tile: false,
  },
  {
    id: 'meeting',
    name: 'Toplantı Modu',
    icon: 'meeting',
    description: 'Takvim ve Posta uygulamalarını açar, toplantıya hazırlar.',
    apps: ['calendar', 'mail'],
    urls: [],
    mediaAction: 'mute',
    tile: false,
  },
  {
    id: 'creative',
    name: 'Tasarım & Araştırma',
    icon: 'spark',
    description: 'Tarayıcı ve dosya gezginini yan yana açar.',
    apps: ['chrome', 'explorer'],
    urls: ['https://aistudio.google.com'],
    mediaAction: '',
    tile: true,
  },
];

function createDatabase({ dataDir, legacyMemoryPath }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'shaz_v3.sqlite');
  let db = null;

  if (DatabaseSync) {
    db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'general',
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'main',
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at DESC);

      CREATE TABLE IF NOT EXISTS reminders (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        trigger_at INTEGER NOT NULL,
        repeat_rule TEXT NOT NULL DEFAULT 'once',
        fired INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS clipboard_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        text TEXT NOT NULL,
        app_name TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT 'spark',
        description TEXT NOT NULL DEFAULT '',
        apps_json TEXT NOT NULL DEFAULT '[]',
        urls_json TEXT NOT NULL DEFAULT '[]',
        media_action TEXT NOT NULL DEFAULT '',
        tile INTEGER NOT NULL DEFAULT 0
      );
    `);

    // Seed default workspaces if empty
    const wsCount = db.prepare('SELECT COUNT(*) AS c FROM workspaces').get().c;
    if (wsCount === 0) {
      const ins = db.prepare(
        'INSERT OR IGNORE INTO workspaces (id, name, icon, description, apps_json, urls_json, media_action, tile) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const w of DEFAULT_WORKSPACES) {
        ins.run(w.id, w.name, w.icon, w.description, JSON.stringify(w.apps), JSON.stringify(w.urls), w.mediaAction || '', w.tile ? 1 : 0);
      }
    }

    // One-time migration from legacy shaz_memory.json
    if (legacyMemoryPath && fs.existsSync(legacyMemoryPath)) {
      try {
        const old = JSON.parse(fs.readFileSync(legacyMemoryPath, 'utf-8'));
        const upsert = db.prepare(
          'INSERT OR IGNORE INTO memories (key, value, category, updated_at) VALUES (?, ?, ?, ?)',
        );
        for (const [k, v] of Object.entries(old || {})) {
          const val = typeof v === 'object' && v !== null ? String(v.value ?? JSON.stringify(v)) : String(v);
          const ts = v?.timestamp ? Date.parse(v.timestamp) || Date.now() : Date.now();
          upsert.run(k, val, 'general', ts);
        }
      } catch { /* ignore corrupt legacy file */ }
    }
  }

  // Fallback in-memory/JSON store if node:sqlite is unavailable
  const fallbackFile = path.join(dataDir, 'shaz_v3_store.json');
  let mem = null;
  if (!db) {
    try {
      mem = JSON.parse(fs.readFileSync(fallbackFile, 'utf-8'));
    } catch {
      mem = { memories: {}, messages: [], reminders: [], clipboard: [], workspaces: [...DEFAULT_WORKSPACES] };
    }
  }
  const flushFallback = () => {
    if (!db && mem) {
      try { fs.writeFileSync(fallbackFile, JSON.stringify(mem, null, 2), 'utf-8'); } catch { /* ignore */ }
    }
  };

  /* ---------------- Memories ---------------- */
  function saveMemory(key, value, category = 'general') {
    const cleanKey = String(key || '').trim().slice(0, 120);
    const cleanVal = String(value || '').trim().slice(0, 2000);
    if (!cleanKey) return false;
    const now = Date.now();
    if (db) {
      db.prepare(
        'INSERT INTO memories (key, value, category, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, category=excluded.category, updated_at=excluded.updated_at',
      ).run(cleanKey, cleanVal, category, now);
    } else {
      mem.memories[cleanKey] = { key: cleanKey, value: cleanVal, category, updated_at: now };
      flushFallback();
    }
    return true;
  }

  function listMemories(query = '') {
    const q = String(query || '').trim().toLowerCase();
    if (db) {
      const rows = q
        ? db.prepare('SELECT key, value, category, updated_at FROM memories WHERE lower(key) LIKE ? OR lower(value) LIKE ? ORDER BY updated_at DESC LIMIT 100').all(`%${q}%`, `%${q}%`)
        : db.prepare('SELECT key, value, category, updated_at FROM memories ORDER BY updated_at DESC LIMIT 100').all();
      return rows;
    }
    const all = Object.values(mem.memories);
    return (q ? all.filter((m) => m.key.toLowerCase().includes(q) || m.value.toLowerCase().includes(q)) : all)
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, 100);
  }

  function deleteMemory(key) {
    if (db) {
      db.prepare('DELETE FROM memories WHERE key = ?').run(String(key || ''));
    } else {
      delete mem.memories[String(key || '')];
      flushFallback();
    }
    return true;
  }

  function getMemorySummary() {
    const rows = listMemories('');
    if (!rows.length) return '';
    return rows.slice(0, 25).map((r) => `${r.key}: ${r.value}`).join('; ');
  }

  /* ---------------- Persistent Chat History ---------------- */
  function appendMessage({ sessionId = 'default', source = 'main', role, content }) {
    const clean = String(content || '').trim();
    if (!clean) return null;
    const now = Date.now();
    if (db) {
      const res = db.prepare(
        'INSERT INTO messages (session_id, source, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run(sessionId, source, role, clean.slice(0, 8000), now);
      return Number(res.lastInsertRowid);
    }
    const id = Date.now();
    mem.messages.push({ id, session_id: sessionId, source, role, content: clean.slice(0, 8000), created_at: now });
    mem.messages = mem.messages.slice(-500);
    flushFallback();
    return id;
  }

  function getRecentMessages({ limit = 40, query = '', source = '' } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const lim = Math.max(1, Math.min(200, Number(limit) || 40));
    if (db) {
      if (q) {
        return db.prepare(
          'SELECT id, session_id, source, role, content, created_at FROM messages WHERE lower(content) LIKE ? ORDER BY created_at DESC, id DESC LIMIT ?',
        ).all(`%${q}%`, lim).reverse();
      }
      if (source) {
        return db.prepare(
          'SELECT id, session_id, source, role, content, created_at FROM messages WHERE source = ? ORDER BY created_at DESC, id DESC LIMIT ?',
        ).all(source, lim).reverse();
      }
      return db.prepare(
        'SELECT id, session_id, source, role, content, created_at FROM messages ORDER BY created_at DESC, id DESC LIMIT ?',
      ).all(lim).reverse();
    }
    let rows = mem.messages;
    if (source) rows = rows.filter((m) => m.source === source);
    if (q) rows = rows.filter((m) => m.content.toLowerCase().includes(q));
    return rows.slice(-lim);
  }

  function clearMessages() {
    if (db) db.exec('DELETE FROM messages');
    else { mem.messages = []; flushFallback(); }
    return true;
  }

  /* ---------------- Persistent Reminders ---------------- */
  function addReminder({ title, triggerAt, repeatRule = 'once' }) {
    const id = `rem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const now = Date.now();
    const ts = Number(triggerAt) || (now + 60000);
    const rule = ['once', 'daily', 'hourly'].includes(repeatRule) ? repeatRule : 'once';
    const cleanTitle = String(title || 'Hatırlatma').trim().slice(0, 300);
    if (db) {
      db.prepare(
        'INSERT INTO reminders (id, title, trigger_at, repeat_rule, fired, created_at) VALUES (?, ?, ?, ?, 0, ?)',
      ).run(id, cleanTitle, ts, rule, now);
    } else {
      mem.reminders.push({ id, title: cleanTitle, trigger_at: ts, repeat_rule: rule, fired: 0, created_at: now });
      flushFallback();
    }
    return { id, title: cleanTitle, trigger_at: ts, repeat_rule: rule, fired: 0, created_at: now };
  }

  function listReminders({ includeFired = false } = {}) {
    if (db) {
      return includeFired
        ? db.prepare('SELECT * FROM reminders ORDER BY trigger_at ASC LIMIT 100').all()
        : db.prepare('SELECT * FROM reminders WHERE fired = 0 ORDER BY trigger_at ASC LIMIT 100').all();
    }
    return mem.reminders
      .filter((r) => includeFired || !r.fired)
      .sort((a, b) => a.trigger_at - b.trigger_at)
      .slice(0, 100);
  }

  function deleteReminder(id) {
    if (db) db.prepare('DELETE FROM reminders WHERE id = ?').run(String(id || ''));
    else {
      mem.reminders = mem.reminders.filter((r) => r.id !== id);
      flushFallback();
    }
    return true;
  }

  function popDueReminders(now = Date.now()) {
    const due = db
      ? db.prepare('SELECT * FROM reminders WHERE fired = 0 AND trigger_at <= ? ORDER BY trigger_at ASC').all(now)
      : mem.reminders.filter((r) => !r.fired && r.trigger_at <= now);

    for (const r of due) {
      if (r.repeat_rule === 'daily') {
        const next = r.trigger_at + 24 * 3600 * 1000;
        if (db) db.prepare('UPDATE reminders SET trigger_at = ? WHERE id = ?').run(next, r.id);
        else r.trigger_at = next;
      } else if (r.repeat_rule === 'hourly') {
        const next = r.trigger_at + 3600 * 1000;
        if (db) db.prepare('UPDATE reminders SET trigger_at = ? WHERE id = ?').run(next, r.id);
        else r.trigger_at = next;
      } else {
        if (db) db.prepare('UPDATE reminders SET fired = 1 WHERE id = ?').run(r.id);
        else r.fired = 1;
      }
    }
    if (!db && due.length) flushFallback();
    return due;
  }

  /* ---------------- Clipboard History ---------------- */
  function pushClipboard(text, appName = '') {
    const clean = String(text || '').trim();
    if (!clean || clean.length > 16000) return null;
    const now = Date.now();
    if (db) {
      const latest = db.prepare('SELECT id, text FROM clipboard_history ORDER BY id DESC LIMIT 1').get();
      if (latest && latest.text === clean) return latest.id;
      db.prepare('DELETE FROM clipboard_history WHERE text = ?').run(clean);
      const res = db.prepare('INSERT INTO clipboard_history (text, app_name, created_at) VALUES (?, ?, ?)').run(clean, appName, now);
      db.exec('DELETE FROM clipboard_history WHERE id NOT IN (SELECT id FROM clipboard_history ORDER BY id DESC LIMIT 60)');
      return Number(res.lastInsertRowid);
    }
    if (mem.clipboard[0]?.text === clean) return mem.clipboard[0].id;
    mem.clipboard = [{ id: now, text: clean, app_name: appName, created_at: now }, ...mem.clipboard.filter((c) => c.text !== clean)].slice(0, 60);
    flushFallback();
    return now;
  }

  function listClipboard(limit = 20) {
    const lim = Math.max(1, Math.min(60, Number(limit) || 20));
    if (db) {
      return db.prepare('SELECT id, text, app_name, created_at FROM clipboard_history ORDER BY id DESC LIMIT ?').all(lim);
    }
    return mem.clipboard.slice(0, lim);
  }

  function clearClipboard() {
    if (db) db.exec('DELETE FROM clipboard_history');
    else { mem.clipboard = []; flushFallback(); }
    return true;
  }

  /* ---------------- Workspaces ---------------- */
  function listWorkspaces() {
    if (db) {
      return db.prepare('SELECT * FROM workspaces ORDER BY rowid ASC').all().map((r) => ({
        id: r.id,
        name: r.name,
        icon: r.icon,
        description: r.description,
        apps: JSON.parse(r.apps_json || '[]'),
        urls: JSON.parse(r.urls_json || '[]'),
        mediaAction: r.media_action || '',
        tile: !!r.tile,
      }));
    }
    return mem.workspaces;
  }

  function saveWorkspace(ws) {
    const id = String(ws.id || `ws_${Date.now()}`).trim();
    const name = String(ws.name || 'Yeni Mod').trim().slice(0, 80);
    const icon = String(ws.icon || 'spark').slice(0, 24);
    const description = String(ws.description || '').slice(0, 240);
    const apps = Array.isArray(ws.apps) ? ws.apps.map(String).filter(Boolean) : [];
    const urls = Array.isArray(ws.urls) ? ws.urls.map(String).filter(Boolean) : [];
    const mediaAction = String(ws.mediaAction || '').slice(0, 32);
    const tile = !!ws.tile;
    if (db) {
      db.prepare(`
        INSERT INTO workspaces (id, name, icon, description, apps_json, urls_json, media_action, tile)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name=excluded.name, icon=excluded.icon, description=excluded.description,
          apps_json=excluded.apps_json, urls_json=excluded.urls_json,
          media_action=excluded.media_action, tile=excluded.tile
      `).run(id, name, icon, description, JSON.stringify(apps), JSON.stringify(urls), mediaAction, tile ? 1 : 0);
    } else {
      const idx = mem.workspaces.findIndex((w) => w.id === id);
      const item = { id, name, icon, description, apps, urls, mediaAction, tile };
      if (idx >= 0) mem.workspaces[idx] = item;
      else mem.workspaces.push(item);
      flushFallback();
    }
    return { id, name, icon, description, apps, urls, mediaAction, tile };
  }

  function deleteWorkspace(id) {
    if (db) db.prepare('DELETE FROM workspaces WHERE id = ?').run(String(id || ''));
    else {
      mem.workspaces = mem.workspaces.filter((w) => w.id !== id);
      flushFallback();
    }
    return true;
  }

  function close() {
    if (db) {
      try { db.close(); } catch { /* ignore */ }
      db = null;
    }
  }

  return {
    isSqlite: !!db,
    dbPath,
    saveMemory,
    listMemories,
    deleteMemory,
    getMemorySummary,
    appendMessage,
    getRecentMessages,
    clearMessages,
    addReminder,
    listReminders,
    deleteReminder,
    popDueReminders,
    pushClipboard,
    listClipboard,
    clearClipboard,
    listWorkspaces,
    saveWorkspace,
    deleteWorkspace,
    close,
  };
}

module.exports = {
  createDatabase,
  DEFAULT_WORKSPACES,
};
