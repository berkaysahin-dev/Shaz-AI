// Real Model Context Protocol (MCP) Client for Shaz AI v3.0.
// Supports both stdio (local npx/node/python servers) and Streamable HTTP JSON-RPC 2.0 servers.
// Discovered tools are exposed dynamically to both Dynamic Island and the main 3D Shaz window.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const MCP_PROTOCOL_VERSION = '2024-11-05';

const MCP_TEMPLATES = [
  {
    id: 'filesystem',
    name: 'Dosya Sistemi (Filesystem)',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '%USERPROFILE%\\Desktop', '%USERPROFILE%\\Documents'],
    env: {},
    description: 'Seçili klasörlerde güvenli okuma, arama ve düzenleme araçları.',
  },
  {
    id: 'github',
    name: 'GitHub',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    env: { GITHUB_PERSONAL_ACCESS_TOKEN: '' },
    description: 'Repo, PR, Issue ve kod arama araçları.',
  },
  {
    id: 'fetch',
    name: 'Web Fetch',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-fetch'],
    env: {},
    description: 'Web sayfalarını temiz Markdown olarak okuma ve özetleme.',
  },
  {
    id: 'custom-http',
    name: 'Özel HTTP MCP Sunucusu',
    transport: 'http',
    url: 'http://127.0.0.1:8080/mcp',
    headers: {},
    description: 'Uzak veya yerel Streamable HTTP MCP sunucusu.',
  },
];

function expandEnvVars(str) {
  return String(str || '').replace(/%([A-Z0-9_]+)%/gi, (_, key) => process.env[key] || `%${key}%`);
}

function sanitizeId(raw) {
  return String(raw || 'srv')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 32) || 'srv';
}

class StdioMcpConnection {
  constructor(config) {
    this.config = config;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.tools = [];
    this.status = 'disconnected';
    this.error = '';
  }

  async connect() {
    this.disconnect();
    this.status = 'connecting';
    this.error = '';

    const cmd = expandEnvVars(this.config.command);
    const args = (this.config.args || []).map(expandEnvVars);
    const env = { ...process.env, ...(this.config.env || {}) };

    this.proc = spawn(cmd, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: process.platform === 'win32' && /\b(npx|npm|uvx)\b/i.test(cmd),
      env,
    });

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => this.handleStdout(chunk));
    this.proc.stderr.on('data', () => { /* suppress verbose server logs */ });
    this.proc.on('error', (err) => {
      this.status = 'error';
      this.error = err.message;
      this.rejectAll(err);
    });
    this.proc.on('close', (code) => {
      if (this.status !== 'disconnected') {
        this.status = 'error';
        this.error = `Sunucu kapandı (kod ${code ?? '?'})`;
      }
      this.rejectAll(new Error(this.error || 'MCP closed'));
    });

    await this.request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'shaz-ai', version: '3.0.0' },
    });
    this.notify('notifications/initialized', {});
    const listed = await this.request('tools/list', {});
    this.tools = Array.isArray(listed?.tools) ? listed.tools : [];
    this.status = 'connected';
    return this.tools;
  }

  handleStdout(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('{')) continue;
      try {
        const msg = JSON.parse(trimmed);
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve, reject, timer } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(timer);
          if (msg.error) reject(new Error(msg.error.message || 'MCP error'));
          else resolve(msg.result);
        }
      } catch { /* ignore non-JSON log lines */ }
    }
  }

  notify(method, params) {
    if (!this.proc?.stdin?.writable) return;
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  request(method, params, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!this.proc?.stdin?.writable) {
        return reject(new Error('MCP process not running'));
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP timeout (${method})`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async callTool(name, args) {
    return this.request('tools/call', { name, arguments: args || {} }, 30000);
  }

  rejectAll(err) {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(err);
    }
    this.pending.clear();
  }

  disconnect() {
    this.status = 'disconnected';
    this.rejectAll(new Error('Disconnected'));
    if (this.proc) {
      try { this.proc.kill(); } catch { /* ignore */ }
      this.proc = null;
    }
  }
}

class HttpMcpConnection {
  constructor(config) {
    this.config = config;
    this.nextId = 1;
    this.sessionId = null;
    this.tools = [];
    this.status = 'disconnected';
    this.error = '';
  }

  async postRpc(method, params, isNotification = false) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    const body = isNotification
      ? { jsonrpc: '2.0', method, params }
      : { jsonrpc: '2.0', id: this.nextId++, method, params };
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.config.headers || {}),
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;

    try {
      const res = await fetch(this.config.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;
      if (isNotification) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const ct = res.headers.get('content-type') || '';
      if (ct.includes('text/event-stream')) {
        const raw = await res.text();
        for (const line of raw.split(/\r?\n/)) {
          if (line.startsWith('data:')) {
            const parsed = JSON.parse(line.slice(5).trim());
            if (parsed.error) throw new Error(parsed.error.message || 'MCP error');
            if (parsed.result !== undefined) return parsed.result;
          }
        }
        return null;
      }
      const data = await res.json();
      if (data.error) throw new Error(data.error.message || 'MCP error');
      return data.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async connect() {
    this.status = 'connecting';
    this.error = '';
    try {
      await this.postRpc('initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'shaz-ai', version: '3.0.0' },
      });
      await this.postRpc('notifications/initialized', {}, true).catch(() => {});
      const listed = await this.postRpc('tools/list', {});
      this.tools = Array.isArray(listed?.tools) ? listed.tools : [];
      this.status = 'connected';
      return this.tools;
    } catch (e) {
      this.status = 'error';
      this.error = e.message;
      throw e;
    }
  }

  async callTool(name, args) {
    return this.postRpc('tools/call', { name, arguments: args || {} });
  }

  disconnect() {
    this.status = 'disconnected';
    this.sessionId = null;
  }
}

function createMcpManager({ dataDir }) {
  const configFile = path.join(dataDir, 'shaz_mcp.json');
  let configs = [];
  const connections = new Map();

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(configFile, 'utf-8'));
      configs = Array.isArray(parsed) ? parsed : [];
    } catch {
      configs = [];
    }
    return configs;
  }

  function save() {
    fs.mkdirSync(dataDir, { recursive: true });
    try {
      fs.writeFileSync(configFile, JSON.stringify(configs, null, 2), 'utf-8');
    } catch (e) {
      console.warn('[MCP] save failed:', e.message);
    }
  }

  async function connectServer(id) {
    const cfg = configs.find((c) => c.id === id);
    if (!cfg) return { ok: false, error: 'Sunucu bulunamadı.' };

    const existing = connections.get(id);
    if (existing) existing.disconnect();

    const conn = cfg.transport === 'http'
      ? new HttpMcpConnection(cfg)
      : new StdioMcpConnection(cfg);
    connections.set(id, conn);

    try {
      const tools = await conn.connect();
      return { ok: true, toolsCount: tools.length };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function disconnectServer(id) {
    const conn = connections.get(id);
    if (conn) {
      conn.disconnect();
      connections.delete(id);
    }
  }

  async function connectAllEnabled() {
    load();
    await Promise.allSettled(
      configs.filter((c) => c.enabled).map((c) => connectServer(c.id)),
    );
  }

  function listServers() {
    return configs.map((c) => {
      const conn = connections.get(c.id);
      return {
        ...c,
        status: conn?.status || 'disconnected',
        error: conn?.error || '',
        toolsCount: conn?.tools?.length || 0,
        toolNames: (conn?.tools || []).map((t) => t.name),
      };
    });
  }

  async function upsertServer(serverInput) {
    const id = sanitizeId(serverInput.id || serverInput.name || `mcp_${Date.now()}`);
    const entry = {
      id,
      name: String(serverInput.name || id).trim().slice(0, 80),
      transport: serverInput.transport === 'http' ? 'http' : 'stdio',
      enabled: serverInput.enabled !== false,
      command: String(serverInput.command || '').trim(),
      args: Array.isArray(serverInput.args)
        ? serverInput.args.map(String)
        : String(serverInput.args || '').split(/\s+/).filter(Boolean),
      env: serverInput.env && typeof serverInput.env === 'object' ? serverInput.env : {},
      url: String(serverInput.url || '').trim(),
      headers: serverInput.headers && typeof serverInput.headers === 'object' ? serverInput.headers : {},
    };
    const idx = configs.findIndex((c) => c.id === id);
    if (idx >= 0) configs[idx] = entry;
    else configs.push(entry);
    save();

    if (entry.enabled) {
      await connectServer(id);
    } else {
      disconnectServer(id);
    }
    return listServers();
  }

  function removeServer(id) {
    disconnectServer(id);
    configs = configs.filter((c) => c.id !== id);
    save();
    return listServers();
  }

  function getAggregatedTools() {
    const out = [];
    for (const [serverId, conn] of connections.entries()) {
      if (conn.status !== 'connected') continue;
      for (const tool of conn.tools || []) {
        const safeName = `mcp__${serverId}__${String(tool.name).replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 64);
        out.push({
          name: safeName,
          serverId,
          originalName: tool.name,
          description: `[MCP:${serverId}] ${tool.description || tool.name}`,
          parameters: tool.inputSchema || { type: 'object', properties: {} },
        });
      }
    }
    return out;
  }

  async function callPrefixedTool(prefixedName, args) {
    const found = getAggregatedTools().find((t) => t.name === prefixedName);
    if (!found) return `MCP aracı bulunamadı: ${prefixedName}`;
    const conn = connections.get(found.serverId);
    if (!conn || conn.status !== 'connected') return `MCP sunucusu bağlı değil: ${found.serverId}`;
    try {
      const res = await conn.callTool(found.originalName, args || {});
      if (Array.isArray(res?.content)) {
        return res.content
          .map((c) => (c.type === 'text' ? c.text : JSON.stringify(c)))
          .join('\n')
          .slice(0, 4000);
      }
      return JSON.stringify(res ?? { ok: true }).slice(0, 4000);
    } catch (e) {
      return `MCP hata (${found.originalName}): ${e.message}`;
    }
  }

  function shutdown() {
    for (const conn of connections.values()) conn.disconnect();
    connections.clear();
  }

  load();

  return {
    templates: MCP_TEMPLATES,
    connectAllEnabled,
    connectServer,
    disconnectServer,
    listServers,
    upsertServer,
    removeServer,
    getAggregatedTools,
    callPrefixedTool,
    shutdown,
  };
}

module.exports = {
  createMcpManager,
  MCP_TEMPLATES,
};
