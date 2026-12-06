import { useEffect, useRef, useState } from 'react';
import { motion, useDragControls } from 'framer-motion';
import type { PlayerCommand, YouTubeVideo } from '../lib/youtube';

interface Props {
  videos: YouTubeVideo[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  /** Latest command from voice or gestures; `n` changes on every new command */
  command: { cmd: PlayerCommand; n: number } | null;
  onPlayingChange?: (playing: boolean) => void;
  /** Optional offset & scale driven by hand pinch-drag and two-hand zoom */
  handOffset?: { x: number; y: number; scale: number };
  tr: boolean;
}

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

/**
 * Floating in-app YouTube player (macOS "Picture in Picture" style window).
 * Controlled through the iframe's postMessage API, so no YouTube script is loaded.
 */
export function VideoPanel({ videos, index, onIndex, onClose, command, onPlayingChange, handOffset, tr }: Props) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const dragControls = useDragControls();
  const [large, setLarge] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
  const video = videos[index];

  const post = (func: string, args: unknown[] = []) => {
    frameRef.current?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), '*');
  };

  // Player state events (playing / paused / ended) from the embed
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return;
      let data: any;
      try { data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch { return; }
      const state = data?.event === 'onStateChange' ? data.info : data?.info?.playerState;
      if (typeof state !== 'number') return;
      if (state === 1) setPlaying(true);
      else if (state === 2) setPlaying(false);
      else if (state === 0) {
        setPlaying(false);
        if (index < videos.length - 1) onIndex(index + 1);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [index, videos.length, onIndex]);

  useEffect(() => { onPlayingChange?.(playing); }, [playing, onPlayingChange]);
  useEffect(() => () => onPlayingChange?.(false), [onPlayingChange]);

  useEffect(() => {
    if (!command) return;
    switch (command.cmd) {
      case 'pause': post('pauseVideo'); setPlaying(false); break;
      case 'play': post('playVideo'); setPlaying(true); break;
      case 'toggle':
        if (playing) { post('pauseVideo'); setPlaying(false); } else { post('playVideo'); setPlaying(true); }
        break;
      case 'mute': post('mute'); setMuted(true); break;
      case 'unmute': post('unMute'); setMuted(false); break;
      // Quieter while Shaz listens or talks, so the mic hears the user, not the video
      case 'duck': post('setVolume', [18]); break;
      case 'unduck': post('setVolume', [100]); break;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [command?.n]);

  if (!video) return null;

  const src = `https://www.youtube.com/embed/${video.id}?autoplay=1&enablejsapi=1&rel=0&playsinline=1&modestbranding=1&hl=${tr ? 'tr' : 'en'}`;
  const togglePlay = () => {
    if (playing) { post('pauseVideo'); setPlaying(false); } else { post('playVideo'); setPlaying(true); }
  };

  return (
    <motion.div
      className={`video-panel ${large ? 'large' : ''}`}
      data-hand-drag="video"
      drag
      dragListener={false}
      dragControls={dragControls}
      dragMomentum={false}
      dragElastic={0.06}
      initial={{ opacity: 0, scale: 0.94, y: 18 }}
      animate={{
        opacity: 1,
        scale: handOffset?.scale ?? 1,
        x: handOffset?.x ?? 0,
        y: handOffset?.y ?? 0,
      }}
      exit={{ opacity: 0, scale: 0.96, y: 10 }}
      transition={{ type: 'spring', bounce: 0, duration: 0.35 }}
      layout
      role="dialog"
      aria-label="YouTube"
    >
      <div className="vp-header" onPointerDown={(e) => dragControls.start(e)}>
        <span className="vp-badge" aria-hidden="true">
          <svg width="18" height="13" viewBox="0 0 18 13"><rect width="18" height="13" rx="3.6" fill="#ff0033" /><path d="M7.2 3.8v5.4L11.8 6.5z" fill="#fff" /></svg>
        </span>
        <div className="vp-heading">
          <span className="vp-title" title={video.title}>{video.title || 'YouTube'}</span>
          {video.channel && <span className="vp-channel">{video.channel}</span>}
        </div>
        <div className="vp-actions" onPointerDown={(e) => e.stopPropagation()}>
          <button className="vp-btn" onClick={togglePlay} aria-label={playing ? (tr ? 'Duraklat' : 'Pause') : (tr ? 'Oynat' : 'Play')} title={playing ? (tr ? 'Duraklat' : 'Pause') : (tr ? 'Oynat' : 'Play')}>
            {playing
              ? <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><rect x="5.5" y="4" width="4.6" height="16" rx="1.4" /><rect x="13.9" y="4" width="4.6" height="16" rx="1.4" /></svg>
              : <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.6v14.8a1 1 0 0 0 1.5.9l12-7.4a1 1 0 0 0 0-1.8l-12-7.4A1 1 0 0 0 7 4.6z" /></svg>}
          </button>
          <button className="vp-btn" onClick={() => { post(muted ? 'unMute' : 'mute'); setMuted(!muted); }} aria-label={muted ? (tr ? 'Sesi aç' : 'Unmute') : (tr ? 'Sessize al' : 'Mute')} title={muted ? (tr ? 'Sesi aç' : 'Unmute') : (tr ? 'Sessize al' : 'Mute')}>
            {muted
              ? <svg width="14" height="14" viewBox="0 0 24 24" {...stroke}><path d="M4 9.5h3l4.5-4v13l-4.5-4H4zM16 9.5l5 5M21 9.5l-5 5" /></svg>
              : <svg width="14" height="14" viewBox="0 0 24 24" {...stroke}><path d="M3 9.5h3l4.5-4v13l-4.5-4H3zM14 10a3 3 0 0 1 0 4M17 7.5a7 7 0 0 1 0 9" /></svg>}
          </button>
          <button className="vp-btn" onClick={() => setLarge(!large)} aria-label={large ? (tr ? 'Küçült' : 'Smaller') : (tr ? 'Büyüt' : 'Larger')} title={large ? (tr ? 'Küçült' : 'Smaller') : (tr ? 'Büyüt' : 'Larger')}>
            {large
              ? <svg width="13" height="13" viewBox="0 0 24 24" {...stroke}><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /></svg>
              : <svg width="13" height="13" viewBox="0 0 24 24" {...stroke}><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>}
          </button>
          <button className="vp-btn close" onClick={onClose} aria-label={tr ? 'Kapat' : 'Close'} title={tr ? 'Kapat' : 'Close'}>
            <svg width="11" height="11" viewBox="0 0 24 24" {...stroke} strokeWidth={2.6}><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      </div>

      <div className="vp-frame">
        <iframe
          ref={frameRef}
          key={video.id}
          src={src}
          title={video.title || 'YouTube'}
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={() => {
            // Ask the embed to report its state changes to us
            frameRef.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), '*');
            setPlaying(true);
          }}
        />
      </div>

      {videos.length > 1 && (
        <div className="vp-more">
          <span className="vp-more-title">{tr ? 'Diğer videolar' : 'More videos'}</span>
          <div className="vp-strip">
            {videos.map((v, i) => (
              <button key={v.id} className={`vp-thumb ${i === index ? 'current' : ''}`} onClick={() => onIndex(i)} title={v.title}>
                <img src={v.thumb} alt="" loading="lazy" />
                {v.duration && <span className="vp-duration">{v.duration}</span>}
                <span className="vp-thumb-title">{v.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </motion.div>
  );
}
