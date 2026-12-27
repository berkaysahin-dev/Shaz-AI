import { useState, useRef, useCallback, useEffect } from 'react';
import { GEMINI_CONFIG } from '../config/geminiConfig';
import { MicRecorder, playAudio, playShazSound, base64ToBytes, type Playback, type RecordingEnd } from '../lib/audio';
import { generate, synthesizeSpeech, testConnection, warmModels, GeminiError, type Content, type Part, type GeminiErrorKind } from '../lib/gemini';
import { GeminiLiveSession } from '../lib/geminiLive';
import { LocalWakeWordEngine, isLocalSpeechRecognitionSupported } from '../lib/localWakeWord';
import { getShazBridge } from '../lib/ipc';

export { playShazSound };
export type ShazStatus = 'idle' | 'listening' | 'processing' | 'speaking' | 'error';
export type ShazLanguage = 'tr-TR' | 'en-US';
export type VoiceEngine = 'gemini' | 'edge';
export type ShazErrorKind = GeminiErrorKind | 'mic' | 'key';
type ListenMode = 'active' | 'followup' | 'passive';

export interface Message {
  role: 'user' | 'model' | 'system';
  content: string;
}

// Gemini HD voices (studio quality, many languages including Turkish)
export const GEMINI_VOICES = [
  { id: 'Charon', tr: 'Charon — derin, bilgilendirici', en: 'Charon — deep, informative' },
  { id: 'Orus', tr: 'Orus — kararlı, net', en: 'Orus — firm, clear' },
  { id: 'Fenrir', tr: 'Fenrir — enerjik', en: 'Fenrir — energetic' },
  { id: 'Iapetus', tr: 'Iapetus — sakin, berrak', en: 'Iapetus — calm, clear' },
  { id: 'Kore', tr: 'Kore — kadın, net', en: 'Kore — female, firm' },
  { id: 'Aoede', tr: 'Aoede — kadın, akıcı', en: 'Aoede — female, breezy' },
];

// Microsoft neural voices (fast, free, used as fallback)
export const EDGE_VOICES = [
  { id: 'tr-TR-AhmetNeural', tr: 'Ahmet — Türkçe erkek', en: 'Ahmet — Turkish male' },
  { id: 'tr-TR-EmelNeural', tr: 'Emel — Türkçe kadın', en: 'Emel — Turkish female' },
  { id: 'en-US-AndrewMultilingualNeural', tr: 'Andrew — çok dilli', en: 'Andrew — multilingual' },
  { id: 'en-GB-RyanNeural', tr: 'Ryan — İngiliz aksanı', en: 'Ryan — British' },
];

const ipc = () => getShazBridge();

// Conversation memory lives for the whole Shaz session (until the app quits). sessionStorage
// survives closing the window to the tray and page reloads, and is wiped when Shaz exits.
function readSession<T>(key: string, fallback: T): T {
  try {
    const v = sessionStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeSession(key: string, value: unknown) {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* quota: keep in memory */ }
}

// True when a transcript is just Shaz hearing its own voice from the speakers
const words = (s: string) => s.toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w.length > 1);
function isOwnEcho(heard: string, spoken: string): boolean {
  const h = words(heard);
  if (!h.length || !spoken) return false;
  const s = new Set(words(spoken));
  const overlap = h.filter(w => s.has(w)).length / h.length;
  return overlap >= (h.length <= 3 ? 0.5 : 0.6);
}

function readPref<T extends string | number | boolean>(key: string, fallback: T): T {
  const v = localStorage.getItem(key);
  if (v === null) return fallback;
  if (typeof fallback === 'number') return (parseFloat(v) || fallback) as T;
  if (typeof fallback === 'boolean') return (v === 'true') as T;
  return v as T;
}

/* --------------------------------------------------------------------------
   Tools Gemini can call to act on the computer
   -------------------------------------------------------------------------- */

const TOOLS = [{
  functionDeclarations: [
    {
      name: 'open_app',
      description: 'Bilgisayarda bir uygulamayı veya klasörü açar.',
      parameters: {
        type: 'OBJECT',
        properties: {
          app: {
            type: 'STRING',
            enum: ['chrome', 'brave', 'edge', 'firefox', 'operagx', 'youtube', 'spotify', 'discord', 'steam', 'whatsapp', 'telegram', 'vscode', 'notepad', 'calculator', 'explorer', 'downloads', 'desktop', 'documents', 'settings', 'task_manager', 'paint', 'terminal', 'camera_app', 'mail', 'calendar'],
          },
        },
        required: ['app'],
      },
    },
    {
      name: 'web_search',
      description: 'Tarayıcıda Google araması yapar, haritada yer arar, Vikipedi veya çeviri açar. YouTube’u yalnızca kullanıcı açıkça "tarayıcıda" isterse bununla aç; video/şarkı izletmek için play_youtube kullan.',
      parameters: {
        type: 'OBJECT',
        properties: {
          query: { type: 'STRING' },
          site: { type: 'STRING', enum: ['google', 'youtube', 'maps', 'wikipedia', 'translate'] },
        },
        required: ['query'],
      },
    },
    {
      name: 'control_media',
      description: 'Müzik/medya ve sistem sesini kontrol eder.',
      parameters: {
        type: 'OBJECT',
        properties: { action: { type: 'STRING', enum: ['playpause', 'next', 'previous', 'volume_up', 'volume_down', 'mute'] } },
        required: ['action'],
      },
    },
    {
      name: 'set_reminder',
      description: 'Belirli bir süre sonra bildirimle hatırlatma yapar.',
      parameters: {
        type: 'OBJECT',
        properties: {
          message: { type: 'STRING' },
          delay_seconds: { type: 'NUMBER' },
        },
        required: ['message', 'delay_seconds'],
      },
    },
    {
      name: 'save_note',
      description: 'Kullanıcının notlarına yeni bir not ekler.',
      parameters: { type: 'OBJECT', properties: { text: { type: 'STRING' } }, required: ['text'] },
    },
    {
      name: 'get_notes',
      description: 'Kayıtlı notları okur.',
      parameters: { type: 'OBJECT', properties: {} },
    },
    {
      name: 'search_file',
      description: 'İndirilenler, Masaüstü veya Belgeler’de adıyla dosya bulup açar.',
      parameters: {
        type: 'OBJECT',
        properties: {
          file_name: { type: 'STRING' },
          folder: { type: 'STRING', enum: ['downloads', 'desktop', 'documents', 'any'] },
        },
        required: ['file_name'],
      },
    },
    {
      name: 'remember',
      description: 'Kullanıcı hakkında kalıcı bir bilgiyi hatırlar (ör. adı, sevdiği şeyler).',
      parameters: {
        type: 'OBJECT',
        properties: { key: { type: 'STRING' }, value: { type: 'STRING' } },
        required: ['key', 'value'],
      },
    },
    {
      name: 'get_system_status',
      description: 'İşlemci, bellek ve pil durumunu verir.',
      parameters: { type: 'OBJECT', properties: {} },
    },
    {
      name: 'lock_screen',
      description: 'Bilgisayarı kilitler.',
      parameters: { type: 'OBJECT', properties: {} },
    },
    {
      name: 'play_youtube',
      description: 'YouTube’da arar ve ilk sonucu Shaz’ın içindeki video panelinde oynatır (tarayıcı açmaz). Video, fragman, klip, şarkı, müzik izletme/dinletme isteklerinde bunu kullan.',
      parameters: { type: 'OBJECT', properties: { query: { type: 'STRING', description: 'YouTube arama metni' } }, required: ['query'] },
    },
    {
      name: 'video_control',
      description: 'Shaz’daki açık YouTube videosunu kontrol eder: duraklat, devam ettir, sonraki/önceki video, sessize al, kapat.',
      parameters: {
        type: 'OBJECT',
        properties: { action: { type: 'STRING', enum: ['pause', 'play', 'next', 'previous', 'mute', 'unmute', 'close'] } },
        required: ['action'],
      },
    },
    {
      name: 'show_news',
      description: 'Günün önemli haberlerini birçok Türk haber kaynağından toplar, panelde kaynak karşılaştırmasıyla gösterir ve sesli özetler. "Haberler", "gündem", "bugün ne oldu" gibi isteklerde kullan.',
      parameters: {
        type: 'OBJECT',
        properties: { category: { type: 'STRING', enum: ['all', 'gundem', 'ekonomi', 'dunya', 'spor', 'teknoloji', 'kultur'] } },
      },
    },
    {
      name: 'set_view',
      description: 'Kamera ayna modunu (kamera görüntüsü arka planda) veya el hareketiyle kontrolü açar/kapatır; haber panelini kapatır.',
      parameters: {
        type: 'OBJECT',
        properties: {
          feature: { type: 'STRING', enum: ['mirror', 'gestures', 'news'] },
          enabled: { type: 'BOOLEAN' },
        },
        required: ['feature', 'enabled'],
      },
    },
    {
      name: 'inspect_screen',
      description: 'Aktif ekranın görüntüsünü alır ve ekrandaki tıklanabilir butonların, sekmelerin, bağlantıların tam koordinatlarını (0-1000 arası) listeler. Ekranda bir şeye tıklamadan veya doldurmadan önce mutlaka bunu çağır.',
      parameters: { type: 'OBJECT', properties: {} },
    },
    {
      name: 'desktop_click',
      description: 'Ekranda belirli bir koordinata (0-1000 arası x, y), kontrol adına veya aktif numaraya tıklar. Shaz kendi imlecini gösterip tıklar.',
      parameters: {
        type: 'OBJECT',
        properties: {
          x: { type: 'NUMBER', description: '0-1000 arası yatay koordinat' },
          y: { type: 'NUMBER', description: '0-1000 arası dikey koordinat' },
          control_name: { type: 'STRING', description: 'Kontrolün ekrandaki tam adı' },
          number: { type: 'NUMBER', description: 'show_numbers ile gösterilen numara' },
          button: { type: 'STRING', enum: ['left', 'right', 'double'] },
        },
      },
    },
    {
      name: 'desktop_type',
      description: 'Odaklanmış aktif pencereye veya metin kutusuna yazı yazar.',
      parameters: {
        type: 'OBJECT',
        properties: { text: { type: 'STRING' } },
        required: ['text'],
      },
    },
    {
      name: 'desktop_press',
      description: 'Klavye tuşuna veya kısayola basar (ör. enter, tab, escape, ctrl+c, ctrl+v, alt+tab).',
      parameters: {
        type: 'OBJECT',
        properties: { key: { type: 'STRING' } },
        required: ['key'],
      },
    },
    {
      name: 'desktop_scroll',
      description: 'Aktif pencereyi yukarı veya aşağı kaydırır.',
      parameters: {
        type: 'OBJECT',
        properties: {
          direction: { type: 'STRING', enum: ['up', 'down'] },
          amount: { type: 'NUMBER' },
        },
        required: ['direction'],
      },
    },
    {
      name: 'show_numbers',
      description: 'Aktif penceredeki tüm tıklanabilir kontrollerin yanına 1, 2, 3... numaralarını gösterir veya gizler.',
      parameters: {
        type: 'OBJECT',
        properties: { visible: { type: 'BOOLEAN' } },
        required: ['visible'],
      },
    },
    {
      name: 'point_to',
      description: 'Tıklamadan ekrandaki bir butonu veya konumu görsel olarak işaretler ve gösterir.',
      parameters: {
        type: 'OBJECT',
        properties: {
          control_name: { type: 'STRING' },
          x: { type: 'NUMBER' },
          y: { type: 'NUMBER' },
          label: { type: 'STRING' },
        },
      },
    },
    {
      name: 'activate_workspace',
      description: 'Çalışma modunu başlatır (ör. coding, focus, meeting, creative).',
      parameters: {
        type: 'OBJECT',
        properties: { workspace: { type: 'STRING' } },
        required: ['workspace'],
      },
    },
    {
      name: 'list_open_windows',
      description: 'Açık Windows pencerelerini listeler.',
      parameters: { type: 'OBJECT', properties: {} },
    },
    {
      name: 'focus_window',
      description: 'Adıyla eşleşen açık pencereyi öne getirir.',
      parameters: { type: 'OBJECT', properties: { query: { type: 'STRING' } }, required: ['query'] },
    },
    {
      name: 'tile_windows',
      description: 'Aktif iki pencereyi ekranda yan yana hizalar.',
      parameters: { type: 'OBJECT', properties: {} },
    },
    {
      name: 'get_clipboard',
      description: 'Windows panosundaki güncel metni okur.',
      parameters: { type: 'OBJECT', properties: {} },
    },
    {
      name: 'set_clipboard',
      description: 'Verilen metni Windows panosuna kopyalar.',
      parameters: { type: 'OBJECT', properties: { text: { type: 'STRING' } }, required: ['text'] },
    },
  ],
}];

// Tools whose result must be read and summarised by the model before replying
const INFO_TOOLS = new Set(['get_notes', 'get_system_status', 'list_open_windows', 'get_clipboard']);
const AGENT_TOOLS = new Set(['inspect_screen', 'desktop_click', 'desktop_type', 'desktop_press', 'desktop_scroll', 'show_numbers', 'point_to']);

/** Tools the window itself handles (video player, news panel, camera views). */
export const UI_TOOL_NAMES = new Set(['play_youtube', 'video_control', 'show_news', 'set_view']);
export type UiToolHandler = (name: string, args: any) => Promise<string>;

async function runTool(name: string, args: any, ui?: UiToolHandler | null): Promise<{ text: string; imageBase64?: string; needsConfirm?: boolean }> {
  if (UI_TOOL_NAMES.has(name)) {
    if (!ui) return { text: 'Bu işlem şu an kullanılamıyor.' };
    try { return { text: await ui(name, args || {}) }; } catch (e: any) { return { text: `İşlem başarısız: ${e?.message || e}` }; }
  }
  const r = ipc();
  if (!r) return { text: 'Bu işlem yalnızca masaüstü uygulamasında yapılabilir.' };

  if (name.startsWith('mcp__')) {
    const out = await r.invoke('mcp-call-tool', { name, args: args || {} });
    return { text: String(out || 'MCP aracı tamamlandı.') };
  }
  if (name === 'activate_workspace') {
    const list: any[] = (await r.invoke('workspace-list').catch(() => [])) || [];
    const q = String(args.workspace || '').toLowerCase();
    const ws = list.find((w) => String(w.id).toLowerCase() === q || String(w.name).toLowerCase().includes(q));
    if (!ws) return { text: `"${args.workspace}" çalışma modu bulunamadı.` };
    const res = await r.invoke('workspace-activate', ws.id);
    return { text: res?.message || `${ws.name} başlatıldı.` };
  }
  if (name === 'list_open_windows') {
    const wins: any[] = (await r.invoke('os-list-windows').catch(() => [])) || [];
    return { text: wins.length ? wins.map((w) => `${w.app}: ${w.title}`).join('\n') : 'Açık pencere bulunamadı.' };
  }
  if (name === 'focus_window') {
    const res = await r.invoke('os-focus-window', args.query);
    return { text: res?.message || 'Pencere odaklandı.' };
  }
  if (name === 'tile_windows') {
    const res = await r.invoke('os-tile-windows');
    return { text: res?.message || 'Pencereler hizalandı.' };
  }
  if (name === 'get_clipboard') {
    const items: any[] = (await r.invoke('db-list-clipboard', 1).catch(() => [])) || [];
    return { text: items[0]?.text ? String(items[0].text).slice(0, 2000) : 'Pano boş.' };
  }
  if (name === 'set_clipboard') {
    await r.invoke('db-write-clipboard', args.text);
    return { text: 'Panoya kopyalandı.' };
  }

  if (name === 'inspect_screen') {
    try {
      const res = await r.invoke('desktop-inspect');
      const img = typeof res?.image === 'string' ? res.image.split(',')[1] : undefined;
      const hintText = res?.hints
        ? `Aktif penceredeki ${res.controlCount} kontrol (0-1000 koordinat):\n${res.hints}`
        : 'Aktif pencerede UI Automation kontrolü okunamadı; ekran görüntüsüne göre 0-1000 koordinat tahmin edebilirsin.';
      return { text: hintText, imageBase64: img };
    } catch (e: any) {
      return { text: `Ekran incelenemedi: ${e?.message || e}` };
    }
  }
  if (name === 'desktop_click') {
    const btn = args.button === 'double' ? 'left' : (args.button || 'left');
    const count = args.button === 'double' ? 2 : 1;
    const res = await r.invoke('desktop-click', {
      x: args.x,
      y: args.y,
      controlName: args.control_name,
      number: args.number,
      button: btn,
      count,
    });
    if (res?.needsConfirm) return { text: res.description, needsConfirm: true };
    return { text: res?.message || 'Tıklandı.' };
  }
  if (name === 'desktop_type') {
    const res = await r.invoke('desktop-type', { text: args.text });
    return { text: res?.message || 'Yazıldı.' };
  }
  if (name === 'desktop_press') {
    const res = await r.invoke('desktop-press', { key: args.key });
    return { text: res?.message || 'Tuşa basıldı.' };
  }
  if (name === 'desktop_scroll') {
    const res = await r.invoke('desktop-scroll', { direction: args.direction || 'down', amount: args.amount || 4 });
    return { text: res?.message || 'Kaydırıldı.' };
  }
  if (name === 'show_numbers') {
    const res = await r.invoke(args.visible === false ? 'desktop-hide-numbers' : 'desktop-show-numbers');
    return { text: res?.message || 'Tamam.' };
  }
  if (name === 'point_to') {
    const res = await r.invoke('desktop-point-to', {
      controlName: args.control_name,
      x: args.x,
      y: args.y,
      label: args.label,
    });
    return { text: res?.message || 'İşaretlendi.' };
  }

  const map: Record<string, [string, any]> = {
    open_app: ['open_app', { appName: args.app }],
    web_search: ['web_search', { query: args.query, site: args.site || 'google' }],
    control_media: ['control_media', { action: args.action }],
    set_reminder: ['set_reminder', { title: args.message, delaySeconds: Math.max(1, Math.round(args.delay_seconds || 60)) }],
    save_note: ['save_note', { text: args.text }],
    get_notes: ['get_notes', {}],
    search_file: ['search_file', { fileName: args.file_name, targetFolder: args.folder === 'any' ? '' : args.folder }],
    remember: ['save_memory', { key: args.key, value: args.value }],
    get_system_status: ['get_system_status', {}],
    lock_screen: ['lock_screen', {}],
  };
  const target = map[name];
  if (!target) return { text: 'Bilinmeyen işlem.' };
  try {
    const res = await r.invoke('execute-tool', { name: target[0], args: target[1] });
    return { text: typeof res === 'string' ? res : JSON.stringify(res) };
  } catch (e: any) {
    return { text: `İşlem başarısız: ${e?.message || e}` };
  }
}

/* --------------------------------------------------------------------------
   Speech helpers
   -------------------------------------------------------------------------- */

// How "Shaz" comes back from speech-to-text, especially with a Turkish accent:
// "Shaz", "Shaz'a", "Şaz", "Şaz'ın", "Chaz", "Schaz", "Shahz"…
const WAKE_WORD = /^(shaz|şaz|chaz|schaz|shahz|şahz|shas)(a|ı|ın|ım|da|dan|la|cım|s)?$/;
// "Wake Up" two-word or merged STT variants (English & Turkish phonetic spellings)
const WAKE_UP_FIRST = new Set(['wake', 'veyk', 'weyk', 'veik', 'weik']);
const WAKE_UP_SECOND = new Set(['up', 'ap']);
const WAKE_UP_MERGED = new Set(['wakeup', 'veykap', 'weykap']);
// Optional polite words before "Wake Up Shaz"
const WAKE_FILLERS = new Set(['hey', 'heyy', 'hei', 'hay', 'ey', 'hi', 'hello', 'merhaba', 'selam', 'alo', 'ok', 'okay', 'tamam', 'oke']);
const wordKey = (w: string) => w.toLocaleLowerCase('tr-TR').replace(/[^a-zçğıöşü]/g, '');

function matchWakeAt(keys: string[], i: number): number {
  if (i + 2 < keys.length && WAKE_UP_FIRST.has(keys[i]) && WAKE_UP_SECOND.has(keys[i + 1]) && WAKE_WORD.test(keys[i + 2])) {
    return i + 3;
  }
  if (i + 1 < keys.length && WAKE_UP_MERGED.has(keys[i]) && WAKE_WORD.test(keys[i + 1])) {
    return i + 2;
  }
  return -1;
}

function stripWakeWord(text: string, anywhere = false): { woke: boolean; rest: string } {
  const t = text.trim();
  if (!t) return { woke: false, rest: '' };
  const rawWords = t.split(/\s+/);
  const keys = rawWords.map(wordKey);
  const limit = anywhere ? rawWords.length : Math.min(rawWords.length, 4);
  for (let i = 0; i < limit; i++) {
    const endIdx = matchWakeAt(keys, i);
    if (endIdx === -1) continue;
    if (!anywhere && !keys.slice(0, i).every(k => WAKE_FILLERS.has(k))) break;
    const rest = rawWords.slice(endIdx).join(' ').replace(/^[\s,.!?;:]+/, '').trim();
    return { woke: true, rest };
  }
  return { woke: false, rest: t };
}

// Speech-to-text sometimes answers "<noise>", "[music]" or "(silence)" instead of nothing
function cleanTranscript(text: string): string {
  const t = text.replace(/<[^>]*>|\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/^["“]|["”]$/g, '').replace(/\s+/g, ' ').trim();
  return /\p{L}/u.test(t) ? t : '';
}

/* --------------------------------------------------------------------------
   Custom commands ("routines") the user sets up in Settings
   -------------------------------------------------------------------------- */

export type RoutineActionType = 'app' | 'url' | 'search' | 'youtube' | 'media' | 'file';
export interface RoutineAction { type: RoutineActionType; value: string }
export interface Routine {
  id: string;
  /** What the user says. Empty = just "Wake Up Shaz" on its own. */
  trigger: string;
  reply: string;
  actions: RoutineAction[];
  enabled?: boolean;
}

const normalizePhrase = (s: string) =>
  s.toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

export function findRoutine(routines: Routine[], request: string, wakeWordOnly: boolean): Routine | undefined {
  const req = normalizePhrase(request);
  for (const r of routines) {
    if (r.enabled === false) continue;
    const trig = normalizePhrase(r.trigger || '');
    if (!trig) {
      // "" means "just Wake Up Shaz"; a phrase command with nothing typed yet never matches
      if (wakeWordOnly && !r.trigger) return r;
      continue;
    }
    if (req && (req === trig || (trig.length >= 3 && req.includes(trig)))) return r;
  }
  return undefined;
}

async function runRoutineAction(a: RoutineAction): Promise<string> {
  const r = ipc();
  if (!r) return 'Bu işlem yalnızca masaüstü uygulamasında yapılabilir.';
  try {
    const res = await r.invoke('execute-tool', { name: 'routine_action', args: { type: a.type, value: a.value } });
    return typeof res === 'string' ? res : '';
  } catch (e: any) {
    return `İşlem başarısız: ${e?.message || e}`;
  }
}

const STOP_PHRASES = new Set([
  'dur', 'durdur', 'sus', 'yeter', 'iptal', 'kes', 'sessiz ol', 'tamam dur', 'tamam sus', 'tamam yeter', 'vazgeç',
  'shaz dur', 'shaz durdur', 'shaz sus', 'shaz iptal', 'shaz stop', 'shaz cancel',
  'stop', 'cancel', 'be quiet', 'quiet', 'shut up', 'never mind', 'nevermind',
]);

// Only a whole utterance that is a stop phrase stops Shaz. "Müziği durdur" must reach Gemini.
function isStopCommand(text: string): boolean {
  const clean = text.toLocaleLowerCase('tr-TR').replace(/[.,!?;:'"]/g, '').replace(/\s+/g, ' ').trim();
  const { rest } = stripWakeWord(clean);
  return STOP_PHRASES.has(clean) || STOP_PHRASES.has(rest);
}

// Shaz never shows or speaks emoji, even if the model or a custom command adds some
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{20E3}]/gu;
export function stripEmoji(text: string): string {
  return text.replace(EMOJI, '').replace(/[ \t]{2,}/g, ' ').trim();
}

function speakable(text: string): string {
  return stripEmoji(text)
    .replace(/```[\s\S]*?```/g, '')
    .replace(/[*#_`~>[\]()]/g, '')
    .replace(/\bhttps?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/* --------------------------------------------------------------------------
   Hook
   -------------------------------------------------------------------------- */

export interface ShazOptions {
  /** True while something is playing aloud (e.g. a video): skip the no-wake-word follow-up */
  skipFollowup?: () => boolean;
}

export function useShaz(apiKey: string, language: ShazLanguage = 'tr-TR', routines: Routine[] = [], uiTools?: UiToolHandler, options: ShazOptions = {}) {
  const tr = language === 'tr-TR';
  const [status, setStatus] = useState<ShazStatus>('idle');
  const [audioLevel, setAudioLevel] = useState(0);
  const [conversation, setConversation] = useState<Message[]>(() => readSession<Message[]>('shaz_conversation', []));
  const [currentResponse, setCurrentResponse] = useState('');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [errorKind, setErrorKind] = useState<ShazErrorKind | null>(null);
  const [notice, setNotice] = useState('');
  const [pendingDesktopConfirm, setPendingDesktopConfirm] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isLiveMode, setIsLiveMode] = useState(false);
  const liveSessionRef = useRef<GeminiLiveSession | null>(null);
  const localWakeRef = useRef<LocalWakeWordEngine | null>(null);
  const localWakeUnavailable = useRef(false);

  const [voicePitch, setVoicePitchState] = useState<number>(() => readPref<number>('shaz_voice_pitch', 1.0));
  const [voiceRate, setVoiceRateState] = useState<number>(() => readPref<number>('shaz_voice_rate', 1.0));
  const [voiceEngine, setVoiceEngineState] = useState<VoiceEngine>(() => readPref<string>('shaz_voice_engine', 'edge') as VoiceEngine);
  const [geminiVoice, setGeminiVoiceState] = useState<string>(() => readPref<string>('shaz_gemini_voice', 'Charon'));
  const [edgeVoice, setEdgeVoiceState] = useState<string>(() => readPref<string>('shaz_edge_voice', 'tr-TR-AhmetNeural'));
  const [isAlwaysListening, setIsAlwaysListening] = useState<boolean>(() => {
    // "Wake Up Shaz" is on by default; the toolbar button still turns it off
    if (!localStorage.getItem('shaz_wake_v2')) {
      localStorage.setItem('shaz_wake_v2', '1');
      localStorage.setItem('shaz_always_listening', 'true');
      return true;
    }
    return readPref<boolean>('shaz_always_listening', false);
  });

  const persist = <T,>(key: string, setter: (v: T) => void) => (v: T) => { setter(v); localStorage.setItem(key, String(v)); };
  const setVoicePitch = persist<number>('shaz_voice_pitch', setVoicePitchState);
  const setVoiceRate = persist<number>('shaz_voice_rate', setVoiceRateState);
  const setVoiceEngine = persist<VoiceEngine>('shaz_voice_engine', setVoiceEngineState);
  const setGeminiVoice = persist<string>('shaz_gemini_voice', setGeminiVoiceState);
  const setEdgeVoice = persist<string>('shaz_edge_voice', setEdgeVoiceState);

  // Refs keep async callbacks reading current values instead of stale closures
  const live = useRef({ apiKey, language, isMuted, isAlwaysListening, voicePitch, voiceRate, voiceEngine, geminiVoice, edgeVoice, routines, uiTools, options });
  live.current = { apiKey, language, isMuted, isAlwaysListening, voicePitch, voiceRate, voiceEngine, geminiVoice, edgeVoice, routines, uiTools, options };

  const statusRef = useRef<ShazStatus>('idle');
  const errorKindRef = useRef<ShazErrorKind | null>(null);
  const sessionRef = useRef(0);
  const recorderRef = useRef<MicRecorder | null>(null);
  const playbackRef = useRef<Playback | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const historyRef = useRef<Content[]>(readSession<Content[]>('shaz_history', []));
  // What Shaz last said and when it finished, to ignore its own voice picked up by the mic
  const lastSpoken = useRef<{ text: string; endedAt: number }>({ text: '', endedAt: 0 });
  const geminiTtsPausedUntil = useRef(0);
  const noticeTimer = useRef<any>(null);
  const startListeningRef = useRef<(mode?: ListenMode) => void>(() => {});
  const passiveFailures = useRef(0);

  const updateStatus = useCallback((s: ShazStatus) => {
    statusRef.current = s;
    setStatus(s);
    if (s !== 'listening') setLiveTranscript('');
    // Windows Audio Ducking: gently lower media audio while listening or speaking
    if (s === 'listening' || s === 'speaking') {
      void ipc()?.invoke('audio-duck').catch(() => {});
    } else if (s === 'idle' || s === 'error') {
      void ipc()?.invoke('audio-unduck', false).catch(() => {});
    }
  }, []);

  const flashNotice = useCallback((text: string) => {
    setNotice(text);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 3500);
  }, []);

  const showError = useCallback((kind: ShazErrorKind, message: string) => {
    errorKindRef.current = kind;
    setErrorKind(kind);
    setErrorMessage(message);
    updateStatus('error');
    playShazSound('error');
  }, [updateStatus]);

  const clearError = useCallback(() => { errorKindRef.current = null; setErrorMessage(''); setErrorKind(null); }, []);

  const focusAppWindow = useCallback(() => { ipc()?.send('show-and-focus-window'); }, []);

  /** Cancels whatever Shaz is doing and starts a new session id. */
  const haltAll = useCallback(() => {
    sessionRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    recorderRef.current?.cancel();
    recorderRef.current = null;
    playbackRef.current?.stop();
    playbackRef.current = null;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    setAudioLevel(0);
    return sessionRef.current;
  }, []);

  const stopVoiceChat = useCallback(() => {
    haltAll();
    updateStatus('idle');
    playShazSound('stop');
  }, [haltAll, updateStatus]);

  /* ---------------- speaking ---------------- */

  const afterSpeaking = useCallback((session: number) => {
    lastSpoken.current.endedAt = Date.now();
    if (session !== sessionRef.current) return;
    setAudioLevel(0);
    updateStatus('idle');
    if (live.current.isAlwaysListening && !live.current.isMuted) {
      // Keep the conversation going: a follow-up right after a reply needs no "Shaz".
      // Not while a video plays, though: its sound would be taken as the next request.
      const mode: ListenMode = live.current.options.skipFollowup?.() ? 'passive' : 'followup';
      setTimeout(() => {
        if (session === sessionRef.current && statusRef.current === 'idle') startListeningRef.current(mode);
      }, 900);
    }
  }, [updateStatus]);

  const speakWithBrowser = useCallback((text: string, session: number) => new Promise<void>((resolve) => {
    if (!('speechSynthesis' in window)) return resolve();
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = live.current.language;
    u.pitch = live.current.voicePitch;
    u.rate = live.current.voiceRate;
    const voices = window.speechSynthesis.getVoices();
    const lang = live.current.language.slice(0, 2);
    u.voice = voices.find(v => v.lang.startsWith(lang) && /natural|neural|online/i.test(v.name)) || voices.find(v => v.lang.startsWith(lang)) || null;
    u.onstart = () => { if (session === sessionRef.current) updateStatus('speaking'); };
    u.onend = () => resolve();
    u.onerror = () => resolve();
    window.speechSynthesis.speak(u);
  }), [updateStatus]);

  const speakText = useCallback(async (text: string, session = sessionRef.current, force?: { engine: VoiceEngine; voice: string }) => {
    const clean = speakable(text);
    if (!clean || session !== sessionRef.current) { afterSpeaking(session); return; }
    lastSpoken.current = { text: clean, endedAt: Date.now() + 60000 };
    const p = live.current;
    const engine = force?.engine ?? p.voiceEngine;
    const controller = new AbortController();
    abortRef.current = controller;

    const play = async (bytes: Uint8Array, mime: string) => {
      if (session !== sessionRef.current) return;
      const pb = await playAudio(bytes, mime, setAudioLevel);
      playbackRef.current = pb;
      updateStatus('speaking');
      await pb.done;
    };

    try {
      // 1. Gemini HD voice
      if (engine === 'gemini' && p.apiKey && Date.now() > geminiTtsPausedUntil.current) {
        try {
          // Send only the reply text: the TTS model reads any style instruction aloud
          const voice = force?.engine === 'gemini' ? force.voice : p.geminiVoice;
          const audio = await synthesizeSpeech(p.apiKey, clean, voice, controller.signal);
          await play(base64ToBytes(audio.data), audio.mimeType);
          afterSpeaking(session);
          return;
        } catch (e) {
          if (e instanceof GeminiError && e.kind === 'aborted') return;
          if (session !== sessionRef.current) return;
          console.warn('[Shaz] Gemini voice unavailable, using neural fallback', e);
          // Don't wait on a failing HD voice for every reply (free-tier quota is small)
          geminiTtsPausedUntil.current = Date.now() + 10 * 60 * 1000;
        }
      }

      // 2. Microsoft neural voice via the Electron main process
      const r = ipc();
      if (r) {
        try {
          const voice = force?.engine === 'edge' ? force.voice : p.edgeVoice;
          const b64: string | null = await r.invoke('synthesize-speech', {
            text: clean,
            voice,
            rate: p.voiceRate,
            pitch: p.voicePitch,
          });
          if (session !== sessionRef.current) return;
          if (b64) {
            await play(base64ToBytes(b64), 'audio/mpeg');
            afterSpeaking(session);
            return;
          }
        } catch (e) {
          console.warn('[Shaz] neural voice failed', e);
        }
      }

      // 3. Built-in system voice
      if (session !== sessionRef.current) return;
      await speakWithBrowser(clean, session);
      afterSpeaking(session);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      playbackRef.current = null;
    }
  }, [afterSpeaking, speakWithBrowser, tr, updateStatus]);

  /* ---------------- thinking ---------------- */

  const systemPrompt = async (): Promise<string> => {
    const now = new Date();
    const when = now.toLocaleString(live.current.language, { dateStyle: 'full', timeStyle: 'short' });
    let memory = '';
    try {
      const raw = await ipc()?.invoke('execute-tool', { name: 'get_memory', args: {} });
      if (raw && raw.trim().startsWith('{')) {
        const obj = JSON.parse(raw);
        memory = Object.entries(obj).map(([k, v]: any) => `${k}: ${v?.value ?? v}`).join('; ');
      }
    } catch { /* no memory yet */ }
    return live.current.language === 'tr-TR'
      ? [
          'Sen Shaz’sın: Windows bilgisayarda çalışan zeki, nazik, hafif esprili ve son derece yetkin bir kişisel asistan.',
          'Yanıtların sesli okunacak: kısa (çoğunlukla 1-2 cümle), doğal ve akıcı Türkçe konuş. Markdown, liste, emoji veya bağlantı kullanma.',
          'Kullanıcıya zaman zaman "efendim" diye hitap edebilirsin. Bilmediğin güncel bilgiler için uydurma; gerekirse web_search ile tarayıcıda aç.',
          'Bilgisayarda bir işlem istenirse (uygulama açma, arama, müzik, hatırlatma, not, dosya, kilit) ilgili aracı çağır ve sonucu tek cümleyle bildir.',
          'Kullanıcı ekrandaki bir butona tıklamanı, bir yere yazı yazmanı, kaydırmanı, bir kontrolü göstermenini veya masaüstünü kontrol etmeni isterse önce inspect_screen ile ekranı ve kontrolleri gör, sonra desktop_click / desktop_type / desktop_press / desktop_scroll / point_to / show_numbers araçlarını kullan.',
          'Video, fragman, klip veya şarkı istenirse play_youtube ile Shaz’ın içinde oynat; açık videoyu video_control ile yönet. Haber, gündem veya "bugün ne oldu" sorulursa show_news çağır.',
          'Kullanıcı kendisiyle ilgili kalıcı bir bilgi paylaşırsa remember aracıyla kaydet.',
          `Şu an: ${when}.`,
          memory ? `Kullanıcı hakkında bildiklerin: ${memory}.` : '',
        ].filter(Boolean).join('\n')
      : [
          'You are Shaz: a witty, polite and highly capable personal assistant running on a Windows PC.',
          'Your replies are spoken aloud: keep them short (usually 1-2 sentences) and natural. No markdown, lists, emoji or links.',
          'You may address the user as "sir". Do not invent current facts; use web_search to open the browser when needed.',
          'When asked to do something on the computer, call the matching tool and confirm in one sentence.',
          'When asked to click, type, scroll, highlight a button, or control the desktop UI, call inspect_screen first to see the screen and control coordinates, then use desktop_click / desktop_type / desktop_press / desktop_scroll / point_to / show_numbers.',
          'For videos, trailers or songs use play_youtube (plays inside Shaz) and video_control for the open video. For news use show_news.',
          'When the user shares a lasting personal fact, save it with remember.',
          `Now: ${when}.`,
          memory ? `What you know about the user: ${memory}.` : '',
        ].filter(Boolean).join('\n');
  };

  const pushHistory = (c: Content) => {
    historyRef.current = [...historyRef.current, c].slice(-GEMINI_CONFIG.HISTORY_TURNS);
    writeSession('shaz_history', historyRef.current);
  };

  const handleFailure = useCallback((e: any, session: number) => {
    if (session !== sessionRef.current) return;
    if (e instanceof GeminiError) {
      if (e.kind === 'aborted') return;
      showError(e.kind, e.message);
    } else {
      console.error('[Shaz]', e);
      showError('server', e?.message || (tr ? 'Beklenmeyen bir hata oluştu.' : 'Something went wrong.'));
    }
  }, [showError, tr]);

  /** Sends one user turn (text and/or media) and speaks the answer. */
  const runTurn = useCallback(async (parts: Part[], display: string, session: number, opts: { tools?: boolean } = {}) => {
    const key = live.current.apiKey;
    if (!key.trim()) {
      showError('key', tr ? 'Önce Ayarlar’dan Gemini API anahtarınızı girin.' : 'Add your Gemini API key in Settings first.');
      return;
    }
    clearError();
    setConversation(prev => [...prev, { role: 'user', content: display }]);
    updateStatus('processing');
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const system = await systemPrompt();
      const mcpTools: any[] = (await ipc()?.invoke('mcp-list-tools').catch(() => [])) || [];
      const mergedTools = mcpTools.length
        ? [{
            functionDeclarations: [
              ...TOOLS[0].functionDeclarations,
              ...mcpTools.map((mt: any) => ({
                name: mt.name,
                description: mt.description || mt.name,
                parameters: { type: 'OBJECT', properties: {} },
              })),
            ],
          }]
        : TOOLS;
      const userContent: Content = { role: 'user', parts };
      let loopContents: Content[] = [...historyRef.current, userContent];
      let reply = '';

      for (let step = 0; step < 8; step++) {
        const result = await generate({
          apiKey: key,
          contents: loopContents,
          system,
          tools: opts.tools === false ? undefined : mergedTools,
          signal: controller.signal,
        });
        if (session !== sessionRef.current) return;

        reply = result.text;
        if (!result.functionCalls.length) break;

        const outputs: { name: string; result: string; imageBase64?: string; needsConfirm?: boolean }[] = [];
        for (const call of result.functionCalls) {
          const out = await runTool(call.name, call.args, live.current.uiTools);
          outputs.push({ name: call.name, result: out.text, imageBase64: out.imageBase64, needsConfirm: out.needsConfirm });
          if (call.name !== 'inspect_screen') {
            setConversation(prev => [...prev, { role: 'system', content: out.text }]);
          }
          if (out.needsConfirm) {
            setPendingDesktopConfirm(out.text);
          }
        }
        if (session !== sessionRef.current) return;

        const confirmItem = outputs.find(o => o.needsConfirm);
        if (confirmItem) {
          reply = confirmItem.result;
          break;
        }

        playShazSound('success');

        const news = outputs.find(o => o.name === 'show_news');
        if (news && !outputs.some(o => INFO_TOOLS.has(o.name) || AGENT_TOOLS.has(o.name))) {
          reply = news.result;
          break;
        }

        const needsFollowUp =
          outputs.some(o => INFO_TOOLS.has(o.name) || AGENT_TOOLS.has(o.name)) ||
          (!reply && outputs.every(o => !o.result));

        if (!needsFollowUp) {
          if (!reply) reply = outputs.map(o => o.result).filter(Boolean).join(' ');
          break;
        }

        const responseParts: Part[] = outputs.map(o => ({
          functionResponse: { name: o.name, response: { result: o.result } },
        }));
        for (const o of outputs) {
          if (o.imageBase64) {
            responseParts.push({ inline_data: { mime_type: 'image/jpeg', data: o.imageBase64 } });
          }
        }
        loopContents = [
          ...loopContents,
          { role: 'model', parts: result.functionCalls.map(fc => ({ functionCall: fc })) },
          { role: 'user', parts: responseParts },
        ];
      }
      if (!reply) reply = tr ? 'İşlem tamamlandı.' : 'Done.';

      // Keep text-only history: small, and valid for every model
      const textParts = parts.filter(p => p.text);
      pushHistory({ role: 'user', parts: textParts.length ? textParts : [{ text: display }] });
      pushHistory({ role: 'model', parts: [{ text: reply }] });

      // Persist turn to local SQLite database so conversations survive restarts
      void ipc()?.invoke('db-append-message', { sessionId: 'main', source: 'main', role: 'user', content: display }).catch(() => {});
      void ipc()?.invoke('db-append-message', { sessionId: 'main', source: 'main', role: 'model', content: reply }).catch(() => {});

      reply = stripEmoji(reply);
      setConversation(prev => [...prev, { role: 'model', content: reply }]);
      setCurrentResponse(reply);
      if (abortRef.current === controller) abortRef.current = null;
      await speakText(reply, session);
    } catch (e) {
      handleFailure(e, session);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [clearError, handleFailure, showError, speakText, tr, updateStatus]);

  /** Runs a custom command: speaks its reply while its actions run. */
  const runRoutine = useCallback(async (r: Routine, display: string, session: number) => {
    clearError();
    setConversation(prev => [...prev, { role: 'user', content: display }]);
    const actions = (async () => {
      for (const a of r.actions) {
        if (!a.value?.trim() && a.type !== 'media') continue;
        const out = await runRoutineAction(a);
        if (out) setConversation(prev => [...prev, { role: 'system', content: out }]);
      }
      if (r.actions.length) playShazSound('success');
    })();
    const reply = stripEmoji(r.reply);
    pushHistory({ role: 'user', parts: [{ text: display }] });
    pushHistory({ role: 'model', parts: [{ text: reply || (r.actions.length ? '(İşlem yapıldı.)' : '(Tamam.)') }] });
    if (reply) {
      setConversation(prev => [...prev, { role: 'model', content: reply }]);
      setCurrentResponse(reply);
      await speakText(reply, session);
    }
    await actions;
    if (!reply) afterSpeaking(session);
  }, [afterSpeaking, clearError, speakText]);

  /* ---------------- listening ---------------- */

  const transcribe = async (wavBase64: string, signal: AbortSignal): Promise<string> => {
    const res = await generate({
      apiKey: live.current.apiKey,
      fast: true,
      signal,
      temperature: 0,
      maxOutputTokens: 400,
      deadlineMs: 15000,
      system: 'You are a speech-to-text engine. Transcribe the audio exactly as spoken, in the language spoken (usually Turkish, sometimes English). If the speaker says the assistant\'s name, spell it "Shaz". Output only the transcript text with normal punctuation. If there is no intelligible speech, output nothing.',
      contents: [{
        role: 'user',
        parts: [
          { text: 'Transcribe this recording.' },
          { inline_data: { mime_type: 'audio/wav', data: wavBase64 } },
        ],
      }],
    });
    return cleanTranscript(res.text);
  };

  /**
   * Background loop: strictly checks for the full wake phrase "Wake Up Shaz"
   * (never bare "Shaz" or random noise). Returns '' when not woken.
   */
  const detectWake = async (wavBase64: string, signal: AbortSignal): Promise<string> => {
    const res = await generate({
      apiKey: live.current.apiKey,
      fast: true,
      json: true,
      signal,
      temperature: 0,
      maxOutputTokens: 250,
      deadlineMs: 15000,
      system: 'You are a strict wake-phrase detector. The ONLY wake phrase is "Wake Up Shaz" (three words: "wake up" followed by "shaz" / "şaz"). Do NOT wake on "Shaz" alone, "Hey Shaz", "Merhaba Shaz", or any partial match. Return wake=true ONLY if a human speaker clearly and deliberately says "Wake Up Shaz". Return wake=false for background noise, music, TV/video dialogue, typing, coughing, unclear speech, or speech without "Wake Up Shaz". If you have any doubt, return wake=false. Never invent or insert "Wake Up Shaz" if it was not clearly spoken. Respond only with JSON: {"wake": boolean, "transcript": "the exact words spoken in their language, or empty if wake is false"}.',
      contents: [{
        role: 'user',
        parts: [
          { text: 'Check whether the speaker clearly says "Wake Up Shaz" in this recording:' },
          { inline_data: { mime_type: 'audio/wav', data: wavBase64 } },
        ],
      }],
    });
    try {
      const raw = res.text.trim().replace(/^```(?:json)?|```$/g, '').trim();
      const data = JSON.parse(raw);
      if (data?.wake !== true) return '';
      const heard = cleanTranscript(String(data.transcript || ''));
      // The model's yes must also contain the full "Wake Up Shaz" phrase
      return stripWakeWord(heard, true).woke ? heard : '';
    } catch {
      return '';
    }
  };

  /**
   * active   – the user tapped or pressed Alt+Space: chime, "Listening…", no wake word needed
   * followup – right after Shaz answered (hands-free mode): no chime, no wake word, short wait
   * passive  – background wake-word loop: silent, status stays idle, only "Wake Up Shaz …" is answered
   */
  const startListening = useCallback(async (mode: ListenMode = 'active') => {
    const p = live.current;
    const passive = mode === 'passive';
    if (!p.apiKey.trim()) {
      if (!passive) showError('key', tr ? 'Önce Ayarlar’dan Gemini API anahtarınızı girin.' : 'Add your Gemini API key in Settings first.');
      return;
    }
    if (p.isMuted) {
      if (!passive) flashNotice(tr ? 'Mikrofon kapalı' : 'Microphone is muted');
      return;
    }

    const session = haltAll();
    if (!passive) {
      clearError();
      setLiveTranscript('');
      updateStatus('listening');
      if (mode === 'active') playShazSound('start');
    }

    const backToWakeLoop = (delay = 0) => {
      if (statusRef.current === 'listening' || statusRef.current === 'processing') updateStatus('idle');
      if (!live.current.isAlwaysListening || live.current.isMuted) return;
      setTimeout(() => {
        if (session === sessionRef.current && statusRef.current === 'idle') startListeningRef.current('passive');
      }, delay);
    };

    const recorder = new MicRecorder();
    recorderRef.current = recorder;
    let result: RecordingEnd;
    try {
      result = await recorder.record({
        onLevel: (l) => { if (!passive && session === sessionRef.current) setAudioLevel(l); },
        endSilenceMs: passive ? 750 : mode === 'followup' ? 750 : 850,
        noSpeechTimeoutMs: passive ? 30000 : mode === 'followup' ? 5000 : 8000,
        maxDurationMs: passive ? 9000 : 25000,
        // "Wake Up Shaz" is a multi-word phrase; ignore brief clicks, coughs, and ambient hum
        ...(passive
          ? { minLevel: 0.020, startAfterMs: 160, minSpeechMs: 480 }
          : mode === 'followup'
            ? { minLevel: 0.018, startAfterMs: 140, minSpeechMs: 320 }
            : { startAfterMs: 100 }),
      });
    } catch (e: any) {
      if (session !== sessionRef.current) return;
      const denied = e?.name === 'NotAllowedError' || e?.name === 'SecurityError';
      const missing = e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError' || e?.name === 'DevicesNotFoundError';
      if ((passive || mode === 'followup') && !denied) { backToWakeLoop(4000); return; } // e.g. mic briefly busy/switching
      showError('mic', denied
        ? (tr ? 'Mikrofon izni verilmedi. Windows Ayarlar › Gizlilik › Mikrofon’dan izin verin.' : 'Microphone access was denied.')
        : missing
          ? (tr ? 'Mikrofon bulunamadı. Bir mikrofon bağlı olduğundan emin olun.' : 'No microphone found.')
          : (tr ? `Mikrofon açılamadı: ${e?.message || e}` : `Could not open the microphone: ${e?.message || e}`));
      return;
    } finally {
      if (recorderRef.current === recorder) recorderRef.current = null;
    }

    if (session !== sessionRef.current || result.reason === 'cancelled') return;
    setAudioLevel(0);

    if (result.reason !== 'speech') {
      if (mode === 'active' && !live.current.isAlwaysListening) {
        updateStatus('idle');
        flashNotice(tr ? 'Ses algılanmadı' : 'Didn’t catch that');
        return;
      }
      backToWakeLoop();
      return;
    }

    // A wake phrase is short; long background talk (TV, a call) is never sent anywhere
    if (passive && result.durationMs > 8500) { backToWakeLoop(); return; }

    if (!passive) {
      playShazSound('process');
      updateStatus('processing');
    }
    const controller = new AbortController();
    abortRef.current = controller;
    let text = '';
    try {
      text = passive
        ? await detectWake(result.wavBase64, controller.signal)
        : await transcribe(result.wavBase64, controller.signal);
      passiveFailures.current = 0;
    } catch (e) {
      if (session !== sessionRef.current) return;
      if ((passive || mode === 'followup') && !(e instanceof GeminiError && (e.kind === 'auth' || e.kind === 'region'))) {
        // Quiet retry with back-off instead of an error toast every few seconds
        passiveFailures.current += 1;
        backToWakeLoop(Math.min(60000, 3000 * passiveFailures.current));
        return;
      }
      handleFailure(e, session);
      return;
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
    if (session !== sessionRef.current) return;

    if (!text) {
      if (mode === 'active' && !live.current.isAlwaysListening) {
        updateStatus('idle');
        flashNotice(tr ? 'Anlaşılır bir konuşma algılanmadı' : 'No clear speech detected');
        return;
      }
      backToWakeLoop();
      return;
    }

    // Shaz hearing itself from the speakers: never treat that as a request
    if (Date.now() - lastSpoken.current.endedAt < 20000 && isOwnEcho(text, lastSpoken.current.text)) {
      console.warn('[Shaz] ignored own voice:', text);
      backToWakeLoop(400);
      return;
    }

    // In the background the phrase may also appear inside a sentence ("Tamam, wake up Shaz ...")
    const { woke, rest } = stripWakeWord(text, passive);
    if (passive) {
      if (!woke) { backToWakeLoop(); return; }
      // "Wake Up Shaz": bring Shaz up even if its window was closed to the tray
      focusAppWindow();
      playShazSound('wake');
    }

    if (isStopCommand(text)) { stopVoiceChat(); backToWakeLoop(400); return; }

    const request = woke ? rest : text;
    if (await tryLocalDesktopRef.current(request, text, session)) return;

    const routine = findRoutine(live.current.routines, woke ? rest : text, woke && !rest);
    if (routine) { await runRoutine(routine, text, session); return; }

    if (woke && !rest) {
      const reply = tr ? 'Buyurun efendim.' : 'Yes, sir?';
      pushHistory({ role: 'user', parts: [{ text }] });
      pushHistory({ role: 'model', parts: [{ text: reply }] });
      setConversation(prev => [...prev, { role: 'user', content: text }, { role: 'model', content: reply }]);
      setCurrentResponse(reply);
      await speakText(reply, session);
      return;
    }
    await runTurn([{ text: request }], text, session);
  }, [clearError, flashNotice, focusAppWindow, haltAll, handleFailure, runRoutine, runTurn, showError, speakText, stopVoiceChat, tr, updateStatus]);

  startListeningRef.current = startListening;
  const tryLocalDesktopRef = useRef<(raw: string, display: string, session: number) => Promise<boolean>>(async () => false);

  /** User tapped while listening: finish now and send what was said. */
  const stopListening = useCallback(() => {
    if (recorderRef.current) recorderRef.current.stopAndSend();
    else if (statusRef.current === 'listening') updateStatus('idle');
  }, [updateStatus]);

  /* ---------------- public actions ---------------- */

  const confirmDesktopAction = useCallback(async (allow: boolean) => {
    setPendingDesktopConfirm(null);
    const r = ipc();
    if (!r) return;
    const res = await r.invoke('desktop-confirm', { allow });
    const msg = res?.message || (allow ? (tr ? 'Onaylandı.' : 'Confirmed.') : (tr ? 'İptal edildi.' : 'Cancelled.'));
    setConversation(prev => [...prev, { role: 'model', content: msg }]);
    setCurrentResponse(msg);
    const session = sessionRef.current;
    await speakText(msg, session);
  }, [speakText, tr]);

  const tryLocalDesktopCommand = useCallback(async (raw: string, display: string, session: number): Promise<boolean> => {
    const r = ipc();
    if (!r) return false;
    const norm = raw.toLocaleLowerCase('tr-TR').replace(/[.,!?;:'"]/g, '').replace(/\s+/g, ' ').trim();

    if (pendingDesktopConfirm) {
      if (/^(onayla|evet|izin ver|tamam|devam|allow|yes|confirm|ok)$/.test(norm)) {
        setConversation(prev => [...prev, { role: 'user', content: display }]);
        await confirmDesktopAction(true);
        return true;
      }
      if (/^(iptal|hayır|hayir|vazgeç|vazgec|cancel|no|deny)$/.test(norm)) {
        setConversation(prev => [...prev, { role: 'user', content: display }]);
        await confirmDesktopAction(false);
        return true;
      }
    }

    let res: { ok?: boolean; message?: string; needsConfirm?: boolean; description?: string } | null = null;
    if (/^(numaraları göster|numaralari goster|numaraları aç|show numbers|show the numbers)$/.test(norm)) {
      res = await r.invoke('desktop-show-numbers');
    } else if (/^(numaraları gizle|numaralari gizle|numaraları kapat|hide numbers|hide the numbers)$/.test(norm)) {
      res = await r.invoke('desktop-hide-numbers');
    } else if (/^(aşağı kaydır|asagi kaydir|scroll down)$/.test(norm)) {
      res = await r.invoke('desktop-scroll', { direction: 'down', amount: 5 });
    } else if (/^(yukarı kaydır|yukari kaydir|scroll up)$/.test(norm)) {
      res = await r.invoke('desktop-scroll', { direction: 'up', amount: 5 });
    } else {
      const numMatch = /^(?:(\d{1,2})(?:'?[ea]| numaraya| numarayı| numarayi| numaralı)? tıkla|tıkla (\d{1,2})|click (?:number )?(\d{1,2}))$/.exec(norm);
      if (numMatch) {
        const num = Number(numMatch[1] || numMatch[2] || numMatch[3]);
        if (num >= 1 && num <= 48) {
          res = await r.invoke('desktop-click', { number: num });
        }
      }
    }

    if (!res) return false;
    setConversation(prev => [...prev, { role: 'user', content: display }]);
    if (res.needsConfirm) {
      setPendingDesktopConfirm(res.description || '');
      const msg = res.description || '';
      setConversation(prev => [...prev, { role: 'model', content: msg }]);
      setCurrentResponse(msg);
      await speakText(msg, session);
      return true;
    }
    const msg = res.message || '';
    if (msg) {
      playShazSound('success');
      setConversation(prev => [...prev, { role: 'model', content: msg }]);
      setCurrentResponse(msg);
      await speakText(msg, session);
    } else {
      afterSpeaking(session);
    }
    return true;
  }, [afterSpeaking, confirmDesktopAction, pendingDesktopConfirm, speakText]);
  tryLocalDesktopRef.current = tryLocalDesktopCommand;

  const sendTextMessage = useCallback(async (text: string) => {
    const t = text.trim();
    if (!t) return;
    if (isStopCommand(t)) { stopVoiceChat(); return; }
    const session = haltAll();
    const { woke, rest } = stripWakeWord(t);
    const req = woke && rest ? rest : t;
    if (await tryLocalDesktopCommand(req, t, session)) return;
    const routine = findRoutine(live.current.routines, woke ? rest : t, woke && !rest);
    if (routine) { await runRoutine(routine, t, session); return; }
    await runTurn([{ text: req }], t, session);
  }, [haltAll, runRoutine, runTurn, stopVoiceChat, tryLocalDesktopCommand]);

  const sendImageToGemini = useCallback(async (base64Image: string, promptText: string, display?: string) => {
    const session = haltAll();
    // Image questions only need a description, not computer actions: no tools keeps it fast
    await runTurn(
      [{ text: promptText || (tr ? 'Bu görüntüde ne var? Kısaca açıkla.' : 'What is in this image? Briefly explain.') }, { inline_data: { mime_type: 'image/jpeg', data: base64Image } }],
      display || '[[image]]',
      session,
      { tools: false },
    );
  }, [haltAll, runTurn, tr]);

  /** Speaks a text that did not come from the model (e.g. "read this story"). */
  const say = useCallback(async (text: string) => {
    const session = haltAll();
    const clean = stripEmoji(text);
    if (!clean) return;
    setCurrentResponse(clean);
    updateStatus('processing');
    await speakText(clean, session);
  }, [haltAll, speakText, updateStatus]);

  const previewVoice = useCallback(async (engine: VoiceEngine, voice: string) => {
    const session = haltAll();
    updateStatus('processing');
    const sample = tr ? 'Merhaba efendim, ben Shaz. Sizin için ne yapabilirim?' : 'Good evening, sir. I am Shaz. How may I help?';
    if (engine === 'gemini') geminiTtsPausedUntil.current = 0;
    await speakText(sample, session, { engine, voice });
  }, [haltAll, speakText, tr, updateStatus]);

  const checkConnection = useCallback(async (key: string): Promise<{ ok: boolean; message: string }> => {
    try {
      const model = await testConnection(key);
      geminiTtsPausedUntil.current = 0;
      return { ok: true, message: tr ? `Bağlantı başarılı · ${model}` : `Connected · ${model}` };
    } catch (e: any) {
      return { ok: false, message: e?.message || String(e) };
    }
  }, [tr]);

  const clearConversation = useCallback(() => {
    historyRef.current = [];
    writeSession('shaz_history', []);
    setConversation([]);
    setCurrentResponse('');
  }, []);

  const toggleMute = useCallback(() => {
    const next = !live.current.isMuted;
    live.current.isMuted = next;
    setIsMuted(next);
    if (next && (recorderRef.current || statusRef.current === 'listening')) {
      haltAll();
      updateStatus('idle');
    }
    if (!next && live.current.isAlwaysListening && statusRef.current === 'idle') {
      setTimeout(() => startListeningRef.current('passive'), 200);
    }
  }, [haltAll, updateStatus]);

  const toggleAlwaysListening = useCallback(() => {
    const next = !live.current.isAlwaysListening;
    live.current.isAlwaysListening = next;
    setIsAlwaysListening(next);
    localStorage.setItem('shaz_always_listening', String(next));
    if (next && statusRef.current === 'idle') setTimeout(() => startListeningRef.current('passive'), 200);
    if (!next && statusRef.current !== 'processing' && statusRef.current !== 'speaking' && (recorderRef.current || statusRef.current === 'listening')) {
      haltAll();
      updateStatus('idle');
    }
  }, [haltAll, updateStatus]);

  // Pre-warm model discovery when API key changes so the first turn is instant
  useEffect(() => {
    if (apiKey.trim()) warmModels(apiKey);
  }, [apiKey]);

  // Hydrate persistent SQLite conversation history on initial mount
  useEffect(() => {
    if (conversation.length > 0) return;
    void ipc()?.invoke('db-get-messages', { limit: 16, source: 'main' }).then((rows: any[]) => {
      if (!Array.isArray(rows) || !rows.length) return;
      const msgs: Message[] = rows
        .filter((r) => r.role === 'user' || r.role === 'model')
        .map((r) => ({ role: r.role, content: String(r.content || '') }));
      if (msgs.length) {
        setConversation(msgs);
        historyRef.current = msgs.map((m): Content => ({ role: m.role === 'model' ? 'model' : 'user', parts: [{ text: m.content }] })).slice(-GEMINI_CONFIG.HISTORY_TURNS);
      }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Gemini Live Full-Duplex WebSocket Voice Mode
  const stopLiveSession = useCallback(() => {
    if (liveSessionRef.current) {
      liveSessionRef.current.close();
      liveSessionRef.current = null;
    }
    setIsLiveMode(false);
    setAudioLevel(0);
    if (statusRef.current !== 'error') updateStatus('idle');
  }, [updateStatus]);

  const startLiveSession = useCallback(async () => {
    const key = live.current.apiKey.trim();
    if (!key) {
      showError('key', tr ? 'Önce Ayarlar’dan Gemini API anahtarınızı girin.' : 'Add your Gemini API key in Settings first.');
      return;
    }
    haltAll();
    localWakeRef.current?.stop();
    clearError();
    setIsLiveMode(true);
    updateStatus('processing');

    try {
      const sys = await systemPrompt();
      const liveSession = new GeminiLiveSession({
        apiKey: key,
        systemInstruction: sys,
        voiceName: live.current.geminiVoice || 'Charon',
        tools: TOOLS,
        callbacks: {
          onStateChange: (st) => {
            if (st === 'connecting') updateStatus('processing');
            else if (st === 'connected' || st === 'listening') updateStatus('listening');
            else if (st === 'speaking') updateStatus('speaking');
            else if (st === 'closed') {
              liveSessionRef.current = null;
              setIsLiveMode(false);
              setAudioLevel(0);
              updateStatus('idle');
            }
          },
          onUserTranscript: (text) => setLiveTranscript(text),
          onModelTranscript: (text, isFinal) => {
            setCurrentResponse(text);
            if (isFinal && text.trim()) {
              setConversation((prev) => [...prev, { role: 'model', content: text.trim() }]);
              void ipc()?.invoke('db-append-message', { sessionId: 'live', source: 'main', role: 'model', content: text.trim() }).catch(() => {});
            }
          },
          onAudioLevel: (lvl) => setAudioLevel(lvl),
          onToolCall: async (calls) => {
            const results = [];
            for (const c of calls) {
              const out = await runTool(c.name, c.args, live.current.uiTools);
              setConversation((prev) => [...prev, { role: 'system', content: out.text }]);
              results.push({ id: c.id, name: c.name, response: { result: out.text } });
            }
            playShazSound('success');
            return results;
          },
          onError: (msg) => {
            flashNotice(msg);
          },
        },
      });
      liveSessionRef.current = liveSession;
      await liveSession.connect();
      playShazSound('wake');
      flashNotice(tr ? 'Canlı Ses (Gemini Live) bağlı' : 'Gemini Live connected');
    } catch (e: any) {
      liveSessionRef.current?.close();
      liveSessionRef.current = null;
      setIsLiveMode(false);
      flashNotice(tr ? 'Canlı ses kurulamadı, standart moda geçiliyor.' : 'Live voice unavailable, using standard voice.');
      startListeningRef.current('active');
    }
  }, [clearError, flashNotice, haltAll, showError, tr, updateStatus]);

  const toggleLiveMode = useCallback(() => {
    if (isLiveMode || liveSessionRef.current?.isActive()) {
      stopLiveSession();
    } else {
      void startLiveSession();
    }
  }, [isLiveMode, startLiveSession, stopLiveSession]);

  // Local wake-word engine: runs on-device without consuming cloud API quota while idle
  useEffect(() => {
    if (!isAlwaysListening || !apiKey.trim() || isMuted || isLiveMode) {
      localWakeRef.current?.stop();
      return;
    }

    if (isLocalSpeechRecognitionSupported() && !localWakeUnavailable.current) {
      if (!localWakeRef.current) {
        localWakeRef.current = new LocalWakeWordEngine({
          language,
          onWake: (hit) => {
            if (statusRef.current !== 'idle') return;
            localWakeRef.current?.stop();
            playShazSound('wake');
            focusAppWindow();
            if (hit.command) {
              void sendTextMessage(hit.command);
            } else {
              startListeningRef.current('active');
            }
          },
          onUnavailable: () => {
            localWakeUnavailable.current = true;
            if (statusRef.current === 'idle' && !recorderRef.current && live.current.isAlwaysListening && !live.current.isMuted) {
              startListeningRef.current('passive');
            }
          },
        });
      }
      localWakeRef.current.updateConfig(language);
      if (status === 'idle') {
        const started = localWakeRef.current.start();
        if (started) return;
      } else {
        localWakeRef.current.stop();
        return;
      }
    }

    // Fallback to acoustic passive loop only if local SpeechRecognition is unavailable
    const t = setTimeout(() => {
      if (statusRef.current === 'idle' && !recorderRef.current) startListeningRef.current('passive');
    }, 800);
    return () => clearTimeout(t);
  }, [apiKey, focusAppWindow, isAlwaysListening, isLiveMode, isMuted, language, sendTextMessage, status]);

  // Recover automatically when an audio device is reconnected or internet returns
  useEffect(() => {
    const onDeviceChange = () => {
      if (statusRef.current === 'error' && errorKindRef.current === 'mic') {
        clearError();
        updateStatus('idle');
        if (live.current.isAlwaysListening && !live.current.isMuted && live.current.apiKey.trim()) {
          setTimeout(() => {
            if (statusRef.current === 'idle' && !recorderRef.current) startListeningRef.current('passive');
          }, 500);
        }
      }
    };
    const onOnline = () => {
      if (statusRef.current === 'error' && (errorKindRef.current === 'network' || errorKindRef.current === 'timeout')) {
        clearError();
        updateStatus('idle');
        if (live.current.isAlwaysListening && !live.current.isMuted && live.current.apiKey.trim()) {
          setTimeout(() => {
            if (statusRef.current === 'idle' && !recorderRef.current) startListeningRef.current('passive');
          }, 500);
        }
      }
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);
    window.addEventListener('online', onOnline);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
      window.removeEventListener('online', onOnline);
    };
  }, [clearError, updateStatus]);

  // Keep the visible chat for the whole session, like the model's memory
  useEffect(() => { writeSession('shaz_conversation', conversation.slice(-400)); }, [conversation]);

  // Clean up the microphone, live session, wake engine, and audio when the app unmounts
  useEffect(() => () => {
    localWakeRef.current?.stop();
    liveSessionRef.current?.close();
    haltAll();
    void ipc()?.invoke('audio-unduck', true).catch(() => {});
  }, [haltAll]);

  return {
    status,
    audioLevel,
    conversation,
    currentResponse,
    liveTranscript,
    errorMessage,
    errorKind,
    notice,
    pendingDesktopConfirm,
    confirmDesktopAction,
    isMuted,
    isLiveMode,
    toggleLiveMode,
    stopLiveSession,
    isAlwaysListening,
    toggleAlwaysListening,
    voicePitch,
    setVoicePitch,
    voiceRate,
    setVoiceRate,
    voiceEngine,
    setVoiceEngine,
    geminiVoice,
    setGeminiVoice,
    edgeVoice,
    setEdgeVoice,
    previewVoice,
    checkConnection,
    clearConversation,
    clearError,
    toggleMute,
    startListening,
    stopListening,
    stopVoiceChat,
    sendTextMessage,
    sendImageToGemini,
    playShazSound,
    focusAppWindow,
    say,
  };
}
