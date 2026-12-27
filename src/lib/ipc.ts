// Typed renderer bridge to Electron preload (window.shaz).
// Works safely in browser/mobile LAN mode where Electron is absent.

export interface ShazBridge {
  isElectron: boolean;
  invoke: <T = any>(channel: string, ...args: any[]) => Promise<T>;
  send: (channel: string, ...args: any[]) => void;
  on: (channel: string, listener: (...args: any[]) => void) => () => void;
  openExternal: (url: string) => Promise<boolean>;
}

export function getShazBridge(): ShazBridge | null {
  if (typeof window === 'undefined') return null;
  const b = (window as any).shaz;
  if (b && typeof b.invoke === 'function' && typeof b.send === 'function') {
    return b as ShazBridge;
  }
  return null;
}

export function isElectronApp(): boolean {
  return !!getShazBridge()?.isElectron;
}

export function invokeShaz<T = any>(channel: string, ...args: any[]): Promise<T | null> {
  const b = getShazBridge();
  if (!b) return Promise.resolve(null);
  return b.invoke<T>(channel, ...args);
}

export function sendShaz(channel: string, ...args: any[]): void {
  getShazBridge()?.send(channel, ...args);
}

export function onShaz(channel: string, listener: (...args: any[]) => void): () => void {
  const b = getShazBridge();
  if (!b) return () => {};
  return b.on(channel, listener);
}

export async function openExternalUrl(url: string): Promise<void> {
  const b = getShazBridge();
  if (b) {
    try {
      await b.openExternal(url);
      return;
    } catch {
      // fallback below
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
