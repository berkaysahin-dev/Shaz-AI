// Daily news briefing: headlines from several Turkish outlets (fetched by the main
// process), grouped into stories by Gemini, with how each outlet frames each story.
import { generate } from './gemini';

export interface NewsItem {
  source: string;
  title: string;
  link: string;
  date: number;
  summary: string;
  image: string;
}

export type NewsCategory = 'gundem' | 'ekonomi' | 'dunya' | 'spor' | 'teknoloji' | 'kultur';

export const NEWS_CATEGORIES: { id: NewsCategory | 'all'; tr: string; en: string }[] = [
  { id: 'all', tr: 'Tümü', en: 'All' },
  { id: 'gundem', tr: 'Gündem', en: 'Top' },
  { id: 'ekonomi', tr: 'Ekonomi', en: 'Business' },
  { id: 'dunya', tr: 'Dünya', en: 'World' },
  { id: 'spor', tr: 'Spor', en: 'Sports' },
  { id: 'teknoloji', tr: 'Teknoloji', en: 'Tech' },
  { id: 'kultur', tr: 'Kültür', en: 'Culture' },
];

export interface StorySource {
  name: string;
  headline: string;
  link: string;
  angle: string;
}

export interface NewsStory {
  id: string;
  category: NewsCategory;
  headline: string;
  summary: string;
  importance: number;
  image: string;
  date: number;
  sources: StorySource[];
  comparison: string;
}

export interface NewsBrief {
  stories: NewsStory[];
  spoken: string;
  items: NewsItem[];
  failed: string[];
  fetchedAt: number;
  ai: boolean;
}

const ipc = (): any | null => {
  try { return (window as any).require?.('electron')?.ipcRenderer ?? null; } catch { return null; }
};

const CATEGORY_IDS = new Set<NewsCategory>(['gundem', 'ekonomi', 'dunya', 'spor', 'teknoloji', 'kultur']);

let cache: { brief: NewsBrief; at: number } | null = null;
const CACHE_MS = 15 * 60 * 1000;

export function cachedBrief(): NewsBrief | null {
  return cache && Date.now() - cache.at < CACHE_MS ? cache.brief : null;
}

export async function fetchHeadlines(): Promise<{ items: NewsItem[]; failed: string[] }> {
  const r = ipc();
  if (!r) throw new Error('Haberler yalnızca masaüstü uygulamasında alınabilir.');
  const res = await r.invoke('news-fetch');
  if (!res?.ok) throw new Error(res?.error || 'Haber kaynaklarına ulaşılamadı.');
  return { items: res.items as NewsItem[], failed: res.failed as string[] };
}

/** Without a key (or if Gemini fails) every headline is its own story, newest first. */
function plainStories(items: NewsItem[]): NewsStory[] {
  return items.slice(0, 24).map((i, n) => ({
    id: `s${n}`,
    category: 'gundem',
    headline: i.title,
    summary: i.summary,
    importance: 3,
    image: i.image,
    date: i.date,
    sources: [{ name: i.source, headline: i.title, link: i.link, angle: '' }],
    comparison: '',
  }));
}

function plainSpoken(items: NewsItem[]): string {
  const top = items.slice(0, 4).map(i => i.title.replace(/[.!?]+$/, '')).join('. ');
  return top ? `Son başlıklar: ${top}.` : 'Şu an yeni bir haber bulamadım.';
}

export async function loadNewsBrief(apiKey: string, opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<NewsBrief> {
  if (!opts.force) {
    const c = cachedBrief();
    if (c) return c;
  }
  const { items, failed } = await fetchHeadlines();
  if (!items.length) throw new Error('Haber kaynaklarından başlık alınamadı.');

  let brief: NewsBrief = { stories: plainStories(items), spoken: plainSpoken(items), items, failed, fetchedAt: Date.now(), ai: false };

  if (apiKey.trim()) {
    try {
      brief = { ...(await groupWithGemini(apiKey, items, opts.signal)), items, failed, fetchedAt: Date.now(), ai: true };
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      console.warn('[News] Gemini grouping failed, showing plain headlines', e);
    }
  }
  cache = { brief, at: Date.now() };
  return brief;
}

async function groupWithGemini(apiKey: string, items: NewsItem[], signal?: AbortSignal): Promise<{ stories: NewsStory[]; spoken: string }> {
  const list = items.slice(0, 110).map((i, n) =>
    `[${n}] ${i.source} | ${i.title}${i.summary && i.summary !== i.title ? ` — ${i.summary.slice(0, 150)}` : ''}`,
  ).join('\n');

  const system = [
    'Sen tarafsız bir haber editörüsün. Sana birden çok Türk haber kaynağından son başlıklar veriliyor; her satır "[numara] Kaynak | Başlık — özet" biçiminde.',
    'Görevin: aynı olayı anlatan başlıkları tek bir hikâyede birleştirmek ve günün en önemli 8-12 hikâyesini seçmek.',
    'Önemi belirlerken kaç kaynağın haberi verdiğini ve toplumu ne kadar etkilediğini dikkate al. Magazin ve tekil yerel olayları ancak çok önemliyse seç.',
    'Her hikâye için kaynakların olayı nasıl çerçevelediğini karşılaştır: vurgu, ton, kelime seçimi, verdikleri ya da atladıkları ayrıntılar. Tek kaynaklı hikâyede karşılaştırma alanını boş bırak.',
    'Taraf tutma, yorum katma; yalnızca başlık ve özetlerde gördüğünü yaz. Uydurma bilgi ekleme.',
    'Kategori yalnızca şunlardan biri olabilir: gundem, ekonomi, dunya, spor, teknoloji, kultur.',
    'spoken alanı: Shaz adlı sesli asistanın okuyacağı, en önemli 4-5 hikâyeyi anlatan, akıcı ve doğal Türkçe 4-6 cümlelik bir özet. "Günün öne çıkan haberleri şöyle efendim" gibi doğal bir girişle başla. Kaynak adı, liste, emoji veya markdown kullanma.',
    'Yalnızca şu JSON biçiminde yanıt ver:',
    '{"stories":[{"category":"gundem","headline":"kısa ve net Türkçe başlık","summary":"1-2 cümlelik tarafsız özet","importance":1-5,"items":[numaralar],"angles":{"numara":"bu kaynağın çerçevesi, en fazla 1 cümle"},"comparison":"kaynaklar arasındaki fark, 1-2 cümle"}],"spoken":"..."}',
  ].join('\n');

  const res = await generate({
    apiKey,
    system,
    json: true,
    temperature: 0.3,
    maxOutputTokens: 6000,
    deadlineMs: 55000,
    requestTimeoutMs: 40000,
    signal,
    contents: [{ role: 'user', parts: [{ text: `Başlıklar:\n${list}` }] }],
  });

  const raw = res.text.trim().replace(/^```(?:json)?|```$/g, '').trim();
  const data = JSON.parse(raw);
  const stories: NewsStory[] = [];
  for (const [n, s] of (Array.isArray(data?.stories) ? data.stories : []).entries()) {
    const idx: number[] = (Array.isArray(s?.items) ? s.items : [])
      .map((v: any) => Number(v))
      .filter((v: number) => Number.isInteger(v) && v >= 0 && v < items.length);
    const uniq = [...new Set(idx)];
    if (!uniq.length || !s?.headline) continue;
    const members = uniq.map(i => items[i]);
    const angles = s.angles && typeof s.angles === 'object' ? s.angles : {};
    // One row per outlet, even if it ran the story twice
    const seen = new Set<string>();
    const sources: StorySource[] = [];
    uniq.forEach(i => {
      const it = items[i];
      if (seen.has(it.source)) return;
      seen.add(it.source);
      sources.push({ name: it.source, headline: it.title, link: it.link, angle: String(angles[String(i)] || '').trim() });
    });
    stories.push({
      id: `s${n}`,
      category: CATEGORY_IDS.has(s.category) ? s.category : 'gundem',
      headline: String(s.headline).trim(),
      summary: String(s.summary || members[0].summary || '').trim(),
      importance: Math.max(1, Math.min(5, Number(s.importance) || 3)),
      image: members.find(m => m.image)?.image || '',
      date: Math.max(...members.map(m => m.date || 0)),
      sources,
      comparison: sources.length > 1 ? String(s.comparison || '').trim() : '',
    });
  }
  if (!stories.length) throw new Error('empty grouping');
  stories.sort((a, b) => b.importance - a.importance || b.sources.length - a.sources.length || b.date - a.date);
  return { stories, spoken: String(data.spoken || '').trim() || plainSpoken(items) };
}

export function categoryLabel(id: NewsCategory | 'all', tr: boolean): string {
  const c = NEWS_CATEGORIES.find(x => x.id === id);
  return c ? (tr ? c.tr : c.en) : id;
}

export function timeAgo(ts: number, tr: boolean): string {
  if (!ts) return '';
  const min = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (min < 1) return tr ? 'şimdi' : 'now';
  if (min < 60) return tr ? `${min} dk önce` : `${min}m ago`;
  const h = Math.round(min / 60);
  if (h < 24) return tr ? `${h} sa önce` : `${h}h ago`;
  return new Date(ts).toLocaleDateString(tr ? 'tr-TR' : 'en-US', { day: 'numeric', month: 'short' });
}
