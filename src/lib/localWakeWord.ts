// Zero-API Local Wake-Word Spotter.
// Runs continuously in the background with ZERO Gemini API calls while idle.
// Matches "Wake Up Shaz", "Hey Shaz", Turkish phonetic variants, or a custom user phrase.

export interface WakeMatch {
  phrase: string;
  transcript: string;
  command: string;
}

const DEFAULT_WAKE_PATTERNS = [
  /\b(?:wake\s*up|ve[iy]k\s*ap|uyan)\s+(?:shaz|şaz|saz|chaz|shas|şas|jazz)\b/i,
  /\b(?:hey|ey|merhaba|selam)\s+(?:shaz|şaz|chaz|shas)\b/i,
];

function normalizeForWake(text: string): string {
  return String(text || '')
    .toLocaleLowerCase('tr-TR')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchWakePhrase(rawTranscript: string, customPhrase?: string): WakeMatch | null {
  const clean = normalizeForWake(rawTranscript);
  if (!clean) return null;

  if (customPhrase && customPhrase.trim().length >= 3) {
    const target = normalizeForWake(customPhrase);
    const idx = clean.indexOf(target);
    if (idx !== -1) {
      const command = clean.slice(idx + target.length).trim();
      return { phrase: customPhrase.trim(), transcript: rawTranscript.trim(), command };
    }
  }

  for (const re of DEFAULT_WAKE_PATTERNS) {
    const m = clean.match(re);
    if (m && typeof m.index === 'number') {
      const command = clean.slice(m.index + m[0].length).trim();
      return { phrase: m[0], transcript: rawTranscript.trim(), command };
    }
  }
  return null;
}

export function isLocalSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
}

export class LocalWakeWordEngine {
  private rec: any = null;
  private running = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private lastWakeAt = 0;
  private language: string;
  private customPhrase: string;
  private onWake: (match: WakeMatch) => void;
  private onUnavailable?: () => void;
  private consecutiveErrors = 0;

  constructor(opts: {
    language: string;
    customPhrase?: string;
    onWake: (match: WakeMatch) => void;
    onUnavailable?: () => void;
  }) {
    this.language = opts.language || 'tr-TR';
    this.customPhrase = opts.customPhrase || '';
    this.onWake = opts.onWake;
    this.onUnavailable = opts.onUnavailable;
  }

  updateConfig(language: string, customPhrase?: string) {
    const changed = this.language !== language;
    this.language = language;
    this.customPhrase = customPhrase || '';
    if (changed && this.running) {
      this.stop();
      this.start();
    }
  }

  start(): boolean {
    if (this.running) return true;
    const Ctor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Ctor) {
      this.onUnavailable?.();
      return false;
    }

    this.running = true;
    this.consecutiveErrors = 0;
    this.spawn(Ctor);
    return true;
  }

  private spawn(Ctor: any) {
    if (!this.running) return;
    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 2;
      rec.lang = this.language;
      this.rec = rec;

      rec.onresult = (event: any) => {
        this.consecutiveErrors = 0;
        const now = Date.now();
        if (now - this.lastWakeAt < 2500) return;

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          for (let alt = 0; alt < result.length; alt++) {
            const text = String(result[alt]?.transcript || '');
            const hit = matchWakePhrase(text, this.customPhrase);
            if (hit) {
              this.lastWakeAt = now;
              this.onWake(hit);
              return;
            }
          }
        }
      };

      rec.onerror = (ev: any) => {
        const err = String(ev?.error || '');
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          this.running = false;
          this.onUnavailable?.();
          return;
        }
        if (err === 'no-speech' || err === 'aborted') return;
        this.consecutiveErrors += 1;
        if (this.consecutiveErrors >= 5) {
          this.running = false;
          this.onUnavailable?.();
        }
      };

      rec.onend = () => {
        if (!this.running) return;
        const delay = Math.min(5000, 300 + this.consecutiveErrors * 600);
        this.restartTimer = setTimeout(() => this.spawn(Ctor), delay);
      };

      rec.start();
    } catch {
      this.running = false;
      this.onUnavailable?.();
    }
  }

  stop() {
    this.running = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.rec) {
      try {
        this.rec.onend = null;
        this.rec.onerror = null;
        this.rec.onresult = null;
        this.rec.abort();
      } catch { /* ignore */ }
      this.rec = null;
    }
  }

  isRunning(): boolean {
    return this.running;
  }
}
