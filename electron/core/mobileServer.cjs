// Upgraded Shaz v3.0 LAN Mobile Remote Web App (PWA-style glass control center).
const http = require('http');
const os = require('os');
const crypto = require('crypto');

const PORT = 3001;
const MAX_BODY_BYTES = 4 * 1024;
const MAX_COMMAND_CHARS = 500;

function getLocalIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name]) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

function createMobileServer({ onCommand, onQuickAction, getStatus }) {
  const qrToken = crypto.randomBytes(16).toString('hex');

  function isValidToken(candidate) {
    if (typeof candidate !== 'string' || candidate.length !== qrToken.length) return false;
    return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(qrToken));
  }

  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    const authHeader = String(req.headers.authorization || '');
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const token = bearerToken || url.searchParams.get('token');

    if (!isValidToken(token)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: scan the QR code shown in the Shaz desktop app.');
      return;
    }

    if (url.pathname === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(getStatus()));
      return;
    }

    if (url.pathname === '/api/command' || url.pathname === '/api/quick') {
      if (req.method !== 'POST' || !(req.headers['content-type'] || '').startsWith('application/json')) {
        res.writeHead(405);
        res.end();
        return;
      }
      let body = '';
      let tooLarge = false;
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > MAX_BODY_BYTES) { tooLarge = true; req.destroy(); }
      });
      req.on('end', async () => {
        if (tooLarge) return;
        try {
          const data = JSON.parse(body);
          if (url.pathname === '/api/quick') {
            const action = String(data?.action || '').slice(0, 48);
            const result = await onQuickAction(action);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: 'ok', message: result || 'Tamamlandı' }));
            return;
          }
          const text = typeof data?.text === 'string' ? data.text.trim().slice(0, MAX_COMMAND_CHARS) : '';
          if (!text) { res.writeHead(400); res.end(); return; }
          const reply = await onCommand(text);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok', reply: reply || '' }));
        } catch {
          res.writeHead(400);
          res.end();
        }
      });
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <meta name="theme-color" content="#07080d" />
  <title>Shaz v3 Remote</title>
  <style>
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    body { margin: 0; min-height: 100vh; background: radial-gradient(circle at top, #13182b, #07080d 65%); color: #f5f5f7; font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; padding: 18px; display: flex; flex-direction: column; align-items: center; }
    .shell { width: 100%; max-width: 420px; display: flex; flex-direction: column; gap: 14px; }
    .header { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; border-radius: 20px; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); backdrop-filter: blur(18px); }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; letter-spacing: 0.06em; font-size: 16px; }
    .dot { width: 10px; height: 10px; border-radius: 50%; background: #30d158; box-shadow: 0 0 10px #30d158; }
    .metrics { font-size: 11px; color: rgba(255,255,255,0.65); font-variant-numeric: tabular-nums; }
    .card { padding: 16px; border-radius: 22px; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1); backdrop-filter: blur(20px); display: flex; flex-direction: column; gap: 10px; }
    .input-row { display: flex; gap: 8px; }
    input { flex: 1; padding: 13px 14px; border-radius: 14px; border: 1px solid rgba(255,255,255,0.15); background: rgba(0,0,0,0.4); color: #fff; font-size: 15px; outline: none; }
    input:focus { border-color: rgba(124,156,255,0.7); }
    .send { padding: 0 18px; border-radius: 14px; border: none; background: #fff; color: #07080d; font-weight: 700; font-size: 14px; cursor: pointer; }
    .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
    .qbtn { padding: 13px 10px; border-radius: 14px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.06); color: #f5f5f7; font-size: 13px; font-weight: 600; cursor: pointer; text-align: center; }
    .qbtn:active { transform: scale(0.96); background: rgba(255,255,255,0.14); }
    .reply { font-size: 13.5px; line-height: 1.5; color: rgba(255,255,255,0.9); padding: 12px; border-radius: 14px; background: rgba(124,156,255,0.1); border: 1px solid rgba(124,156,255,0.25); min-height: 44px; white-space: pre-wrap; }
    .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: rgba(255,255,255,0.45); }
  </style>
</head>
<body>
  <div class="shell">
    <div class="header">
      <div class="brand"><span class="dot"></span>SHAZ v3</div>
      <div class="metrics" id="metrics">Bağlandı</div>
    </div>
    <div class="card">
      <div class="label">Komut Gönder</div>
      <div class="input-row">
        <input id="cmd" type="text" placeholder="Shaz’a sor veya komut ver…" />
        <button class="send" onclick="sendCmd()">Gönder</button>
      </div>
      <div class="reply" id="reply">Hazır. Masaüstü Shaz ile canlı bağlısınız.</div>
    </div>
    <div class="card">
      <div class="label">Hızlı Kontroller</div>
      <div class="grid">
        <button class="qbtn" onclick="quick('screen')">Ekranı Analiz Et</button>
        <button class="qbtn" onclick="quick('playpause')">Oynat / Duraklat</button>
        <button class="qbtn" onclick="quick('volume_up')">Ses Artır +</button>
        <button class="qbtn" onclick="quick('volume_down')">Ses Kıs -</button>
        <button class="qbtn" onclick="quick('ws:coding')">Kodlama Modu</button>
        <button class="qbtn" onclick="quick('ws:focus')">Odak Modu</button>
        <button class="qbtn" onclick="quick('tile')">Pencereleri Hizala</button>
        <button class="qbtn" onclick="quick('lock')">Bilgisayarı Kilitle</button>
      </div>
    </div>
  </div>
  <script>
    const TOKEN = ${JSON.stringify(token)};
    try { if (window.location.search.includes('token=')) history.replaceState(null, '', '/'); } catch {}
    const AUTH_HEADERS = { 'Authorization': 'Bearer ' + TOKEN };
    const replyEl = document.getElementById('reply');
    const cmdEl = document.getElementById('cmd');
    cmdEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendCmd(); });
    async function refreshStatus() {
      try {
        const r = await fetch('/api/status', { headers: AUTH_HEADERS });
        const d = await r.json();
        document.getElementById('metrics').textContent = 'CPU %' + d.cpuUsage + ' • RAM %' + d.memUsage;
      } catch {}
    }
    refreshStatus();
    setInterval(refreshStatus, 4000);
    async function sendCmd() {
      const val = cmdEl.value.trim();
      if (!val) return;
      cmdEl.value = '';
      replyEl.textContent = 'Düşünüyor…';
      try {
        const r = await fetch('/api/command', {
          method: 'POST', headers: { ...AUTH_HEADERS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: val })
        });
        const d = await r.json();
        replyEl.textContent = d.reply || 'Komut masaüstüne iletildi.';
      } catch { replyEl.textContent = 'Gönderilemedi.'; }
    }
    async function quick(action) {
      replyEl.textContent = 'Uygulanıyor…';
      try {
        const r = await fetch('/api/quick', {
          method: 'POST', headers: { ...AUTH_HEADERS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action })
        });
        const d = await r.json();
        replyEl.textContent = d.message || 'Tamamlandı.';
      } catch { replyEl.textContent = 'İşlem başarısız.'; }
    }
  </script>
</body>
</html>`);
  });

  let ready = null;
  function ensureStarted() {
    if (!ready) {
      ready = new Promise((resolve) => {
        server.once('error', (err) => {
          console.warn('[Mobile Server] Could not start:', err.message);
          ready = null;
          resolve(false);
        });
        server.listen(PORT, '0.0.0.0', () => {
          console.log(`[Mobile Server] Running at http://${getLocalIp()}:${PORT}`);
          resolve(true);
        });
      });
    }
    return ready;
  }

  async function getQrInfo() {
    await ensureStarted();
    const ip = getLocalIp();
    return { ip, port: PORT, token: qrToken, url: `http://${ip}:${PORT}?token=${qrToken}` };
  }

  return { ensureStarted, getQrInfo, server, qrToken };
}

module.exports = { createMobileServer };
