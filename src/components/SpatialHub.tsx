import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { HandStore } from '../hooks/useHandGestures';
import { useHandState } from '../hooks/useHandGestures';

export type WheelMenu = 'root' | 'apps' | 'workspaces' | 'media' | 'tools';

export interface QuickFileItem {
  name: string;
  folder: string;
  ext: string;
  path: string;
  size: number;
  mtimeMs: number;
}

const wheelSpring = { type: 'spring', bounce: 0, duration: 0.32 } as const;

const svg = (size = 18) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
});

const Glyph = {
  mic: () => <svg {...svg(18)}><rect x="9" y="2.5" width="6" height="12" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>,
  stop: () => <svg width={13} height={13} viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><rect width="12" height="12" rx="3" /></svg>,
  apps: () => <svg {...svg(18)}><rect x="3.5" y="3.5" width="7" height="7" rx="2" /><rect x="13.5" y="3.5" width="7" height="7" rx="2" /><rect x="3.5" y="13.5" width="7" height="7" rx="2" /><rect x="13.5" y="13.5" width="7" height="7" rx="2" /></svg>,
  folder: () => <svg {...svg(18)}><path d="M3 6.5A2 2 0 0 1 5 4.5h4.2l2 2H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>,
  music: () => <svg {...svg(18)}><path d="M9 18V5l11-2v13" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="16" r="2.5" /></svg>,
  display: () => <svg {...svg(18)}><rect x="2.5" y="4" width="19" height="13" rx="2" /><path d="M8.5 20.5h7M12 17v3.5" /></svg>,
  news: () => <svg {...svg(18)}><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h10A1.5 1.5 0 0 1 17 5.5V18a2 2 0 0 0 2 2H6a2 2 0 0 1-2-2z" /><path d="M7.5 8h6M7.5 11.5h6M7.5 15h4" /></svg>,
  mirror: () => <svg {...svg(18)}><rect x="3" y="4" width="18" height="16" rx="3.5" /><circle cx="12" cy="10.5" r="2.6" /><path d="M7.5 20a4.8 4.8 0 0 1 9 0" /></svg>,
  sliders: () => <svg {...svg(18)}><path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="17" cy="17" r="2" /></svg>,
  globe: () => <svg {...svg(18)}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></svg>,
  code: () => <svg {...svg(18)}><path d="M16 18l6-6-6-6M8 6l-6 6 6 6" /></svg>,
  terminal: () => <svg {...svg(18)}><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="M7.5 9.5l3 2.5-3 2.5M12.5 14.5h4" /></svg>,
  note: () => <svg {...svg(18)}><rect x="4.5" y="3" width="15" height="18" rx="2.5" /><path d="M8.5 8h7M8.5 12h7M8.5 16h4" /></svg>,
  calc: () => <svg {...svg(18)}><rect x="5" y="3" width="14" height="18" rx="2.5" /><path d="M8.5 7.5h7M9 12h.01M12 12h.01M15 12h.01M9 16h.01M12 16h.01M15 16h.01" /></svg>,
  playPause: () => <svg width={18} height={18} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 6v12l8-6-8-6z" /><rect x="14" y="6" width="2.5" height="12" rx="1" /><rect x="18.5" y="6" width="2.5" height="12" rx="1" /></svg>,
  next: () => <svg width={17} height={17} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 6v12l8.5-6L4 6zm9.5 0v12l8.5-6-8.5-6z" /></svg>,
  prev: () => <svg width={17} height={17} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20 6v12l-8.5-6L20 6zm-9.5 0v12L2 12l8.5-6z" /></svg>,
  volUp: () => <svg {...svg(18)}><path d="M3 9.5h3l4.5-4v13l-4.5-4H3z" /><path d="M14 10a3 3 0 0 1 0 4M17 7.5a7 7 0 0 1 0 9" /></svg>,
  volDown: () => <svg {...svg(18)}><path d="M4 9.5h3l4.5-4v13l-4.5-4H4z" /><path d="M15 10a3 3 0 0 1 0 4" /></svg>,
  mute: () => <svg {...svg(18)}><path d="M3 9.5h3l4.5-4v13l-4.5-4H3zM16 9.5l5 5M21 9.5l-5 5" /></svg>,
  camera: () => <svg {...svg(18)}><path d="M3.5 8.5a2 2 0 0 1 2-2h2l1.5-2h6l1.5 2h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" /><circle cx="12" cy="13" r="3.5" /></svg>,
  bubble: () => <svg {...svg(18)}><path d="M12 4c4.7 0 8.5 3 8.5 6.8s-3.8 6.7-8.5 6.7c-.9 0-1.8-.1-2.6-.3L5 19.5l1-3.4C4.4 14.9 3.5 13 3.5 10.8 3.5 7 7.3 4 12 4z" /></svg>,
  bolt: () => <svg width={16} height={16} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 2 4.8 13.2a.6.6 0 0 0 .5 1H11l-1.2 7.4c-.1.6.6.9 1 .4l8.6-11.2a.6.6 0 0 0-.5-1H13l1.5-7.3c.1-.6-.6-.9-1-.5z" /></svg>,
  gear: () => <svg {...svg(18)}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>,
  lock: () => <svg {...svg(18)}><rect x="5" y="11" width="14" height="10" rx="2.5" /><path d="M8 11V7.5a4 4 0 0 1 8 0V11" /></svg>,
  wheel: () => <svg {...svg(16)}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3" /><path d="M12 3v6M12 15v6M3 12h6M15 12h6" /></svg>,
  close: () => <svg {...svg(14)} strokeWidth={2.3}><path d="M6 6l12 12M18 6L6 18" /></svg>,
  refresh: () => <svg {...svg(14)}><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></svg>,
  back: () => <svg {...svg(16)} strokeWidth={2.2}><path d="M15 18l-6-6 6-6" /></svg>,
  hand: () => <svg {...svg(14)}><path d="M8 13V5.8a1.4 1.4 0 0 1 2.8 0V11M10.8 10.5V4.4a1.4 1.4 0 0 1 2.8 0v6.1M13.6 10.5V5.6a1.4 1.4 0 0 1 2.8 0v6.6M16.4 9.2a1.4 1.4 0 0 1 2.8 0V14a7 7 0 0 1-7 7h-.5a6.5 6.5 0 0 1-5.2-2.6l-2.4-3.3a1.45 1.45 0 0 1 2.3-1.75L8 15" /></svg>,
  cursor: () => <svg {...svg(16)}><path d="M5 3l13 7-6 2-2 6-5-15z" /></svg>,
  layers: () => <svg {...svg(18)}><polygon points="12 2 2 7 12 12 22 7 12 2" /><polyline points="2 12 12 17 22 12" /><polyline points="2 17 12 22 22 17" /></svg>,
  tile: () => <svg {...svg(18)}><rect x="3" y="4" width="18" height="16" rx="2" /><line x1="12" y1="4" x2="12" y2="20" /></svg>,
  target: () => <svg {...svg(15)}><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="2.5" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></svg>,
  skeleton: () => <svg {...svg(15)}><circle cx="12" cy="12" r="2" /><path d="M12 10V4M12 14v5M10 12H5M14 12h5" /></svg>,
};

interface WheelNode {
  id: string;
  label: string;
  icon: React.ReactNode;
  active?: boolean;
  tone?: 'blue' | 'orange' | 'red' | 'green';
}

export function SpatialWheel({
  open,
  menu,
  store,
  onMenu,
  onAction,
  onClose,
  mirrorMode,
  osAirMouse,
  isLiveMode,
  isListening,
  tr,
}: {
  open: boolean;
  menu: WheelMenu;
  store?: HandStore;
  onMenu: (m: WheelMenu) => void;
  onAction: (id: string) => void;
  onClose: () => void;
  mirrorMode: boolean;
  osAirMouse?: boolean;
  isLiveMode?: boolean;
  isListening: boolean;
  tr: boolean;
}) {
  const t = (a: string, b: string) => (tr ? a : b);
  const hand = store ? useHandState(store) : null;
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const [flickIdx, setFlickIdx] = useState<number | null>(null);
  const flickTimerRef = useRef<{ idx: number; since: number } | null>(null);
  const lastFlickFireRef = useRef(0);

  const items: WheelNode[] = (() => {
    switch (menu) {
      case 'apps':
        return [
          { id: 'app:chrome', label: 'Chrome', icon: <Glyph.globe /> },
          { id: 'app:brave', label: 'Brave', icon: <Glyph.globe /> },
          { id: 'app:spotify', label: 'Spotify', icon: <Glyph.music />, tone: 'green' },
          { id: 'app:vscode', label: 'VS Code', icon: <Glyph.code />, tone: 'blue' },
          { id: 'app:terminal', label: 'Terminal', icon: <Glyph.terminal /> },
          { id: 'app:explorer', label: t('Gezgin', 'Explorer'), icon: <Glyph.folder /> },
          { id: 'app:notepad', label: t('Not Defteri', 'Notepad'), icon: <Glyph.note /> },
          { id: 'app:calculator', label: t('Hesap', 'Calc'), icon: <Glyph.calc /> },
        ];
      case 'workspaces':
        return [
          { id: 'ws:coding', label: t('Kodlama', 'Coding'), icon: <Glyph.code />, tone: 'blue' },
          { id: 'ws:focus', label: t('Odak', 'Focus'), icon: <Glyph.target />, tone: 'green' },
          { id: 'ws:meeting', label: t('Toplantı', 'Meeting'), icon: <Glyph.bubble /> },
          { id: 'ws:creative', label: t('Tasarım', 'Creative'), icon: <Glyph.display /> },
          { id: 'os:tile', label: t('Yan Yana', 'Tile'), icon: <Glyph.tile />, tone: 'orange' },
          { id: 'tool:commandCenter', label: t('Komuta', 'Hub'), icon: <Glyph.layers /> },
        ];
      case 'media':
        return [
          { id: 'media:playpause', label: t('Oynat', 'Play'), icon: <Glyph.playPause />, tone: 'blue' },
          { id: 'media:next', label: t('Sonraki', 'Next'), icon: <Glyph.next /> },
          { id: 'media:volume_up', label: t('Ses +', 'Vol +'), icon: <Glyph.volUp /> },
          { id: 'yt:lofi', label: 'Lo-Fi', icon: <Glyph.music />, tone: 'orange' },
          { id: 'media:mute', label: t('Sessiz', 'Mute'), icon: <Glyph.mute /> },
          { id: 'yt:close', label: t('Video Kapat', 'Close Vid'), icon: <Glyph.close />, tone: 'red' },
          { id: 'media:volume_down', label: t('Ses -', 'Vol -'), icon: <Glyph.volDown /> },
          { id: 'media:previous', label: t('Önceki', 'Prev'), icon: <Glyph.prev /> },
        ];
      case 'tools':
        return [
          { id: 'tool:live', label: t('Canlı Ses', 'Live'), icon: <Glyph.bolt />, active: !!isLiveMode, tone: isLiveMode ? 'green' : 'blue' },
          { id: 'tool:commandCenter', label: t('Komuta v3', 'Hub v3'), icon: <Glyph.layers /> },
          { id: 'tool:calibrate', label: t('Kalibrasyon', 'Calibrate'), icon: <Glyph.target /> },
          { id: 'tool:notes', label: t('Notlar', 'Notes'), icon: <Glyph.note />, tone: 'orange' },
          { id: 'tool:settings', label: t('Ayarlar', 'Settings'), icon: <Glyph.gear /> },
          { id: 'tool:lock', label: t('Kilitle', 'Lock PC'), icon: <Glyph.lock />, tone: 'red' },
        ];
      default:
        return [
          { id: 'listen', label: isListening ? t('Durdur', 'Stop') : t('Dinle', 'Listen'), icon: isListening ? <Glyph.stop /> : <Glyph.mic />, active: isListening, tone: isListening ? 'red' : 'blue' },
          { id: 'tool:osAirMouse', label: 'OS Mouse', icon: <Glyph.cursor />, active: !!osAirMouse, tone: osAirMouse ? 'green' : undefined },
          { id: 'menu:workspaces', label: t('Modlar', 'Modes'), icon: <Glyph.layers /> },
          { id: 'menu:apps', label: t('Uygulamalar', 'Apps'), icon: <Glyph.apps /> },
          { id: 'screen', label: t('Ekran AI', 'Screen AI'), icon: <Glyph.display />, tone: 'blue' },
          { id: 'menu:media', label: t('Medya', 'Media'), icon: <Glyph.music /> },
          { id: 'files', label: t('Dosyalar', 'Files'), icon: <Glyph.folder /> },
          { id: 'menu:tools', label: t('Araçlar', 'Tools'), icon: <Glyph.sliders /> },
        ];
    }
  })();

  const triggerItem = (item: WheelNode) => {
    if (item.id.startsWith('menu:')) {
      onMenu(item.id.slice(5) as WheelMenu);
    } else {
      onAction(item.id);
    }
  };

  // Flick-to-Select: moving air cursor outward past the ring triggers the aimed slice in ~220ms
  useEffect(() => {
    if (!open || !hand || !hand.visible || hand.clutched || !wheelRef.current) {
      setFlickIdx(null);
      flickTimerRef.current = null;
      return;
    }
    const rect = wheelRef.current.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const px = hand.x * window.innerWidth;
    const py = hand.y * window.innerHeight;
    const dx = px - cx;
    const dy = py - cy;
    const r = Math.hypot(dx, dy);

    if (r < 92) {
      setFlickIdx(null);
      flickTimerRef.current = null;
      return;
    }

    let angle = Math.atan2(dy, dx) + Math.PI / 2;
    if (angle < 0) angle += Math.PI * 2;
    const sector = (Math.PI * 2) / items.length;
    const idx = Math.floor(((angle + sector / 2) % (Math.PI * 2)) / sector) % items.length;
    setFlickIdx(idx);

    const now = performance.now();
    if (now - lastFlickFireRef.current < 650) return;

    if (r >= 146) {
      if (!flickTimerRef.current || flickTimerRef.current.idx !== idx) {
        flickTimerRef.current = { idx, since: now };
      } else if (now - flickTimerRef.current.since >= 220) {
        lastFlickFireRef.current = now;
        flickTimerRef.current = null;
        setFlickIdx(null);
        triggerItem(items[idx]);
      }
    } else {
      flickTimerRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, hand?.x, hand?.y, hand?.visible, hand?.clutched, menu]);

  const radius = 128;
  const title = menu === 'apps'
    ? t('Uygulamalar', 'Apps')
    : menu === 'workspaces'
      ? t('Çalışma Modları', 'Workspaces')
      : menu === 'media'
        ? t('Medya & Ses', 'Media')
        : menu === 'tools'
          ? t('Araçlar', 'Tools')
          : 'Shaz';

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="spatial-wheel-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          onClick={onClose}
        >
          <motion.div
            ref={wheelRef}
            className="spatial-wheel"
            role="dialog"
            aria-label={t('Hızlı Kontrol Menüsü', 'Quick Control Ring')}
            initial={{ opacity: 0, scale: 0.88 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.92 }}
            transition={wheelSpring}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sw-ring-track" aria-hidden="true" />

            {items.map((item, i) => {
              const angle = (i / items.length) * Math.PI * 2 - Math.PI / 2;
              const x = Math.cos(angle) * radius;
              const y = Math.sin(angle) * radius;
              return (
                <button
                  key={`${menu}-${item.id}`}
                  className={`sw-node ${item.active ? 'active' : ''} ${item.tone ? `tone-${item.tone}` : ''} ${flickIdx === i ? 'flick-hot' : ''}`}
                  style={{ transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)` }}
                  onClick={() => triggerItem(item)}
                >
                  <span className="sw-node-icon">{item.icon}</span>
                  <span className="sw-node-label">{item.label}</span>
                </button>
              );
            })}

            <button
              className="sw-center"
              onClick={() => (menu === 'root' ? onClose() : onMenu('root'))}
              aria-label={menu === 'root' ? t('Menüyü kapat', 'Close menu') : t('Geri', 'Back')}
            >
              <span className="sw-center-icon">{menu === 'root' ? <Glyph.close /> : <Glyph.back />}</span>
              <span className="sw-center-title">{title}</span>
              <span className="sw-center-sub">{menu === 'root' ? (mirrorMode ? t('Ayna', 'Mirror') : t('Kapat', 'Close')) : t('Geri', 'Back')}</span>
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function SpatialFilesPanel({
  open,
  files,
  loading,
  handOffset,
  onOpenFile,
  onRefresh,
  onClose,
  tr,
}: {
  open: boolean;
  files: QuickFileItem[];
  loading: boolean;
  handOffset: { x: number; y: number };
  onOpenFile: (file: QuickFileItem) => void;
  onRefresh: () => void;
  onClose: () => void;
  tr: boolean;
}) {
  const t = (a: string, b: string) => (tr ? a : b);
  const folderLabel = (f: string) => {
    if (f === 'desktop') return t('Masaüstü', 'Desktop');
    if (f === 'downloads') return t('İndirilenler', 'Downloads');
    return t('Belgeler', 'Documents');
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="spatial-files"
          data-hand-drag="files"
          role="dialog"
          aria-label={t('Hızlı Dosyalar', 'Quick Files')}
          initial={{ opacity: 0, scale: 0.94, y: 12 }}
          animate={{ opacity: 1, scale: 1, x: handOffset.x, y: handOffset.y }}
          exit={{ opacity: 0, scale: 0.96, y: 8 }}
          transition={wheelSpring}
        >
          <div className="sf-head">
            <div className="sf-title-wrap">
              <span className="sf-badge"><Glyph.folder /></span>
              <div>
                <div className="sf-title">{t('Son Dosyalar', 'Recent Files')}</div>
                <div className="sf-sub">{t('Açmak için sıkıştırın · Taşımak için sürükleyin', 'Pinch to open · Drag to move')}</div>
              </div>
            </div>
            <div className="sf-actions">
              <button className="vp-btn" onClick={onRefresh} disabled={loading} aria-label={t('Yenile', 'Refresh')}>
                <Glyph.refresh />
              </button>
              <button className="vp-btn close" onClick={onClose} aria-label={t('Kapat', 'Close')}>
                <Glyph.close />
              </button>
            </div>
          </div>

          <div className="sf-list">
            {loading && files.length === 0 && (
              <div className="sf-empty">{t('Dosyalar taranıyor…', 'Scanning files…')}</div>
            )}
            {!loading && files.length === 0 && (
              <div className="sf-empty">{t('Gösterilecek dosya bulunamadı.', 'No recent files found.')}</div>
            )}
            {files.map((f) => (
              <button key={f.path} className="sf-row" onClick={() => onOpenFile(f)}>
                <span className="sf-ext">{f.ext.slice(0, 4)}</span>
                <span className="sf-meta">
                  <span className="sf-name">{f.name}</span>
                  <span className="sf-folder">{folderLabel(f.folder)}</span>
                </span>
              </button>
            ))}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function GestureDock({
  ready,
  error,
  onRetry,
  store,
  toast,
  wheelOpen,
  filesOpen,
  mirrorMode,
  osAirMouse,
  showSkeleton,
  isActive,
  onToggleListen,
  onToggleWheel,
  onToggleOsAirMouse,
  onToggleSkeleton,
  onOpenCalibration,
  onOpenMenu,
  onToggleFiles,
  onToggleMirror,
  onDisableGestures,
  tr,
}: {
  ready: boolean;
  error: string;
  onRetry?: () => void;
  store: HandStore;
  toast: { label: string; n: number } | null;
  wheelOpen: boolean;
  filesOpen: boolean;
  mirrorMode: boolean;
  osAirMouse?: boolean;
  showSkeleton?: boolean;
  isActive: boolean;
  onToggleListen: () => void;
  onToggleWheel: () => void;
  onToggleOsAirMouse?: () => void;
  onToggleSkeleton?: () => void;
  onOpenCalibration?: () => void;
  onOpenMenu: (m: WheelMenu) => void;
  onToggleFiles: () => void;
  onToggleMirror: () => void;
  onDisableGestures: () => void;
  tr: boolean;
}) {
  const hand = useHandState(store);
  const t = (a: string, b: string) => (tr ? a : b);

  const statusText = error
    ? error
    : !ready
      ? t('El takibi açılıyor…', 'Starting hands…')
      : hand.clutched
        ? t('Debriyaj (Kilitli)', 'Clutch Paused')
        : hand.mode === 'volume'
          ? t('Hava Ses Kadranı', 'Volume Dial')
          : hand.mode === 'scroll'
            ? t('Hava Kaydırma', 'Air Scroll')
            : hand.dragging
              ? t('Sürükleniyor', 'Dragging')
              : hand.twoHands
                ? t('2 El · Pencere / Yakınlaştır', '2 Hands · Zoom / Tile')
                : hand.visible
                  ? (osAirMouse
                    ? t('OS Air-Mouse · Ctrl+Alt+H', 'OS Air-Mouse · Ctrl+Alt+H')
                    : (hand.pressed ? t('Tıklandı', 'Pinched') : t('Hazır · 2 Parmak Menü', 'Ready · 2-Finger Ring')))
                  : t('Elinizi gösterin', 'Show your hand');

  return (
    <div className="gesture-dock-wrap" role="status" aria-live="polite">
      <AnimatePresence mode="popLayout">
        {toast && (
          <motion.div
            key={toast.n}
            className="gesture-toast"
            initial={{ opacity: 0, y: 8, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.96 }}
            transition={{ type: 'spring', bounce: 0, duration: 0.28 }}
          >
            {toast.label}
          </motion.div>
        )}
      </AnimatePresence>

      <div className={`gesture-dock ${error ? 'error' : hand.visible ? 'live' : ''} ${hand.pressed ? 'pressed' : ''}`}>
        <div className="gd-status">
          <span className="gesture-ring"><Glyph.hand /></span>
          <span className="gd-text">{statusText}</span>
          {error && onRetry && (
            <button className="gesture-retry" onClick={onRetry}>{t('Tekrar', 'Retry')}</button>
          )}
        </div>

        {!error && (
          <>
            <span className="gd-sep" />
            <div className="gd-actions">
              <button
                className={`gd-btn ${isActive ? 'on' : ''}`}
                onClick={onToggleListen}
                title={isActive ? t('Durdur', 'Stop') : t('Konuş', 'Talk')}
                aria-label={isActive ? t('Durdur', 'Stop') : t('Konuş', 'Talk')}
              >
                {isActive ? <Glyph.stop /> : <Glyph.mic />}
              </button>
              {onToggleOsAirMouse && (
                <button
                  className={`gd-btn ${osAirMouse ? 'on' : ''}`}
                  onClick={onToggleOsAirMouse}
                  title={t('Windows OS Air-Mouse (Ctrl+Alt+H acil kapat)', 'Windows OS Air-Mouse (Ctrl+Alt+H panic off)')}
                  aria-label="OS Air-Mouse"
                >
                  <Glyph.cursor />
                </button>
              )}
              <button
                className={`gd-btn ${wheelOpen ? 'on' : ''}`}
                onClick={onToggleWheel}
                title={t('Hızlı Çark (2 Parmak / Flick)', 'Quick Ring (2 Fingers / Flick)')}
                aria-label={t('Hızlı Çark', 'Quick Ring')}
              >
                <Glyph.wheel />
              </button>
              <button
                className="gd-btn"
                onClick={() => onOpenMenu('workspaces')}
                title={t('Çalışma Modları', 'Workspaces')}
                aria-label={t('Çalışma Modları', 'Workspaces')}
              >
                <Glyph.layers />
              </button>
              <button
                className={`gd-btn ${filesOpen ? 'on' : ''}`}
                onClick={onToggleFiles}
                title={t('Son Dosyalar', 'Recent Files')}
                aria-label={t('Son Dosyalar', 'Recent Files')}
              >
                <Glyph.folder />
              </button>
              {onToggleSkeleton && (
                <button
                  className={`gd-btn ${showSkeleton ? 'on' : ''}`}
                  onClick={onToggleSkeleton}
                  title={t('El İskeleti Telemetrisi', 'Hand Skeleton Telemetry')}
                  aria-label={t('El İskeleti', 'Hand Skeleton')}
                >
                  <Glyph.skeleton />
                </button>
              )}
              {onOpenCalibration && (
                <button
                  className="gd-btn"
                  onClick={onOpenCalibration}
                  title={t('Rahat Alan Kalibrasyonu', 'Comfort-Box Calibration')}
                  aria-label={t('Kalibrasyon', 'Calibrate')}
                >
                  <Glyph.target />
                </button>
              )}
              <button
                className={`gd-btn ${mirrorMode ? 'on' : ''}`}
                onClick={onToggleMirror}
                title={t('Ayna Modu', 'Mirror Mode')}
                aria-label={t('Ayna Modu', 'Mirror Mode')}
              >
                <Glyph.mirror />
              </button>
              <button
                className="gd-btn close"
                onClick={onDisableGestures}
                title={t('El Takibini Kapat', 'Turn Off Hand Control')}
                aria-label={t('El Takibini Kapat', 'Turn Off Hand Control')}
              >
                <Glyph.close />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
