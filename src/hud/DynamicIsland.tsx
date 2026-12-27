import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { MicRecorder, base64ToBytes, playAudio, playShazSound, type Playback } from '../lib/audio';
import { invokeShaz, onShaz, sendShaz } from '../lib/ipc';
import './dynamicIsland.css';

type Status = 'idle' | 'listening' | 'processing' | 'speaking' | 'error';
type Provider = 'auto' | 'gemini' | 'claude' | 'openai' | 'ollama';

interface MirroredState {
  status: Status;
  text?: string;
  wake?: boolean;
  muted?: boolean;
  language?: string;
}

interface ToolStep {
  id: string;
  tool: string;
  state: 'running' | 'done' | 'confirm';
  label: string;
}

interface ClipboardSnapshot {
  text: string;
  preview: string;
  kind: 'text' | 'code' | 'error' | 'url' | 'empty';
  appName?: string;
  at?: number;
}

interface WorkspacePreset {
  id: string;
  name: string;
  description?: string;
}

const DRAG_THRESHOLD = 4;
const PROVIDERS: { id: Provider; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'claude', label: 'Claude' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'ollama', label: 'Ollama' },
];

export function DynamicIsland() {
  const [mirrored, setMirrored] = useState<MirroredState>({ status: 'idle', wake: false, muted: false, language: 'tr-TR' });
  const [hudStatus, setHudStatus] = useState<Status>('idle');
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [level, setLevel] = useState(0);
  const [now, setNow] = useState(() => new Date());

  const [input, setInput] = useState('');
  const [attachScreen, setAttachScreen] = useState(false);
  const [lastPrompt, setLastPrompt] = useState('');
  const [replyText, setReplyText] = useState('');
  const [replyMeta, setReplyMeta] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [toolSteps, setToolSteps] = useState<ToolStep[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [hasApiKey, setHasApiKey] = useState(true);
  const [quickKey, setQuickKey] = useState('');
  const [mainLoaded, setMainLoaded] = useState(false);
  const [voiceReply, setVoiceReply] = useState(true);
  const [language, setLanguage] = useState<'tr-TR' | 'en-US'>('tr-TR');
  const [provider, setProvider] = useState<Provider>('auto');
  const [activeApp, setActiveApp] = useState('');
  const [clip, setClip] = useState<ClipboardSnapshot | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspacePreset[]>([]);
  const [mcpToolCount, setMcpToolCount] = useState(0);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean; id: number } | null>(null);
  const recorderRef = useRef<MicRecorder | null>(null);
  const playbackRef = useRef<Playback | null>(null);
  const voiceReplyRef = useRef(voiceReply);
  voiceReplyRef.current = voiceReply;
  const languageRef = useRef(language);
  languageRef.current = language;
  const providerRef = useRef(provider);
  providerRef.current = provider;

  const tr = language === 'tr-TR';
  const t = useCallback((a: string, b: string) => (tr ? a : b), [tr]);

  const stopPlayback = useCallback(() => {
    try { playbackRef.current?.stop(); } catch { /* ignore */ }
    playbackRef.current = null;
  }, []);

  const stopRecording = useCallback(() => {
    try { recorderRef.current?.stopAndSend(); } catch { /* ignore */ }
  }, []);

  const cancelAll = useCallback(() => {
    stopPlayback();
    try { recorderRef.current?.cancel(); } catch { /* ignore */ }
    recorderRef.current = null;
    void invokeShaz('hud-abort');
    void invokeShaz('audio-unduck', true);
    sendShaz('mini-action', 'stop');
    setHudStatus('idle');
    setLevel(0);
  }, [stopPlayback]);

  const setExpandedSynced = useCallback((next: boolean, focus = true) => {
    setExpanded(next);
    void invokeShaz('hud-set-expanded', { expanded: next, focus });
    if (next && focus) {
      setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, []);

  const speakHudReply = useCallback(async (text: string) => {
    if (!voiceReplyRef.current || !text.trim()) return;
    stopPlayback();
    setHudStatus('speaking');
    void invokeShaz('audio-duck');
    try {
      const b64 = await invokeShaz<string | null>('hud-tts', {
        text: text.slice(0, 800),
        voice: languageRef.current === 'tr-TR' ? 'tr-TR-AhmetNeural' : 'en-US-AndrewMultilingualNeural',
        rate: 1.05,
        pitch: 1.0,
      });
      if (!b64) {
        setHudStatus('idle');
        return;
      }
      const bytes = base64ToBytes(b64);
      const pb = await playAudio(bytes, 'audio/mpeg', (lvl) => setLevel(lvl));
      playbackRef.current = pb;
      await pb.done;
    } catch {
      // silent fallback
    } finally {
      playbackRef.current = null;
      setLevel(0);
      void invokeShaz('audio-unduck', false);
      setHudStatus((prev) => (prev === 'speaking' ? 'idle' : prev));
    }
  }, [stopPlayback]);

  const submitPrompt = useCallback(async (promptText: string, withScreen = false) => {
    const clean = promptText.trim();
    if (!clean) return;
    stopPlayback();
    setExpandedSynced(true, true);
    setErrorMsg('');
    setPendingConfirm(null);
    setToolSteps([]);
    setReplyText('');
    setReplyMeta('');
    setLastPrompt(clean);
    setInput('');
    setAttachScreen(false);
    setHudStatus('processing');

    const res = await invokeShaz<{ ok: boolean; text?: string; error?: string; provider?: string; model?: string }>('hud-ask', {
      text: clean,
      includeScreen: withScreen,
      providerOverride: providerRef.current,
    });
    if (res?.ok && res.text) {
      if (res.provider && res.model) setReplyMeta(`${res.provider} · ${res.model}`);
      if (voiceReplyRef.current) void speakHudReply(res.text);
    }
  }, [setExpandedSynced, speakHudReply, stopPlayback]);

  const startHudVoice = useCallback(async () => {
    if (hudStatus === 'listening') {
      stopRecording();
      return;
    }
    if (hudStatus === 'processing' || hudStatus === 'speaking') {
      cancelAll();
      return;
    }

    stopPlayback();
    setExpandedSynced(true, true);
    setErrorMsg('');
    setPendingConfirm(null);
    setToolSteps([]);
    setHudStatus('listening');
    void invokeShaz('audio-duck');
    playShazSound('start');

    const rec = new MicRecorder();
    recorderRef.current = rec;
    try {
      const recording = await rec.record({
        onLevel: (l) => setLevel(l),
        endSilenceMs: 900,
        noSpeechTimeoutMs: 8000,
        maxDurationMs: 22000,
        startAfterMs: 100,
      });
      recorderRef.current = null;
      setLevel(0);
      if (recording.reason !== 'speech') {
        void invokeShaz('audio-unduck', false);
        setHudStatus('idle');
        return;
      }
      playShazSound('process');
      setHudStatus('processing');
      setReplyText('');
      const withScreen = attachScreen;
      setAttachScreen(false);
      const res = await invokeShaz<{ ok: boolean; text?: string; transcript?: string; error?: string; provider?: string; model?: string }>('hud-voice-ask', {
        wavBase64: recording.wavBase64,
        includeScreen: withScreen,
        providerOverride: providerRef.current,
      });
      if (res?.transcript) setLastPrompt(res.transcript);
      if (res?.provider && res?.model) setReplyMeta(`${res.provider} · ${res.model}`);
      if (res?.ok && res.text && voiceReplyRef.current) {
        void speakHudReply(res.text);
      } else {
        void invokeShaz('audio-unduck', false);
      }
    } catch (e: any) {
      recorderRef.current = null;
      setLevel(0);
      void invokeShaz('audio-unduck', true);
      setHudStatus('error');
      setErrorMsg(e?.name === 'NotAllowedError'
        ? t('Mikrofon izni verilmedi.', 'Microphone permission denied.')
        : (e?.message || t('Mikrofon başlatılamadı.', 'Could not start microphone.')));
    }
  }, [attachScreen, cancelAll, hudStatus, setExpandedSynced, speakHudReply, stopPlayback, stopRecording, t]);

  // Hydrate HUD state
  useEffect(() => {
    void invokeShaz<any>('hud-get-state').then((data) => {
      if (!data) return;
      setHasApiKey(!!data.hasApiKey);
      setMainLoaded(!!data.mainLoaded);
      if (Array.isArray(data.workspaces)) setWorkspaces(data.workspaces);
      if (typeof data.mcpToolCount === 'number') setMcpToolCount(data.mcpToolCount);
      if (data.context?.activeApp && data.context.activeApp !== 'Desktop') {
        setActiveApp(data.context.activeApp);
      }
      if (data.context?.clipboardPreview) {
        setClip({
          text: data.context.clipboardPreview,
          preview: data.context.clipboardPreview,
          kind: data.context.clipboardKind || 'text',
        });
      }
      if (data.settings) {
        setVoiceReply(data.settings.hudVoiceReply !== false);
        if (data.settings.language === 'tr-TR' || data.settings.language === 'en-US') setLanguage(data.settings.language);
        if (data.settings.aiProvider) setProvider(data.settings.aiProvider);
      }
      if (data.lastState) setMirrored(data.lastState);
    });
  }, []);

  // IPC subscriptions
  useEffect(() => {
    const unsubs = [
      onShaz('shaz-state', (s: MirroredState) => {
        setMirrored(s);
        if (s?.language === 'tr-TR' || s?.language === 'en-US') setLanguage(s.language);
      }),
      onShaz('shaz-level', (l: number) => {
        if (!recorderRef.current && !playbackRef.current) setLevel(l);
      }),
      onShaz('app-settings-changed', (s: any) => {
        if (typeof s?.hudVoiceReply === 'boolean') setVoiceReply(s.hudVoiceReply);
        if (s?.language === 'tr-TR' || s?.language === 'en-US') setLanguage(s.language);
        if (s?.aiProvider) setProvider(s.aiProvider);
        if (s?.secretFlags) {
          setHasApiKey(!!(s.secretFlags.geminiApiKey || s.secretFlags.openaiApiKey || s.secretFlags.anthropicApiKey || s.aiProvider === 'ollama'));
        }
      }),
      onShaz('hud-main-window-state', (s: { loaded: boolean }) => setMainLoaded(!!s?.loaded)),
      onShaz('context-updated', (ctx: { appName?: string }) => {
        if (ctx?.appName && ctx.appName !== 'Desktop' && ctx.appName !== 'Shaz') setActiveApp(ctx.appName);
      }),
      onShaz('clipboard-updated', (c: ClipboardSnapshot) => {
        if (c?.preview) setClip(c);
      }),
      onShaz('hud-toggle-expand', (opts: { force?: boolean; toggle?: boolean; mode?: string }) => {
        setExpanded((prev) => {
          const next = opts?.force ? true : !prev;
          void invokeShaz('hud-set-expanded', { expanded: next, focus: next });
          if (next) {
            setTimeout(() => {
              if (opts?.mode === 'voice') void startHudVoice();
              else inputRef.current?.focus();
            }, 40);
          }
          return next;
        });
      }),
      onShaz('hud-status', (s: { status: Status; text?: string; prompt?: string }) => {
        if (s?.status) setHudStatus(s.status);
        if (s?.prompt) setLastPrompt(s.prompt);
      }),
      onShaz('hud-stream-chunk', (c: { fullText: string }) => {
        if (typeof c?.fullText === 'string') setReplyText(c.fullText);
      }),
      onShaz('hud-stream-end', (e: { text: string; provider?: string; model?: string }) => {
        if (typeof e?.text === 'string') setReplyText(e.text);
        if (e?.provider && e?.model) setReplyMeta(`${e.provider} · ${e.model}`);
        setHasApiKey(true);
      }),
      onShaz('hud-tool-step', (step: { tool: string; state: 'running' | 'done' | 'confirm'; label: string }) => {
        setToolSteps((prev) => {
          const idx = prev.findIndex((p) => p.tool === step.tool && p.state === 'running');
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = { ...copy[idx], state: step.state, label: step.label };
            return copy;
          }
          return [...prev.slice(-4), { id: `${step.tool}-${Date.now()}`, ...step }];
        });
      }),
      onShaz('hud-confirm-needed', (c: { description: string }) => {
        setPendingConfirm(c?.description || t('İşlemi onaylıyor musunuz?', 'Confirm action?'));
      }),
      onShaz('hud-error', (err: { message: string; kind?: string }) => {
        setErrorMsg(err?.message || t('Bir hata oluştu.', 'An error occurred.'));
        if (err?.kind === 'auth') setHasApiKey(false);
      }),
    ];
    return () => unsubs.forEach((fn) => fn());
  }, [startHudVoice, t]);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (hudStatus === 'listening' || hudStatus === 'processing' || hudStatus === 'speaking') cancelAll();
      else if (expanded) setExpandedSynced(false, false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cancelAll, expanded, hudStatus, setExpandedSynced]);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const sendSize = () => {
      const r = el.getBoundingClientRect();
      sendShaz('mini-resize', { width: Math.ceil(r.width) + 2, height: Math.ceil(r.height) + 2 });
    };
    sendSize();
    const ro = new ResizeObserver(sendSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [expanded]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, input, select, textarea, a')) return;
    drag.current = { x: e.screenX, y: e.screenY, moved: false, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.screenX - d.x;
    const dy = e.screenY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    if (!d.moved) {
      d.moved = true;
      setDragging(true);
      sendShaz('mini-move-start');
    }
    d.x = e.screenX;
    d.y = e.screenY;
    sendShaz('mini-move');
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (!d) return;
    if (d.moved) {
      setDragging(false);
      sendShaz('mini-move-end');
    } else if (!expanded) {
      setExpandedSynced(true, true);
    }
  };

  const stopProp = {
    onPointerDown: (e: ReactPointerEvent) => e.stopPropagation(),
    onPointerUp: (e: ReactPointerEvent) => e.stopPropagation(),
  };

  const effectiveStatus: Status = hudStatus !== 'idle' ? hudStatus : mirrored.status;
  const isBusy = effectiveStatus === 'listening' || effectiveStatus === 'processing' || effectiveStatus === 'speaking';
  const time = now.toLocaleTimeString(tr ? 'tr-TR' : 'en-US', { hour: '2-digit', minute: '2-digit' });

  const pillCaption = (() => {
    if (effectiveStatus === 'listening') return mirrored.text || t('Dinliyorum…', 'Listening…');
    if (effectiveStatus === 'processing') return t('Düşünüyor…', 'Thinking…');
    if (effectiveStatus === 'speaking') return replyText || mirrored.text || t('Yanıtlıyor…', 'Speaking…');
    if (effectiveStatus === 'error') return errorMsg || mirrored.text || t('Hata', 'Error');
    return mirrored.text || '';
  })();

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitPrompt(input, attachScreen);
    }
  };

  const handleSaveQuickKey = async () => {
    const clean = quickKey.trim();
    if (!clean) return;
    await invokeShaz('set-secret', { key: 'geminiApiKey', value: clean });
    setQuickKey('');
    setHasApiKey(true);
    setErrorMsg('');
    setHudStatus('idle');
    setTimeout(() => inputRef.current?.focus(), 40);
  };

  const handleConfirm = async (allow: boolean) => {
    setPendingConfirm(null);
    const res = await invokeShaz<{ ok: boolean; message?: string }>('hud-confirm', { allow });
    if (res?.message) setReplyText(res.message);
    setHudStatus('idle');
  };

  const handleCopy = async () => {
    if (!replyText) return;
    try {
      await navigator.clipboard.writeText(replyText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { /* ignore */ }
  };

  const cycleProvider = async () => {
    const idx = PROVIDERS.findIndex((p) => p.id === provider);
    const next = PROVIDERS[(idx + 1) % PROVIDERS.length].id;
    setProvider(next);
    await invokeShaz('set-app-settings', { aiProvider: next });
  };

  const runClipboardAction = (action: 'translate' | 'explain' | 'summarize' | 'fix') => {
    if (!clip?.text) return;
    const prompts = {
      translate: t(`Panodaki bu metni doğal Türkçeye çevir:\n\n${clip.text}`, `Translate this clipboard text cleanly:\n\n${clip.text}`),
      explain: t(`Panodaki bu içeriği kısa ve anlaşılır biçimde açıkla:\n\n${clip.text}`, `Explain this clipboard content concisely:\n\n${clip.text}`),
      summarize: t(`Panodaki bu metni 2-3 maddede özetle:\n\n${clip.text}`, `Summarize this clipboard text in 2-3 bullets:\n\n${clip.text}`),
      fix: t(`Panodaki bu hata veya kodu incele ve kesin çözümü ver:\n\n${clip.text}`, `Inspect this error or code and give the fix:\n\n${clip.text}`),
    };
    void submitPrompt(prompts[action], false);
  };

  const runWorkspace = async (ws: WorkspacePreset) => {
    setHudStatus('processing');
    const res = await invokeShaz<{ ok: boolean; message?: string }>('workspace-activate', ws.id);
    setReplyText(res?.message || `${ws.name} açıldı.`);
    setLastPrompt(ws.name);
    setHudStatus('idle');
  };

  const toggleVoiceReply = async () => {
    const next = !voiceReply;
    setVoiceReply(next);
    if (!next) stopPlayback();
    await invokeShaz('set-app-settings', { hudVoiceReply: next });
  };

  const renderLeadOrb = () => {
    if (effectiveStatus === 'processing') {
      return <span className="di-dots"><i /><i /><i /></span>;
    }
    if (effectiveStatus === 'listening' || effectiveStatus === 'speaking') {
      return (
        <span className="di-wave">
          {[0.55, 0.9, 1, 0.78, 0.5].map((w, i) => (
            <i key={i} style={{ height: `${Math.max(4, Math.min(16, 4 + level * 26 * w))}px` }} />
          ))}
        </span>
      );
    }
    return <span className={`di-orb ${mirrored.wake && !mirrored.muted ? 'awake' : ''}`} />;
  };

  return (
    <div className="di-root" ref={rootRef}>
      {!expanded ? (
        <div
          className={`di-pill ${effectiveStatus} ${dragging ? 'dragging' : ''}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => { drag.current = null; setDragging(false); }}
          title={t('Komut barını aç (Alt+Space) • Taşımak için sürükle', 'Expand command bar (Alt+Space) • Drag to move')}
        >
          <span className="di-lead">{renderLeadOrb()}</span>

          <span className="di-pill-text">
            <span className="di-brand">Shaz</span>
            {pillCaption ? (
              <span className="di-pill-caption">{pillCaption}</span>
            ) : (
              <span className="di-time">{time}</span>
            )}
          </span>

          <span className="di-pill-actions" {...stopProp}>
            <button
              className="di-icon-btn"
              onClick={() => void submitPrompt(t('Ekranda ne görüyorsun? Kısaca özetle ve yardımcı olabileceğin bir şey varsa söyle.', 'What is on my screen? Summarize briefly.'), true)}
              title={t('Ekranı analiz et', 'Analyze screen')}
              aria-label={t('Ekranı analiz et', 'Analyze screen')}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2.5" y="4" width="19" height="13" rx="2" />
                <path d="M8.5 20.5h7M12 17v3.5" />
              </svg>
            </button>

            <button
              className={`di-icon-btn talk ${isBusy ? 'stop' : ''}`}
              onClick={() => (isBusy ? cancelAll() : void startHudVoice())}
              title={isBusy ? t('Durdur', 'Stop') : t('Sesli konuş', 'Voice command')}
              aria-label={isBusy ? t('Durdur', 'Stop') : t('Sesli konuş', 'Voice command')}
            >
              {isBusy ? (
                <svg width="9" height="9" viewBox="0 0 10 10"><rect width="10" height="10" rx="2" fill="currentColor" /></svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                  <path d="M4 11v2M8 8v8M12 4v16M16 7v10M20 10v4" />
                </svg>
              )}
            </button>

            <button
              className="di-icon-btn"
              onClick={() => sendShaz('mini-action', 'open')}
              title={t('Tam 3D Shaz’ı aç', 'Open Full 3D Shaz')}
              aria-label={t('Tam 3D Shaz’ı aç', 'Open Full 3D Shaz')}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
              </svg>
            </button>
          </span>
        </div>
      ) : (
        <div className={`di-card ${effectiveStatus} ${dragging ? 'dragging' : ''}`}>
          <div
            className="di-header"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => { drag.current = null; setDragging(false); }}
          >
            <div className="di-header-left">
              <span className="di-lead">{renderLeadOrb()}</span>
              <span className="di-brand">Shaz</span>
              <span className={`di-badge ${mainLoaded ? 'linked' : 'lite'}`}>
                {mainLoaded ? t('3D Bağlı', '3D Linked') : t('Hafif Mod', 'Lite')}
              </span>
              {activeApp && <span className="di-context-pill" title={t('Aktif uygulama bağlamı', 'Active app context')}>{activeApp}</span>}
              {mcpToolCount > 0 && <span className="di-mcp-pill">MCP {mcpToolCount}</span>}
            </div>

            <div className="di-header-actions" {...stopProp}>
              <button
                className="di-provider-btn"
                onClick={() => void cycleProvider()}
                title={t('Yapay zeka motorunu değiştir (Auto / Gemini / Claude / OpenAI / Ollama)', 'Switch AI provider')}
              >
                {PROVIDERS.find((p) => p.id === provider)?.label || 'Auto'}
              </button>

              <button
                className={`di-mini-ctrl ${voiceReply ? 'on' : ''}`}
                onClick={() => void toggleVoiceReply()}
                title={voiceReply ? t('Sesli yanıt açık', 'Voice reply on') : t('Sesli yanıt kapalı', 'Voice reply off')}
              >
                {voiceReply ? (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                  </svg>
                ) : (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <line x1="23" y1="9" x2="17" y2="15" />
                    <line x1="17" y1="9" x2="23" y2="15" />
                  </svg>
                )}
              </button>

              <button
                className="di-mini-ctrl"
                onClick={() => sendShaz('mini-action', 'open')}
                title={t('Tam 3D Arayüzü Aç (Alt+Shift+Space)', 'Open Full 3D UI')}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                </svg>
              </button>

              <button
                className="di-mini-ctrl"
                onClick={() => setExpandedSynced(false, false)}
                title={t('Küçült (Esc)', 'Collapse (Esc)')}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                  <path d="M18 15l-6-6-6 6" />
                </svg>
              </button>
            </div>
          </div>

          {!hasApiKey ? (
            <div className="di-key-box">
              <div className="di-key-title">
                {t('Gemini API anahtarınızı ekleyin (DPAPI şifreli) veya üstten Ollama seçin', 'Add your Gemini API key (DPAPI encrypted) or switch to Ollama above')}
              </div>
              <div className="di-key-row">
                <input
                  type="password"
                  className="di-input"
                  value={quickKey}
                  onChange={(e) => setQuickKey(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void handleSaveQuickKey(); }}
                  placeholder="AIza..."
                  autoFocus
                />
                <button className="di-primary-btn" onClick={() => void handleSaveQuickKey()} disabled={!quickKey.trim()}>
                  {t('Kaydet', 'Save')}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="di-input-wrap">
                <button
                  className={`di-chip-toggle ${attachScreen ? 'active' : ''}`}
                  onClick={() => setAttachScreen((v) => !v)}
                  title={t('Ekran görüntüsünü soruya ekle', 'Attach screen')}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="2.5" y="4" width="19" height="13" rx="2" />
                    <path d="M8.5 20.5h7M12 17v3.5" />
                  </svg>
                  <span>{t('Ekran', 'Screen')}</span>
                </button>

                <input
                  ref={inputRef}
                  className="di-input"
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleInputKeyDown}
                  placeholder={effectiveStatus === 'listening'
                    ? t('Dinliyorum… konuşun', 'Listening… speak now')
                    : t('Shaz’a sor, komut ver veya MCP aracı çalıştır…', 'Ask Shaz, run OS or MCP commands…')}
                />

                <button
                  className={`di-action-circle ${effectiveStatus === 'listening' ? 'recording' : ''}`}
                  onClick={() => void startHudVoice()}
                  title={effectiveStatus === 'listening' ? t('Kaydı gönder', 'Send voice') : t('Sesli sor', 'Voice input')}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <rect x="9" y="2.5" width="6" height="12" rx="3" />
                    <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
                  </svg>
                </button>

                {isBusy ? (
                  <button className="di-action-circle stop" onClick={cancelAll} title={t('Durdur (Esc)', 'Stop (Esc)')}>
                    <svg width="10" height="10" viewBox="0 0 10 10"><rect width="10" height="10" rx="2" fill="currentColor" /></svg>
                  </button>
                ) : (
                  <button
                    className="di-action-circle send"
                    onClick={() => void submitPrompt(input, attachScreen)}
                    disabled={!input.trim()}
                    title={t('Gönder (Enter)', 'Send (Enter)')}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M5 12h14M13 5l7 7-7 7" />
                    </svg>
                  </button>
                )}
              </div>

              {/* Smart Clipboard Quick-Action Bar */}
              {clip?.preview && !replyText && !pendingConfirm && (
                <div className="di-clip-bar">
                  <span className="di-clip-preview" title={clip.preview}>
                    {t('Pano:', 'Clip:')} {clip.preview}
                  </span>
                  <span className="di-clip-actions">
                    <button className="di-clip-btn" onClick={() => runClipboardAction('translate')}>{t('Çevir', 'Translate')}</button>
                    <button className="di-clip-btn" onClick={() => runClipboardAction('explain')}>{t('Açıkla', 'Explain')}</button>
                    <button className="di-clip-btn" onClick={() => runClipboardAction(clip.kind === 'code' || clip.kind === 'error' ? 'fix' : 'summarize')}>
                      {clip.kind === 'code' || clip.kind === 'error' ? t('Çöz', 'Fix') : t('Özetle', 'Summarize')}
                    </button>
                  </span>
                </div>
              )}

              {/* Quick Actions + Workspaces */}
              {!replyText && !errorMsg && toolSteps.length === 0 && !pendingConfirm && (
                <div className="di-quick-row">
                  <button className="di-quick-chip" onClick={() => void submitPrompt(t('Ekranda ne görüyorsun? Kısaca özetle.', 'What is on my screen? Summarize briefly.'), true)}>
                    {t('Ekranı Analiz Et', 'Analyze Screen')}
                  </button>
                  <button className="di-quick-chip" onClick={() => void submitPrompt(t('Sistem durumunu kontrol et.', 'Check system status.'), false)}>
                    {t('Sistem', 'System')}
                  </button>
                  {workspaces.slice(0, 2).map((ws) => (
                    <button key={ws.id} className="di-quick-chip ws" onClick={() => void runWorkspace(ws)}>
                      {ws.name}
                    </button>
                  ))}
                  <button className="di-quick-chip" onClick={() => void invokeShaz('os-tile-windows')}>
                    {t('Yan Yana Hizala', 'Tile Windows')}
                  </button>
                </div>
              )}

              {toolSteps.length > 0 && (
                <div className="di-steps">
                  {toolSteps.map((s) => (
                    <span key={s.id} className={`di-step-pill ${s.state}`}>
                      <span className="di-step-dot" />
                      <span>{s.label}</span>
                    </span>
                  ))}
                </div>
              )}

              {pendingConfirm && (
                <div className="di-confirm-box">
                  <div className="di-confirm-text">{pendingConfirm}</div>
                  <div className="di-confirm-actions">
                    <button className="di-primary-btn" onClick={() => void handleConfirm(true)}>
                      {t('Onayla', 'Confirm')}
                    </button>
                    <button className="di-ghost-btn" onClick={() => void handleConfirm(false)}>
                      {t('İptal', 'Cancel')}
                    </button>
                  </div>
                </div>
              )}

              {errorMsg && <div className="di-error">{errorMsg}</div>}

              {replyText && (
                <div className="di-response">
                  {lastPrompt && <div className="di-prompt-echo">{lastPrompt}</div>}
                  <div className="di-response-body">{replyText}</div>
                  <div className="di-response-footer">
                    {replyMeta && <span className="di-meta-tag">{replyMeta}</span>}
                    <div className="di-footer-right">
                      <button className="di-footer-btn" onClick={() => void handleCopy()}>
                        {copied ? t('Kopyalandı ✓', 'Copied ✓') : t('Kopyala', 'Copy')}
                      </button>
                      <button
                        className="di-footer-btn"
                        onClick={() => {
                          setReplyText('');
                          setReplyMeta('');
                          setLastPrompt('');
                          setToolSteps([]);
                          setErrorMsg('');
                          void invokeShaz('hud-clear');
                        }}
                      >
                        {t('Temizle', 'Clear')}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default DynamicIsland;
