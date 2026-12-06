// Audio helpers: one shared AudioContext, UI sounds, microphone capture with
// voice activity detection, and playback that reports its level to the orb.

export type ShazSoundType = 'wake' | 'start' | 'stop' | 'success' | 'process' | 'error' | 'tap';

let sharedCtx: AudioContext | null = null;
let soundBus: { input: GainNode; ctx: AudioContext } | null = null;
let lastSoundAt = 0;

// Chromium caps how many AudioContexts a page may hold, so every sound and every
// playback goes through this one instead of creating (and leaking) a new one.
export function getAudioContext(): AudioContext {
  if (!sharedCtx || sharedCtx.state === 'closed') {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    sharedCtx = new Ctx();
    soundBus = null;
  }
  if (sharedCtx.state === 'suspended') sharedCtx.resume().catch(() => {});
  return sharedCtx;
}

// Build a tiny stereo impulse response once for subtle studio air around UI chimes.
function createRoomImpulse(ctx: AudioContext): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * 0.19);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const env = Math.pow(1 - i / len, 2.8);
      data[i] = (Math.random() * 2 - 1) * env;
    }
  }
  return buf;
}

function getSoundBus(ctx: AudioContext): GainNode {
  if (soundBus && soundBus.ctx === ctx) return soundBus.input;

  const input = ctx.createGain();
  const lpf = ctx.createBiquadFilter();
  lpf.type = 'lowpass';
  lpf.frequency.value = 5400;
  lpf.Q.value = 0.65;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 12;
  comp.ratio.value = 3;
  comp.attack.value = 0.004;
  comp.release.value = 0.12;

  const dry = ctx.createGain();
  dry.gain.value = 0.88;

  const wet = ctx.createGain();
  wet.gain.value = 0.14;

  const conv = ctx.createConvolver();
  conv.buffer = createRoomImpulse(ctx);

  input.connect(lpf);
  lpf.connect(dry);
  lpf.connect(conv);
  conv.connect(wet);
  dry.connect(comp);
  wet.connect(comp);
  comp.connect(ctx.destination);

  soundBus = { input, ctx };
  return input;
}

interface ChimeOptions {
  freq: number;
  start: number;
  dur: number;
  peak: number;
  pan?: number;
  endFreq?: number;
  warmth?: number;
}

// Acoustic glass-bell voice: pure fundamental + fast-decaying 2nd & subtle 3rd overtones
function chime(ctx: AudioContext, bus: GainNode, opts: ChimeOptions) {
  const { freq, start, dur, peak, pan = 0, endFreq, warmth = 0.18 } = opts;

  const out = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
  if (out) {
    out.pan.setValueAtTime(Math.max(-0.6, Math.min(0.6, pan)), start);
    out.connect(bus);
  }
  const dest: AudioNode = out ?? bus;

  const partials: [number, number, number][] = [
    [1, 1, dur],
    [2, warmth, dur * 0.45],
    [3, warmth * 0.25, dur * 0.22],
  ];

  for (const [mult, weight, pDur] of partials) {
    if (weight <= 0.002) continue;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * mult, start);
    if (endFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq * mult), start + Math.min(0.06, pDur * 0.5));
    }
    const amp = peak * weight;
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(amp, start + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, start + pDur);
    osc.connect(g);
    g.connect(dest);
    osc.start(start);
    osc.stop(start + pDur + 0.025);
  }
}

export function playShazSound(type: ShazSoundType) {
  try {
    const nowMs = performance.now();
    // Prevent stacked chimes when a gesture click and its action fire in the same frame
    if (type !== 'wake' && type !== 'error' && nowMs - lastSoundAt < 55) return;
    lastSoundAt = nowMs;

    const ctx = getAudioContext();
    const bus = getSoundBus(ctx);
    const t = ctx.currentTime + 0.008;

    switch (type) {
      case 'wake':
        // Warm Dsus2 glass-bell bloom (D5 -> A5 -> E6)
        chime(ctx, bus, { freq: 587.33, start: t, dur: 0.34, peak: 0.085, pan: -0.22, warmth: 0.2 });
        chime(ctx, bus, { freq: 880.0, start: t + 0.048, dur: 0.36, peak: 0.08, pan: 0.0, warmth: 0.18 });
        chime(ctx, bus, { freq: 1318.51, start: t + 0.096, dur: 0.44, peak: 0.065, pan: 0.24, warmth: 0.14 });
        break;

      case 'start':
        // Crisp upward two-tone readiness cue (E5 -> A5)
        chime(ctx, bus, { freq: 659.25, start: t, dur: 0.18, peak: 0.072, pan: -0.12, warmth: 0.16 });
        chime(ctx, bus, { freq: 880.0, start: t + 0.042, dur: 0.24, peak: 0.075, pan: 0.12, warmth: 0.2 });
        break;

      case 'stop':
        // Soft descending settle (E5 -> B4)
        chime(ctx, bus, { freq: 659.25, start: t, dur: 0.15, peak: 0.06, pan: 0.1, warmth: 0.12 });
        chime(ctx, bus, { freq: 493.88, start: t + 0.044, dur: 0.22, peak: 0.062, pan: -0.1, warmth: 0.1 });
        break;

      case 'success':
        // Bright major-ninth confirmation (A5 -> C#6 -> E6 whisper)
        chime(ctx, bus, { freq: 880.0, start: t, dur: 0.22, peak: 0.065, pan: -0.14, warmth: 0.18 });
        chime(ctx, bus, { freq: 1108.73, start: t + 0.048, dur: 0.28, peak: 0.07, pan: 0.14, warmth: 0.16 });
        chime(ctx, bus, { freq: 1318.51, start: t + 0.092, dur: 0.3, peak: 0.032, pan: 0.22, warmth: 0.1 });
        break;

      case 'process':
        // Feather-light muted marimba pulse
        chime(ctx, bus, { freq: 739.99, start: t, dur: 0.12, peak: 0.034, warmth: 0.1 });
        break;

      case 'tap':
        // Tactile spatial glass click for air-pinch and gesture controls
        chime(ctx, bus, { freq: 1120, endFreq: 760, start: t, dur: 0.055, peak: 0.055, warmth: 0.22 });
        break;

      case 'error':
        // Calm, rounded low wooden-glass double pulse (D4 -> A3)
        chime(ctx, bus, { freq: 293.66, start: t, dur: 0.16, peak: 0.075, pan: -0.08, warmth: 0.14 });
        chime(ctx, bus, { freq: 220.0, start: t + 0.105, dur: 0.24, peak: 0.08, pan: 0.08, warmth: 0.12 });
        break;
    }
  } catch (e) {
    console.warn('[Shaz] sound error', e);
  }
}

/* --------------------------------------------------------------------------
   Microphone capture with voice activity detection
   -------------------------------------------------------------------------- */

export type RecordingEnd =
  | { reason: 'speech'; wavBase64: string; durationMs: number }
  | { reason: 'no-speech' | 'cancelled' };

export interface RecorderOptions {
  onLevel?: (level: number) => void;
  onSpeechStart?: () => void;
  /** Silence after speech that ends the utterance */
  endSilenceMs?: number;
  /** Give up if nobody speaks for this long */
  noSpeechTimeoutMs?: number;
  maxDurationMs?: number;
  /** Lowest RMS level that can count as speech (raise it to ignore quiet background sound) */
  minLevel?: number;
  /** How long sound must last before it counts as speech */
  startAfterMs?: number;
  /** Utterances shorter than this are dropped */
  minSpeechMs?: number;
}

const TARGET_RATE = 16000;

const MIC_CONSTRAINTS: MediaStreamConstraints[] = [
  { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } },
  { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } },
  { audio: true },
];

const isPermissionError = (e: any) => e?.name === 'NotAllowedError' || e?.name === 'SecurityError';

async function tryMicPass(): Promise<MediaStream> {
  let lastErr: any = null;
  for (const c of MIC_CONSTRAINTS) {
    try {
      return await navigator.mediaDevices.getUserMedia(c);
    } catch (e: any) {
      lastErr = e;
      if (isPermissionError(e)) throw e;
    }
  }
  // Default endpoint can fail on Bluetooth/virtual audio switches; try every available input device
  if (navigator.mediaDevices?.enumerateDevices) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices
        .filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
      for (const d of inputs) {
        try {
          return await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: d.deviceId } } });
        } catch (e: any) {
          lastErr = e;
          if (isPermissionError(e)) throw e;
        }
      }
    } catch (e: any) {
      if (isPermissionError(e)) throw e;
    }
  }
  throw lastErr ?? new DOMException('No microphone found', 'NotFoundError');
}

async function openMicStream(): Promise<MediaStream> {
  try {
    return await tryMicPass();
  } catch (e: any) {
    if (isPermissionError(e)) throw e;
    // Brief pause for Bluetooth HFP / Windows audio service settling after sleep or device switch
    await new Promise(r => setTimeout(r, 450));
    return await tryMicPass();
  }
}

export class MicRecorder {
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sink: GainNode | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private chunks: Float32Array[] = [];
  private preRoll: Float32Array[] = [];
  private finished = false;
  private resolveEnd: ((r: RecordingEnd) => void) | null = null;

  /** Resolves once the utterance ends (or nothing was said). */
  async record(opts: RecorderOptions = {}): Promise<RecordingEnd> {
    const endSilenceMs = opts.endSilenceMs ?? 1300;
    const noSpeechTimeoutMs = opts.noSpeechTimeoutMs ?? 8000;
    const maxDurationMs = opts.maxDurationMs ?? 25000;
    const minLevel = opts.minLevel ?? 0.012;
    const startAfterMs = opts.startAfterMs ?? 120;
    const minSpeechMs = opts.minSpeechMs ?? 250;

    this.stream = await openMicStream();
    if (this.finished) {
      // Cancelled while the permission prompt / device was opening
      this.stream.getTracks().forEach(t => t.stop());
      return { reason: 'cancelled' };
    }

    const ctx = getAudioContext();
    await ctx.resume().catch(() => {});
    const rate = ctx.sampleRate;
    this.source = ctx.createMediaStreamSource(this.stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    this.processor = proc;
    // ScriptProcessor only runs while connected to the destination; keep it silent.
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    this.source.connect(proc);
    proc.connect(this.sink);
    this.sink.connect(ctx.destination);

    const frameMs = (2048 / rate) * 1000;
    const preRollFrames = Math.ceil(400 / frameMs);
    let elapsed = 0;
    let lastAudioAt = Date.now();
    let noiseFloor = 0.004;
    let calibrated = 0;
    let speaking = false;
    let speechMs = 0;
    let loudRun = 0;
    let silenceMs = 0;

    return new Promise<RecordingEnd>((resolve) => {
      this.resolveEnd = resolve;

      const onTrackEnded = () => {
        if (!this.finished) this.finish({ reason: 'no-speech' });
      };
      this.stream?.getAudioTracks().forEach(t => t.addEventListener('ended', onTrackEnded));

      // Guard against dead audio streams (e.g., headset disconnected mid-listen)
      this.watchdog = setInterval(() => {
        if (this.finished) return;
        const tracks = this.stream?.getAudioTracks() || [];
        const liveTrack = tracks.some(t => t.readyState === 'live');
        if (!liveTrack || Date.now() - lastAudioAt > 4000) {
          this.finish({ reason: 'no-speech' });
        }
      }, 1000);

      proc.onaudioprocess = (ev) => {
        if (this.finished) return;
        lastAudioAt = Date.now();
        const frame = new Float32Array(ev.inputBuffer.getChannelData(0));
        let sum = 0;
        for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
        const rms = Math.sqrt(sum / frame.length);
        elapsed += frameMs;
        opts.onLevel?.(Math.min(1, rms * 9));

        // Learn the room's noise level during the first ~250 ms, then keep adapting slowly
        if (calibrated < 250) {
          const sample = Math.min(rms, 0.04);
          noiseFloor = calibrated === 0 ? sample : noiseFloor * 0.7 + sample * 0.3;
          calibrated += frameMs;
        } else if (!speaking) {
          noiseFloor = noiseFloor * 0.97 + Math.min(rms, noiseFloor * 2) * 0.03;
        }
        const threshold = Math.max(minLevel, noiseFloor * 2.8);
        const loud = rms > threshold;

        if (!speaking) {
          this.preRoll.push(frame);
          if (this.preRoll.length > preRollFrames) this.preRoll.shift();
          loudRun = loud ? loudRun + frameMs : 0;
          // Sustained sound counts as speech, so clicks don't trigger it
          if (loudRun >= startAfterMs) {
            speaking = true;
            this.chunks.push(...this.preRoll);
            this.preRoll = [];
            opts.onSpeechStart?.();
          } else if (elapsed > noSpeechTimeoutMs) {
            this.finish({ reason: 'no-speech' });
          }
          return;
        }

        this.chunks.push(frame);
        speechMs += frameMs;
        silenceMs = loud ? 0 : silenceMs + frameMs;
        if (silenceMs >= endSilenceMs || speechMs >= maxDurationMs) {
          if (speechMs - silenceMs < minSpeechMs) {
            this.finish({ reason: 'no-speech' });
          } else {
            const wavBase64 = encodeWav(this.chunks, rate);
            this.finish({ reason: 'speech', wavBase64, durationMs: speechMs });
          }
        }
      };
    });
  }

  /** Stop now and send what was captured so far. */
  stopAndSend() {
    if (this.finished) return;
    if (this.chunks.length === 0) {
      this.finish({ reason: 'no-speech' });
      return;
    }
    const rate = getAudioContext().sampleRate;
    this.finish({ reason: 'speech', wavBase64: encodeWav(this.chunks, rate), durationMs: 0 });
  }

  cancel() {
    this.finish({ reason: 'cancelled' });
  }

  private finish(result: RecordingEnd) {
    if (this.finished) return;
    this.finished = true;
    if (this.watchdog) { clearInterval(this.watchdog); this.watchdog = null; }
    try { if (this.processor && 'onaudioprocess' in this.processor) this.processor.onaudioprocess = null; } catch { /* ignore */ }
    try { this.source?.disconnect(); } catch { /* ignore */ }
    try { this.processor?.disconnect(); } catch { /* ignore */ }
    try { this.sink?.disconnect(); } catch { /* ignore */ }
    this.stream?.getTracks().forEach(t => t.stop());
    this.chunks = [];
    this.preRoll = [];
    this.resolveEnd?.(result);
    this.resolveEnd = null;
  }
}

// 16 kHz mono 16-bit WAV: small, and a format Gemini accepts for audio input.
function encodeWav(chunks: Float32Array[], inputRate: number): string {
  let length = 0;
  for (const c of chunks) length += c.length;
  const merged = new Float32Array(length);
  let offset = 0;
  for (const c of chunks) { merged.set(c, offset); offset += c.length; }

  const ratio = inputRate / TARGET_RATE;
  const outLength = Math.floor(merged.length / ratio);
  const pcm = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    // Average the source samples that fall into this output sample (simple low-pass)
    const start = Math.floor(i * ratio);
    const end = Math.min(merged.length, Math.floor((i + 1) * ratio));
    let acc = 0;
    for (let j = start; j < end; j++) acc += merged[j];
    const s = Math.max(-1, Math.min(1, acc / Math.max(1, end - start)));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return bytesToBase64(new Uint8Array(wavFromPcm(pcm, TARGET_RATE)));
}

function wavFromPcm(pcm: Int16Array, sampleRate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(buffer);
  const writeStr = (o: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  new Int16Array(buffer, 44).set(pcm);
  return buffer;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + step)));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* --------------------------------------------------------------------------
   Playback through the shared context, with a live level for the orb
   -------------------------------------------------------------------------- */

export interface Playback {
  done: Promise<void>;
  stop: () => void;
}

export async function playAudio(bytes: Uint8Array, mimeType: string, onLevel?: (l: number) => void): Promise<Playback> {
  const ctx = getAudioContext();
  await ctx.resume().catch(() => {});

  let buffer: AudioBuffer;
  const isPcm = /audio\/(l16|pcm)/i.test(mimeType);
  if (isPcm) {
    // Raw little-endian 16-bit PCM (what Gemini TTS returns)
    const pcmRate = parseInt((mimeType.match(/rate=(\d+)/) || [])[1] || '24000', 10);
    const aligned = bytes.byteOffset % 2 === 0 ? bytes : bytes.slice();
    const samples = new Int16Array(aligned.buffer, aligned.byteOffset, Math.floor(aligned.byteLength / 2));
    buffer = ctx.createBuffer(1, samples.length, pcmRate);
    const ch = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) ch[i] = samples[i] / 0x8000;
  } else {
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    buffer = await ctx.decodeAudioData(copy);
  }

  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.6;
  src.connect(analyser);
  analyser.connect(ctx.destination);

  const data = new Uint8Array(analyser.fftSize);
  let raf = 0;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
    onLevel?.(Math.min(1, Math.sqrt(sum / data.length) * 4));
    raf = requestAnimationFrame(tick);
  };

  const done = new Promise<void>((resolve) => {
    src.onended = () => {
      stopped = true;
      cancelAnimationFrame(raf);
      onLevel?.(0);
      try { src.disconnect(); analyser.disconnect(); } catch { /* ignore */ }
      resolve();
    };
  });

  src.start();
  tick();

  return {
    done,
    stop: () => { try { src.stop(); } catch { /* already stopped */ } },
  };
}
