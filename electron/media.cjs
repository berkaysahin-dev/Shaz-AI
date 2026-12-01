// YouTube search and Turkish news feeds for the in-app video and news panels.
// Requests go through Electron's Chromium network stack (net.fetch): on some
// connections plain Node TLS to youtube.com fails while Chromium gets through.
const { net } = require('electron');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

async function fetchText(url, { timeoutMs = 9000, retries = 2, headers = {} } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await net.fetch(url, {
        headers: { 'user-agent': UA, 'accept-language': 'tr-TR,tr;q=0.9,en;q=0.6', ...headers },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

/* ------------------------------------------------------------------ YouTube */

const runsText = (t) => (t?.simpleText ?? (t?.runs || []).map(r => r.text).join('')) || '';

function collectVideos(node, out, limit) {
  if (!node || typeof node !== 'object' || out.length >= limit) return;
  if (Array.isArray(node)) { for (const n of node) collectVideos(n, out, limit); return; }
  const v = node.videoRenderer;
  if (v?.videoId && !out.some(o => o.id === v.videoId)) {
    const live = (v.badges || []).some(b => /LIVE/.test(b?.metadataBadgeRenderer?.style || ''));
    out.push({
      id: v.videoId,
      title: runsText(v.title),
      channel: runsText(v.ownerText || v.longBylineText),
      duration: runsText(v.lengthText) || (live ? 'CANLI' : ''),
      views: runsText(v.shortViewCountText || v.viewCountText),
      thumb: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
    });
    return;
  }
  for (const k in node) collectVideos(node[k], out, limit);
}

function parseInitialData(html) {
  const marker = html.match(/(?:var ytInitialData|window\["ytInitialData"\])\s*=\s*/);
  if (!marker) return null;
  const start = marker.index + marker[0].length;
  // The JSON object ends at the matching closing brace; strings may contain braces
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

async function youtubeSearch(query, limit = 8) {
  const q = encodeURIComponent(String(query || '').slice(0, 200));
  const html = await fetchText(`https://www.youtube.com/results?search_query=${q}&hl=tr&gl=TR`, { retries: 3 });
  const data = parseInitialData(html);
  const out = [];
  if (data) collectVideos(data, out, limit);
  if (!out.length) {
    // Layout changed: fall back to bare ids so playback still works
    for (const m of html.matchAll(/"videoId":"([\w-]{11})"/g)) {
      if (!out.some(o => o.id === m[1])) out.push({ id: m[1], title: '', channel: '', duration: '', views: '', thumb: `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg` });
      if (out.length >= limit) break;
    }
  }
  return out;
}

/* --------------------------------------------------------------------- News */

const NEWS_SOURCES = [
  { name: 'BBC Türkçe', url: 'https://feeds.bbci.co.uk/turkce/rss.xml' },
  { name: 'NTV', url: 'https://www.ntv.com.tr/gundem.rss' },
  { name: 'Habertürk', url: 'https://www.haberturk.com/rss' },
  { name: 'Sözcü', url: 'https://www.sozcu.com.tr/feeds-rss-category-sozcu' },
  { name: 'Anadolu Ajansı', url: 'https://www.aa.com.tr/tr/rss/default?cat=guncel' },
  { name: 'DW Türkçe', url: 'https://rss.dw.com/rdf/rss-tur-all' },
  { name: 'TRT Haber', url: 'https://www.trthaber.com/manset_articles.rss' },
  { name: 'Cumhuriyet', url: 'https://www.cumhuriyet.com.tr/rss/son_dakika.xml' },
  { name: 'Euronews', url: 'https://tr.euronews.com/rss' },
];

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
};

function parseFeed(xml, source) {
  const items = [];
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) || [];
  for (const b of blocks) {
    const title = decode(tag(b, 'title'));
    if (!title) continue;
    let link = decode(tag(b, 'link'));
    if (!link) link = (b.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || '';
    const dateRaw = decode(tag(b, 'pubDate') || tag(b, 'dc:date') || tag(b, 'updated') || tag(b, 'published'));
    const date = Date.parse(dateRaw) || 0;
    const summary = decode(tag(b, 'description') || tag(b, 'summary') || tag(b, 'content')).slice(0, 280);
    const image = (b.match(/<(?:media:content|media:thumbnail|enclosure)[^>]*url="([^"]+\.(?:jpe?g|png|webp)[^"]*)"/i) || [])[1]
      || (b.match(/<img[^>]*src="([^"]+)"/i) || [])[1] || '';
    items.push({ source, title, link, date, summary, image: image.replace(/&amp;/g, '&') });
  }
  return items;
}

async function fetchNews({ perSource = 14, maxAgeHours = 30 } = {}) {
  const cutoff = Date.now() - maxAgeHours * 3600 * 1000;
  const results = await Promise.allSettled(NEWS_SOURCES.map(async (s) => {
    const xml = await fetchText(s.url, { retries: 1, timeoutMs: 8000 });
    return parseFeed(xml, s.name)
      .filter(i => !i.date || i.date >= cutoff)
      .sort((a, b) => b.date - a.date)
      .slice(0, perSource);
  }));
  const items = [];
  const failed = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') items.push(...r.value);
    else failed.push(NEWS_SOURCES[i].name);
  });
  items.sort((a, b) => b.date - a.date);
  return { items, failed, fetchedAt: Date.now() };
}

/* -------------------------------------------------------------- Registration */

function registerMediaHandlers(ipcMain, ses) {
  ipcMain.handle('youtube-search', async (_e, { query, limit }) => {
    try {
      return { ok: true, videos: await youtubeSearch(query, Math.min(12, limit || 8)) };
    } catch (e) {
      return { ok: false, error: e?.message || String(e), videos: [] };
    }
  });

  ipcMain.handle('news-fetch', async () => {
    try {
      return { ok: true, ...(await fetchNews()) };
    } catch (e) {
      return { ok: false, error: e?.message || String(e), items: [], failed: [] };
    }
  });

  // The packaged app runs from file://, so embedded players get no Referer and
  // YouTube refuses to play them. Identify the embedding site explicitly.
  ses.webRequest.onBeforeSendHeaders(
    { urls: ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*', '*://*.googlevideo.com/*', '*://*.ytimg.com/*'] },
    (details, callback) => {
      const headers = details.requestHeaders;
      if (!headers.Referer && !headers.referer) headers.Referer = 'https://shazagency.com/';
      callback({ requestHeaders: headers });
    },
  );
}

module.exports = { registerMediaHandlers, youtubeSearch, fetchNews, parseFeed, parseInitialData };
