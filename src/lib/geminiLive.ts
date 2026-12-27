// Real-Time Gemini Live API (Multimodal Bidirectional WebSocket) client.
// Streams 16kHz PCM16 mic audio -> receives gapless 24kHz PCM16 audio + transcripts + tool calls
// with sub-second latency, native barge-in interruption, and live screen/camera frame injection.

import { bytesToBase64, base64ToBytes, getAudioContext } from './audio';

const WS_BASE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const REST_API = 'https://generativelanguage.googleapis.com/v1beta';

const DEFAULT_LIVE_MODELS = [
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.5-flash-native-audio-preview-09-2025',
  'gemini-2.0-flash-live-001',
];

export interface LiveToolCall {
  id: string;
  name: string;
  args: Record<string, any>;
}

export interface GeminiLiveCallbacks {
  onStateChange?: (state: 'connecting' | 'connected' | 'listening' | 'speaking' | 'closed' | 'error') => void;
  onUserTranscript?: (text: string) => void;
  onModelTranscript?: (text: string, isFinal: boolean) => void;
  onAudioLevel?: (level: number, source: 'input' | 'output') => void;
  onToolCall?: (calls: LiveToolCall[]) => Promise<{ id: string; name: string; response: any }[]>;
  onError?: (message: string) => void;
}

export interface GeminiLiveOptions {
  apiKey: string;
  systemInstruction: string;
  voiceName?: string;
  tools?: any[];
  callbacks: GeminiLiveCallbacks;
}

let cachedLiveModel: { key: string; model: string; at: number } | null = null;

export async function discoverLiveModel(apiKey: string): Promise<string> {
  const k = apiKey.trim();
  if (cachedLiveModel && cachedLiveModel.key === k && Date.now() - cachedLiveModel.at < 30 * 60 * 1000) {
    return cachedLiveModel.model;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${REST_API}/models?pageSize=200`, {
      headers: { 'x-goog-api-key': k },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      const bidiModels: string[] = (data.models || [])
        .filter((m: any) => (m.supportedGenerationMethods || []).includes('bidiGenerateContent'))
        .map((m: any) => String(m.name).replace(/^models\//, ''));
      const preferred =
        bidiModels.find((m) => /gemini-2\.5-flash.*native-audio/i.test(m)) ||
        bidiModels.find((m) => /native-audio/i.test(m)) ||
        bidiModels.find((m) => /live/i.test(m)) ||
        bidiModels[0];
      if (preferred) {
        cachedLiveModel = { key: k, model: preferred, at: Date.now() };
        return preferred;
      }
    }
  } catch {
    // fallback to defaults
  }
  return DEFAULT_LIVE_MODELS[0];
}

function downsampleTo16kPcm(floatData: Float32Array, inputRate: number): Int16Array {
  const targetRate = 16000;
  if (inputRate === targetRate) {
    const out = new Int16Array(floatData.length);
    for (let i = 0; i < floatData.length; i++) {
      const s = Math.max(-1, Math.min(1, floatData[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const outLen = Math.floor(floatData.length / ratio);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(floatData.length, Math.floor((i + 1) * ratio));
    let acc = 0;
    for (let j = start; j < end; j++) acc += floatData[j];
    const s = Math.max(-1, Math.min(1, acc / Math.max(1, end - start)));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export class GeminiLiveSession {
  private ws: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micProc: ScriptProcessorNode | null = null;
  private micSink: GainNode | null = null;

  private activeSources: Set<AudioBufferSourceNode> = new Set();
  private nextPlayTime = 0;
  private closed = false;
  private setupComplete = false;
  private muted = false;
  private modelTextAcc = '';
  private userTextAcc = '';
  private opts: GeminiLiveOptions;

  constructor(opts: GeminiLiveOptions) {
    this.opts = opts;
  }

  async connect(): Promise<void> {
    this.closed = false;
    this.setupComplete = false;
    this.opts.callbacks.onStateChange?.('connecting');

    const model = await discoverLiveModel(this.opts.apiKey);
    if (this.closed) return;

    const url = `${WS_BASE}?key=${encodeURIComponent(this.opts.apiKey.trim())}`;

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { ws.close(); } catch { /* ignore */ }
          reject(new Error('Gemini Live bağlantı zaman aşımı.'));
        }
      }, 12000);

      ws.onopen = () => {
        const setupMsg: any = {
          setup: {
            model: `models/${model}`,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: this.opts.voiceName || 'Charon',
                  },
                },
              },
            },
            systemInstruction: {
              parts: [{ text: this.opts.systemInstruction }],
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
          },
        };
        if (this.opts.tools?.length) {
          setupMsg.setup.tools = this.opts.tools;
        }
        ws.send(JSON.stringify(setupMsg));
      };

      ws.onmessage = async (event) => {
        try {
          const text = typeof event.data === 'string'
            ? event.data
            : event.data instanceof Blob
              ? await event.data.text()
              : new TextDecoder().decode(event.data);
          const msg = JSON.parse(text);

          if (msg.setupComplete && !this.setupComplete) {
            this.setupComplete = true;
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              this.opts.callbacks.onStateChange?.('connected');
              resolve();
            }
            return;
          }
          await this.handleServerMessage(msg);
        } catch (e) {
          console.warn('[GeminiLive] message parse error:', e);
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error('Gemini Live WebSocket bağlantısı kurulamadı.'));
        } else {
          this.opts.callbacks.onError?.('Gemini Live bağlantı hatası.');
        }
      };

      ws.onclose = (ev) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(ev.reason || `Gemini Live kapandı (${ev.code})`));
        } else if (!this.closed) {
          this.cleanupAudio();
          this.opts.callbacks.onStateChange?.('closed');
        }
      };
    });

    await this.startMicCapture();
  }

  private async handleServerMessage(msg: any) {
    if (this.closed) return;

    // Native barge-in interruption from Gemini Live
    if (msg.serverContent?.interrupted) {
      this.flushPlayback();
      this.modelTextAcc = '';
      this.opts.callbacks.onStateChange?.('listening');
      return;
    }

    // Live user input transcript
    const inTranscript = msg.serverContent?.inputTranscription?.text;
    if (inTranscript) {
      this.userTextAcc += inTranscript;
      this.opts.callbacks.onUserTranscript?.(this.userTextAcc.trim());
    }

    // Live model output transcript
    const outTranscript = msg.serverContent?.outputTranscription?.text;
    if (outTranscript) {
      this.modelTextAcc += outTranscript;
      this.opts.callbacks.onModelTranscript?.(this.modelTextAcc.trim(), false);
    }

    // Streaming audio chunks (24kHz PCM16)
    const parts = msg.serverContent?.modelTurn?.parts || [];
    for (const part of parts) {
      if (part.inlineData?.data && /audio\/pcm/i.test(part.inlineData.mimeType || 'audio/pcm')) {
        this.enqueuePcmAudio(part.inlineData.data, part.inlineData.mimeType || 'audio/pcm;rate=24000');
      } else if (part.text && !part.thought && !outTranscript) {
        this.modelTextAcc += part.text;
        this.opts.callbacks.onModelTranscript?.(this.modelTextAcc.trim(), false);
      }
    }

    // Turn complete
    if (msg.serverContent?.turnComplete) {
      if (this.modelTextAcc.trim()) {
        this.opts.callbacks.onModelTranscript?.(this.modelTextAcc.trim(), true);
      }
      this.modelTextAcc = '';
      this.userTextAcc = '';
      if (this.activeSources.size === 0) {
        this.opts.callbacks.onStateChange?.('listening');
      }
    }

    // Live Function Calling mid-speech!
    if (msg.toolCall?.functionCalls?.length && this.opts.callbacks.onToolCall) {
      const calls: LiveToolCall[] = msg.toolCall.functionCalls.map((fc: any) => ({
        id: fc.id || `${fc.name}-${Date.now()}`,
        name: fc.name,
        args: fc.args || {},
      }));
      try {
        const responses = await this.opts.callbacks.onToolCall(calls);
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({
            toolResponse: {
              functionResponses: responses.map((r) => ({
                id: r.id,
                name: r.name,
                response: typeof r.response === 'object' ? r.response : { result: String(r.response) },
              })),
            },
          }));
        }
      } catch (e: any) {
        console.warn('[GeminiLive] toolCall handler failed:', e?.message || e);
      }
    }
  }

  private async startMicCapture() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    if (this.closed) {
      this.stream.getTracks().forEach((t) => t.stop());
      return;
    }

    const ctx = getAudioContext();
    await ctx.resume().catch(() => {});
    this.micSource = ctx.createMediaStreamSource(this.stream);
    this.micProc = ctx.createScriptProcessor(2048, 1, 1);
    this.micSink = ctx.createGain();
    this.micSink.gain.value = 0;

    this.micSource.connect(this.micProc);
    this.micProc.connect(this.micSink);
    this.micSink.connect(ctx.destination);

    this.opts.callbacks.onStateChange?.('listening');

    this.micProc.onaudioprocess = (ev) => {
      if (this.closed || this.muted || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const input = ev.inputBuffer.getChannelData(0);

      // Compute RMS level for Orb/HUD
      let sum = 0;
      for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
      const rms = Math.min(1, Math.sqrt(sum / input.length) * 5.5);
      if (this.activeSources.size === 0) {
        this.opts.callbacks.onAudioLevel?.(rms, 'input');
      }

      const pcm16 = downsampleTo16kPcm(input, ctx.sampleRate);
      const b64 = bytesToBase64(new Uint8Array(pcm16.buffer));
      try {
        this.ws.send(JSON.stringify({
          realtimeInput: {
            mediaChunks: [{
              mimeType: 'audio/pcm;rate=16000',
              data: b64,
            }],
          },
        }));
      } catch { /* socket closing */ }
    };
  }

  private enqueuePcmAudio(base64Data: string, mimeType: string) {
    const ctx = getAudioContext();
    if (ctx.state === 'suspended') void ctx.resume();

    const rateMatch = mimeType.match(/rate=(\d+)/i);
    const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
    const raw = base64ToBytes(base64Data);
    const aligned = raw.byteOffset % 2 === 0 ? raw : raw.slice();
    const pcm = new Int16Array(aligned.buffer, aligned.byteOffset, Math.floor(aligned.byteLength / 2));
    if (pcm.length === 0) return;

    const audioBuf = ctx.createBuffer(1, pcm.length, sampleRate);
    const channel = audioBuf.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) {
      const v = pcm[i] / 0x8000;
      channel[i] = v;
      sum += v * v;
    }
    const rms = Math.min(1, Math.sqrt(sum / pcm.length) * 4.5);
    this.opts.callbacks.onAudioLevel?.(rms, 'output');

    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.015, this.nextPlayTime);
    this.nextPlayTime = startAt + audioBuf.duration;

    this.activeSources.add(src);
    this.opts.callbacks.onStateChange?.('speaking');
    src.onended = () => {
      this.activeSources.delete(src);
      if (this.activeSources.size === 0 && !this.closed) {
        this.opts.callbacks.onAudioLevel?.(0, 'output');
        this.opts.callbacks.onStateChange?.('listening');
      }
    };
    src.start(startAt);
  }

  /** Inject a live text turn into the active voice conversation. */
  sendText(text: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({
      clientContent: {
        turns: [{ role: 'user', parts: [{ text }] }],
        turnComplete: true,
      },
    }));
  }

  /** Stream a live JPEG screenshot or webcam frame into Gemini Live vision! */
  sendVideoFrame(jpegBase64: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({
      realtimeInput: {
        mediaChunks: [{
          mimeType: 'image/jpeg',
          data: jpegBase64,
        }],
      },
    }));
  }

  setMuted(muted: boolean) {
    this.muted = muted;
  }

  flushPlayback() {
    for (const s of this.activeSources) {
      try { s.stop(); } catch { /* ignore */ }
    }
    this.activeSources.clear();
    this.nextPlayTime = 0;
    this.opts.callbacks.onAudioLevel?.(0, 'output');
  }

  private cleanupAudio() {
    this.flushPlayback();
    try { if (this.micProc) this.micProc.onaudioprocess = null; } catch { /* ignore */ }
    try { this.micSource?.disconnect(); } catch { /* ignore */ }
    try { this.micProc?.disconnect(); } catch { /* ignore */ }
    try { this.micSink?.disconnect(); } catch { /* ignore */ }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.micSource = null;
    this.micProc = null;
    this.micSink = null;
    this.stream = null;
  }

  close() {
    this.closed = true;
    this.cleanupAudio();
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
    }
    this.opts.callbacks.onStateChange?.('closed');
  }

  isActive(): boolean {
    return !this.closed && !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }
}
