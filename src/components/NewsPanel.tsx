import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { NEWS_CATEGORIES, categoryLabel, timeAgo, type NewsBrief, type NewsCategory, type NewsStory } from '../lib/news';

interface Props {
  brief: NewsBrief | null;
  loading: boolean;
  error: string;
  category: NewsCategory | 'all';
  onCategory: (c: NewsCategory | 'all') => void;
  selected: number;
  onSelect: (i: number) => void;
  onRefresh: () => void;
  onClose: () => void;
  onRead: (story: NewsStory) => void;
  onOpenLink: (url: string) => void;
  tr: boolean;
}

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

export function storiesFor(brief: NewsBrief | null, category: NewsCategory | 'all'): NewsStory[] {
  if (!brief) return [];
  return category === 'all' ? brief.stories : brief.stories.filter(s => s.category === category);
}

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** "Today's top stories": story cards plus a side-by-side look at how outlets cover each one. */
export function NewsPanel({ brief, loading, error, category, onCategory, selected, onSelect, onRefresh, onClose, onRead, onOpenLink, tr }: Props) {
  const now = useClock();
  const stories = useMemo(() => storiesFor(brief, category), [brief, category]);
  const story = stories[Math.min(selected, Math.max(0, stories.length - 1))];
  const listRef = useRef<HTMLDivElement | null>(null);

  // Keep the selected card in view when it changes by voice or gesture
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${selected}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selected, category]);

  const counts = useMemo(() => {
    const m: Record<string, number> = { all: brief?.stories.length || 0 };
    brief?.stories.forEach(s => { m[s.category] = (m[s.category] || 0) + 1; });
    return m;
  }, [brief]);

  const locale = tr ? 'tr-TR' : 'en-US';
  const sourceCount = brief ? new Set(brief.items.map(i => i.source)).size : 0;

  return (
    <motion.div
      className="news-panel"
      role="dialog"
      aria-label={tr ? 'Günün önemli haberleri' : 'Top stories'}
      initial={{ opacity: 0, scale: 0.97, y: 16 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.98, y: 10 }}
      transition={{ type: 'spring', bounce: 0.1, duration: 0.5 }}
    >
      <header className="np-header">
        <div className="np-heading">
          <span className="np-eyebrow">{now.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
          <h2 className="np-title">{tr ? 'Günün Önemli Haberleri' : 'Today’s Top Stories'}</h2>
        </div>
        <div className="np-header-side">
          <span className="np-clock">{now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</span>
          <button className="vp-btn" onClick={onRefresh} disabled={loading} aria-label={tr ? 'Yenile' : 'Refresh'} title={tr ? 'Yenile' : 'Refresh'}>
            <svg width="14" height="14" viewBox="0 0 24 24" {...stroke} className={loading ? 'spin' : ''}><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></svg>
          </button>
          <button className="vp-btn close" onClick={onClose} aria-label={tr ? 'Kapat' : 'Close'} title={tr ? 'Kapat' : 'Close'}>
            <svg width="11" height="11" viewBox="0 0 24 24" {...stroke} strokeWidth={2.6}><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      </header>

      <div className="np-tabs" role="tablist">
        {NEWS_CATEGORIES.filter(c => c.id === 'all' || counts[c.id]).map(c => (
          <button
            key={c.id}
            role="tab"
            aria-selected={category === c.id}
            className={`np-tab ${category === c.id ? 'on' : ''}`}
            onClick={() => onCategory(c.id)}
          >
            {category === c.id && <motion.span layoutId="np-tab-thumb" className="np-tab-thumb" transition={{ type: 'spring', bounce: 0, duration: 0.3 }} />}
            <span className="np-tab-label">{tr ? c.tr : c.en}</span>
            {!!counts[c.id] && <span className="np-tab-count">{counts[c.id]}</span>}
          </button>
        ))}
      </div>

      <div className="np-body">
        {loading && !brief && (
          <div className="np-state">
            <div className="np-spinner" />
            <strong>{tr ? 'Kaynaklar taranıyor…' : 'Reading the sources…'}</strong>
            <span>{tr ? 'BBC Türkçe, AA, TRT Haber, NTV, Sözcü, Cumhuriyet ve diğerlerinden başlıklar toplanıp karşılaştırılıyor.' : 'Collecting and comparing headlines from Turkish outlets.'}</span>
          </div>
        )}
        {!loading && error && !brief && (
          <div className="np-state">
            <strong>{tr ? 'Haberler alınamadı' : 'Couldn’t load the news'}</strong>
            <span>{error}</span>
            <button className="btn btn-plain" onClick={onRefresh}>{tr ? 'Tekrar Dene' : 'Try Again'}</button>
          </div>
        )}

        {brief && (
          <>
            <div className="np-list" ref={listRef}>
              {stories.map((s, i) => (
                <button
                  key={s.id}
                  data-idx={i}
                  className={`np-card ${story?.id === s.id ? 'selected' : ''}`}
                  onClick={() => onSelect(i)}
                >
                  {s.image
                    ? <img className="np-card-img" src={s.image} alt="" loading="lazy" onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                    : <span className="np-card-img placeholder" aria-hidden="true">{s.headline.slice(0, 1)}</span>}
                  <span className="np-card-text">
                    <span className="np-card-meta">
                      <span className={`np-cat ${s.category}`}>{categoryLabel(s.category, tr)}</span>
                      <span>{timeAgo(s.date, tr)}</span>
                      {s.sources.length > 1 && <span>· {tr ? `${s.sources.length} kaynak` : `${s.sources.length} sources`}</span>}
                    </span>
                    <span className="np-card-title">{s.headline}</span>
                    {s.summary && <span className="np-card-summary">{s.summary}</span>}
                  </span>
                </button>
              ))}
              {!stories.length && <div className="np-empty">{tr ? 'Bu kategoride haber yok.' : 'No stories in this category.'}</div>}
            </div>

            <AnimatePresence mode="wait">
              {story && (
                <motion.section
                  key={story.id}
                  className="np-detail"
                  initial={{ opacity: 0, x: 12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -8 }}
                  transition={{ duration: 0.22 }}
                >
                  <span className={`np-cat ${story.category}`}>{categoryLabel(story.category, tr)}</span>
                  <h3 className="np-detail-title">{story.headline}</h3>
                  {story.summary && <p className="np-detail-summary">{story.summary}</p>}
                  <button className="np-read" onClick={() => onRead(story)}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.6v14.8a1 1 0 0 0 1.5.9l12-7.4a1 1 0 0 0 0-1.8l-12-7.4A1 1 0 0 0 7 4.6z" /></svg>
                    {tr ? 'Sesli oku' : 'Read aloud'}
                  </button>

                  <div className="np-compare">
                    <div className="np-compare-title">{tr ? 'Kaynak Karşılaştırması' : 'Source Comparison'}</div>
                    {story.comparison
                      ? <p className="np-compare-text">{story.comparison}</p>
                      : <p className="np-compare-text muted">{tr ? 'Bu haberi şu an yalnızca bir kaynak veriyor.' : 'Only one outlet is covering this right now.'}</p>}
                    <ul className="np-sources">
                      {story.sources.map(src => (
                        <li key={src.name + src.link}>
                          <button className="np-source" onClick={() => src.link && onOpenLink(src.link)} title={src.link}>
                            <span className="np-source-name">{src.name}</span>
                            <span className="np-source-headline">{src.headline}</span>
                            {src.angle && <span className="np-source-angle">{src.angle}</span>}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                </motion.section>
              )}
            </AnimatePresence>
          </>
        )}
      </div>

      {brief && (
        <footer className="np-footer">
          <span className="np-footer-note">
            {brief.ai
              ? (tr ? `${sourceCount} kaynaktan ${brief.items.length} başlık · Gemini ile gruplandı` : `${brief.items.length} headlines from ${sourceCount} outlets · grouped by Gemini`)
              : (tr ? `${sourceCount} kaynaktan son başlıklar` : `Latest headlines from ${sourceCount} outlets`)}
            {brief.failed.length > 0 && ` · ${tr ? 'ulaşılamadı' : 'unreachable'}: ${brief.failed.join(', ')}`}
          </span>
          <span className="np-footer-note">{tr ? 'İpucu: elinizle imleci gezdirin, parmaklarınızı kapatınca tıklanır · hızlı kaydırma: sonraki haber' : 'Tip: move the pointer with your hand, close your fingers to click · fast swipe: next story'}</span>
        </footer>
      )}
    </motion.div>
  );
}

/** Scrolling headline ticker (bottom of the stage), like a news channel crawl. */
export function NewsTicker({ brief, tr }: { brief: NewsBrief | null; tr: boolean }) {
  if (!brief?.items.length) return null;
  const items = brief.items.slice(0, 24);
  const row = (
    <>
      {items.map((i, n) => (
        <span key={n} className="ticker-item"><strong>{i.source}</strong>{i.title}</span>
      ))}
    </>
  );
  return (
    <div className="news-ticker" aria-label={tr ? 'Son dakika başlıkları' : 'Latest headlines'}>
      <span className="ticker-label">{tr ? 'Son Dakika' : 'Latest'}</span>
      <div className="ticker-track">
        <div className="ticker-run" style={{ animationDuration: `${Math.max(60, items.length * 7)}s` }}>
          {row}
          <span aria-hidden="true" style={{ display: 'contents' }}>{row}</span>
        </div>
      </div>
    </div>
  );
}
