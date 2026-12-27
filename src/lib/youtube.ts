import { getShazBridge } from './ipc';

export interface YouTubeVideo {
  id: string;
  title: string;
  channel: string;
  duration: string;
  views: string;
  thumb: string;
}

export async function searchYouTube(query: string, limit = 8): Promise<YouTubeVideo[]> {
  const r = getShazBridge();
  if (!r) throw new Error('YouTube araması yalnızca masaüstü uygulamasında çalışır.');
  const res = await r.invoke('youtube-search', { query, limit });
  if (!res?.ok) throw new Error(res?.error || 'YouTube’a ulaşılamadı.');
  return res.videos as YouTubeVideo[];
}

export type PlayerCommand = 'pause' | 'play' | 'toggle' | 'mute' | 'unmute' | 'duck' | 'unduck';
