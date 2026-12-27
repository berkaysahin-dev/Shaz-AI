import { useState, useEffect, useRef, useCallback, type ReactNode, type CSSProperties } from 'react';
import { motion, AnimatePresence, MotionConfig, useSpring, useTransform } from 'framer-motion';
import { QRCodeSVG } from 'qrcode.react';
import { Canvas } from '@react-three/fiber';
import { Orb, type OrbMotion } from './components/Orb';
import { OrbGalaxy } from './components/OrbGalaxy';
import { OrbPlasma } from './components/OrbPlasma';
import { CommandCenterModal } from './components/CommandCenterModal';
import { HandSkeletonHud, AirVolumeDial, HandCalibrationOverlay } from './components/HandProOverlay';
import { SpatialWheel, SpatialFilesPanel, GestureDock, type WheelMenu, type QuickFileItem } from './components/SpatialHub';
import { RoutinesEditor, DEFAULT_ROUTINES } from './components/RoutinesEditor';
import type { Routine } from './hooks/useShaz';
import { useShaz, playShazSound, GEMINI_VOICES, EDGE_VOICES, type ShazLanguage, type VoiceEngine, type UiToolHandler } from './hooks/useShaz';
import { VideoPanel } from './components/VideoPanel';
import { NewsPanel, storiesFor } from './components/NewsPanel';
import { searchYouTube, type PlayerCommand, type YouTubeVideo } from './lib/youtube';
import { loadNewsBrief, cachedBrief, categoryLabel, type NewsBrief, type NewsCategory, type NewsStory } from './lib/news';
import { useCameraStream } from './hooks/useCameraStream';
import { useHandGestures, useHandState, type Gesture, type HandStore } from './hooks/useHandGestures';
import { invokeShaz, isElectronApp as checkElectronApp, onShaz, openExternalUrl, sendShaz } from './lib/ipc';

// Viewport width, for the few layout decisions CSS can't make (animated panel width)
function useViewportWidth() {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setW(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return w;
}

// Apple-style ring gauge (Activity / Batteries widget look)
function levelColor(value: number) {
  if (value >= 90) return '#ff453a';
  if (value >= 70) return '#ff9f0a';
  return '#30d158';
}

function Gauge({ value, label, detail }: { value: number; label: string; detail: string }) {
  const size = 58;
  const stroke = 6;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, value));
  const color = levelColor(pct);

  // One spring drives both the arc and the number, so they always agree
  // and glide between samples instead of jumping.
  const spring = useSpring(pct, { bounce: 0, duration: 1.2 });
  useEffect(() => { spring.set(pct); }, [pct, spring]);
  const dashOffset = useTransform(spring, v => c * (1 - v / 100));
  const shown = useTransform(spring, v => Math.round(v));

  return (
    <div className="gauge">
      <div className="gauge-ring" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeOpacity={0.18} strokeWidth={stroke} />
          <motion.circle
            className="gauge-arc"
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={c}
            style={{ strokeDashoffset: dashOffset }}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        </svg>
        <span className="gauge-value"><motion.span>{shown}</motion.span><small>%</small></span>
      </div>
      <span className="gauge-label">{label}</span>
      <span className="gauge-detail">{detail}</span>
    </div>
  );
}

export function App() {
  // Read persisted settings synchronously; in Electron hydrate/migrate from Windows DPAPI safeStorage
  const [apiKey, setApiKey] = useState(() => localStorage.getItem('shaz_api_key') || '');
  const [language, setLanguage] = useState<ShazLanguage>(() => (localStorage.getItem('shaz_language') as ShazLanguage) || 'tr-TR');
  const [showSettings, setShowSettings] = useState(() => !checkElectronApp() && !localStorage.getItem('shaz_api_key'));
  const [hasSavedKey, setHasSavedKey] = useState(() => !!localStorage.getItem('shaz_api_key'));
  const savedKeyRef = useRef(apiKey);
  const [showQR, setShowQR] = useState(false);
  const [showCamera, setShowCamera] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [showRoutines, setShowRoutines] = useState(false);
  const [showCommandCenter, setShowCommandCenter] = useState(false);
  // Custom commands ("Wake Up Shaz" → greet and open Brave, …), kept on this device
  const [routines, setRoutines] = useState<Routine[]>(() => {
    try {
      const saved = localStorage.getItem('shaz_routines');
      if (saved) return JSON.parse(saved);
    } catch { /* corrupt value: fall back to the example */ }
    return DEFAULT_ROUTINES;
  });
  useEffect(() => {
    try { localStorage.setItem('shaz_routines', JSON.stringify(routines)); } catch { /* storage full */ }
  }, [routines]);
  // Orb look: the new galaxy, or the original ("classic") one kept as a fallback
  const [orbStyle, setOrbStyleState] = useState<'plasma' | 'galaxy' | 'classic'>(() => {
    const saved = localStorage.getItem('shaz_orb_style');
    if (saved === 'classic' || saved === 'galaxy' || saved === 'plasma') return saved;
    return 'plasma';
  });
  const setOrbStyle = (v: 'plasma' | 'galaxy' | 'classic') => { setOrbStyleState(v); localStorage.setItem('shaz_orb_style', v); };
  const [showChat, setShowChat] = useState(() => window.innerWidth >= 1100);
  const [showSidebar, setShowSidebar] = useState(false);
  const [connTest, setConnTest] = useState<{ state: 'idle' | 'testing' | 'ok' | 'fail'; message: string }>({ state: 'idle', message: '' });
  const vw = useViewportWidth();
  const isNarrow = vw < 860;
  const isPhone = vw < 560;
  const [activeApp, setActiveApp] = useState<string | null>(null);
  const [qrData, setQrData] = useState<{ url: string; ip: string; port: number } | null>(null);
  const [textInput, setTextInput] = useState('');
  const [notes, setNotes] = useState<{ id: string; text: string; date: string }[]>([]);
  const [newNoteText, setNewNoteText] = useState('');
  
  // Real-time system performance & historical sparkline tracking
  const [systemStats, setSystemStats] = useState<{ cpuUsage: number; memUsage: number; usedMemGB: string; totalMemGB: string; cores?: number }>({
    cpuUsage: 0,
    memUsage: 0,
    usedMemGB: '0.0',
    totalMemGB: '0.0'
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chatMessagesRef = useRef<HTMLDivElement | null>(null);

  // In-app YouTube player
  const [video, setVideo] = useState<{ videos: YouTubeVideo[]; index: number } | null>(null);
  const [videoCmd, setVideoCmd] = useState<{ cmd: PlayerCommand; n: number } | null>(null);
  const [videoHandOffset, setVideoHandOffset] = useState<{ x: number; y: number; scale: number }>({ x: 0, y: 0, scale: 1 });
  const sendVideo = useCallback((cmd: PlayerCommand) => setVideoCmd(c => ({ cmd, n: (c?.n || 0) + 1 })), []);
  const setVideoIndex = useCallback((i: number) => setVideo(v => (v ? { ...v, index: Math.max(0, Math.min(v.videos.length - 1, i)) } : v)), []);
  const closeVideo = useCallback(() => { setVideo(null); setVideoHandOffset({ x: 0, y: 0, scale: 1 }); }, []);
  const videoPlayingRef = useRef(false);
  const onVideoPlaying = useCallback((p: boolean) => { videoPlayingRef.current = p; }, []);
  const shazOptions = useRef({ skipFollowup: () => videoPlayingRef.current }).current;

  // Daily news briefing
  const [showNews, setShowNews] = useState(false);
  const [newsBrief, setNewsBrief] = useState<NewsBrief | null>(() => cachedBrief());
  const [newsLoading, setNewsLoading] = useState(false);
  const [newsError, setNewsError] = useState('');
  const [newsCategory, setNewsCategory] = useState<NewsCategory | 'all'>('all');
  const [newsSelected, setNewsSelected] = useState(0);

  // Camera views: mirror background and hand-gesture control (both remembered)
  const [mirrorMode, setMirrorModeState] = useState(() => localStorage.getItem('shaz_mirror') === 'true');
  const [gesturesOn, setGesturesOnState] = useState(() => localStorage.getItem('shaz_gestures') === 'true');
  const [pointerSpeed, setPointerSpeedState] = useState(() => {
    const v = parseFloat(localStorage.getItem('shaz_pointer_speed') || '');
    return Number.isFinite(v) ? Math.max(0.5, Math.min(2.0, v)) : 1.0;
  });
  const [pointerSensitivity, setPointerSensitivityState] = useState(() => {
    const v = parseFloat(localStorage.getItem('shaz_pointer_sensitivity') || '');
    return Number.isFinite(v) ? Math.max(0.5, Math.min(2.0, v)) : 1.0;
  });
  const setMirrorMode = useCallback((v: boolean) => { setMirrorModeState(v); localStorage.setItem('shaz_mirror', String(v)); }, []);
  const setGesturesOn = useCallback((v: boolean) => { setGesturesOnState(v); localStorage.setItem('shaz_gestures', String(v)); }, []);
  const setPointerSpeed = useCallback((v: number) => {
    const clamped = Math.max(0.5, Math.min(2.0, Math.round(v * 10) / 10));
    setPointerSpeedState(clamped);
    localStorage.setItem('shaz_pointer_speed', String(clamped));
  }, []);
  const setPointerSensitivity = useCallback((v: number) => {
    const clamped = Math.max(0.5, Math.min(2.0, Math.round(v * 10) / 10));
    setPointerSensitivityState(clamped);
    localStorage.setItem('shaz_pointer_sensitivity', String(clamped));
  }, []);
  const [gestureToast, setGestureToast] = useState<{ label: string; n: number } | null>(null);
  const [wheelOpen, setWheelOpen] = useState(false);
  const [wheelMenu, setWheelMenu] = useState<WheelMenu>('root');
  const [filesOpen, setFilesOpen] = useState(false);
  const [quickFiles, setQuickFiles] = useState<QuickFileItem[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesHandOffset, setFilesHandOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [osAirMouse, setOsAirMouse] = useState(false);
  const [showSkeleton, setShowSkeletonState] = useState(() => localStorage.getItem('shaz_hand_skeleton') === 'true');
  const setShowSkeleton = (v: boolean) => { setShowSkeletonState(v); localStorage.setItem('shaz_hand_skeleton', String(v)); };
  const [showCalibration, setShowCalibration] = useState(false);
  const [handBox, setHandBox] = useState<{ boxX: [number, number]; boxY: [number, number] } | null>(() => {
    try {
      const raw = localStorage.getItem('shaz_hand_box');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.boxX) && Array.isArray(parsed?.boxY)) return parsed;
      }
    } catch { /* ignore */ }
    return null;
  });
  const [volDial, setVolDial] = useState<{ active: boolean; delta: number }>({ active: false, delta: 0 });
  const volHideTimerRef = useRef<any>(null);
  const osAirMouseRef = useRef(osAirMouse);
  osAirMouseRef.current = osAirMouse;
  const twoHandActionLockRef = useRef(0);
  const orbMotionRef = useRef<OrbMotion>({ rotX: 0, rotY: 0, scale: 1, dragging: false });
  const camera = useCameraStream(mirrorMode || gesturesOn || showCamera, language === 'tr-TR');
  const mirrorVideoRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (mirrorVideoRef.current) mirrorVideoRef.current.srcObject = camera.stream;
  }, [camera.stream, mirrorMode]);

  // Tools the model calls that act on this window; a ref keeps useShaz's callback stable
  const uiToolsRef = useRef<UiToolHandler>(async () => '');
  const uiTools = useCallback<UiToolHandler>((name, args) => uiToolsRef.current(name, args), []);

  const { 
    status, 
    audioLevel,
    conversation,
    currentResponse,
    liveTranscript,
    errorMessage,
    errorKind,
    notice,
    pendingDesktopConfirm,
    confirmDesktopAction,
    isMuted,
    isLiveMode,
    toggleLiveMode,
    isAlwaysListening,
    toggleAlwaysListening,
    voicePitch,
    setVoicePitch,
    voiceRate,
    setVoiceRate,
    voiceEngine,
    setVoiceEngine,
    geminiVoice,
    setGeminiVoice,
    edgeVoice,
    setEdgeVoice,
    previewVoice,
    checkConnection,
    clearConversation,
    clearError,
    toggleMute,
    startListening,
    stopListening,
    stopVoiceChat,
    sendTextMessage,
    sendImageToGemini,
    say,
  } = useShaz(apiKey, language, routines, uiTools, shazOptions);

  const statusRef = useRef(status);
  statusRef.current = status;
  // Latest handlers for the mini menu buttons (kept in a ref so the IPC listeners stay registered once)
  const miniActions = useRef({ toggleMute: () => {}, analyzeScreen: () => {} });
  const [appSettings, setAppSettings] = useState<{
    openAtLogin: boolean;
    startupMode: 'mini' | 'tray' | 'full';
    miniBar: boolean;
    hideOnFullscreen: boolean;
    unloadMainOnClose: boolean;
    edgeSnap: boolean;
    hudVoiceReply: boolean;
    audioDucking: boolean;
    contextAwareness: boolean;
    aiProvider: 'auto' | 'gemini' | 'claude' | 'openai' | 'ollama';
    claudeModel: string;
    openaiModel: string;
    ollamaUrl: string;
    ollamaModel: string;
    canAutoStart: boolean;
    secretsEncrypted: boolean;
    sqliteActive?: boolean;
    version?: string;
  }>({
    openAtLogin: true,
    startupMode: 'mini',
    miniBar: true,
    hideOnFullscreen: true,
    unloadMainOnClose: false,
    edgeSnap: true,
    hudVoiceReply: true,
    audioDucking: true,
    contextAwareness: true,
    aiProvider: 'auto',
    claudeModel: 'claude-sonnet-4-5',
    openaiModel: 'gpt-4o-mini',
    ollamaUrl: 'http://127.0.0.1:11434',
    ollamaModel: '',
    canAutoStart: false,
    secretsEncrypted: false,
  });

  // Hydrate encrypted Gemini API key from Electron DPAPI safeStorage (and migrate legacy localStorage once)
  useEffect(() => {
    if (!checkElectronApp()) return;
    let alive = true;
    void (async () => {
      const stored = await invokeShaz<string>('get-secret', 'geminiApiKey').catch(() => '');
      const legacy = (localStorage.getItem('shaz_api_key') || '').trim();
      if (!alive) return;
      if (stored && stored.trim()) {
        savedKeyRef.current = stored.trim();
        setApiKey(stored.trim());
        setHasSavedKey(true);
        setShowSettings(false);
        if (legacy) localStorage.removeItem('shaz_api_key');
      } else if (legacy) {
        await invokeShaz('set-secret', { key: 'geminiApiKey', value: legacy }).catch(() => null);
        localStorage.removeItem('shaz_api_key');
        savedKeyRef.current = legacy;
        setApiKey(legacy);
        setHasSavedKey(true);
        setShowSettings(false);
      } else {
        setHasSavedKey(false);
        setShowSettings(true);
      }
    })();
    return () => { alive = false; };
  }, []);

  // Global Escape Key listener to stop voice chat & speech immediately
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (status === 'speaking' || status === 'listening' || status === 'processing')) {
        stopVoiceChat();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [status, stopVoiceChat]);

  useEffect(() => {
    const box = chatMessagesRef.current;
    if (!box) return;
    // Scroll only the chat container itself so ancestor layout containers never shift
    box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  }, [conversation, currentResponse]);

  // System stats: one steady 2s poll for the app's lifetime.
  useEffect(() => {
    if (!checkElectronApp()) return;
    let alive = true;
    const fetchStats = async () => {
      try {
        const stats = await invokeShaz<any>('get-system-stats');
        if (alive && stats) setSystemStats(stats);
      } catch {}
    };
    void fetchStats();
    const interval = setInterval(fetchStats, 2000);
    return () => { alive = false; clearInterval(interval); };
  }, []);

  // IPC Event Listeners
  useEffect(() => {
    if (!checkElectronApp()) return;

    const handleMobileCmd = (data: any) => {
      if (data && data.text) {
        console.log('[Shaz Mobile Command Received]:', data.text);
        sendTextMessage(data.text);
      }
    };

    const handleTriggerListening = () => {
      console.log('[Shaz Global Hotkey Triggered]');
      startListening();
    };

    const handleReminderTriggered = (data: any) => {
      console.log('[Shaz Reminder Triggered]:', data);
    };

    const handleMiniListen = () => {
      const s = statusRef.current;
      if (s === 'listening') stopListening();
      else if (s === 'speaking' || s === 'processing') stopVoiceChat();
      else startListening();
    };
    const handleMiniStop = () => stopVoiceChat();
    const handleMiniMute = () => miniActions.current.toggleMute();
    const handleMiniScreen = () => miniActions.current.analyzeScreen();
    const handleAppSettings = (s: any) => setAppSettings(prev => ({ ...prev, ...s }));

    const unsubs = [
      onShaz('mobile-command', handleMobileCmd),
      onShaz('trigger-voice-listening', handleTriggerListening),
      onShaz('reminder-triggered', handleReminderTriggered),
      onShaz('mini-listen', handleMiniListen),
      onShaz('mini-stop', handleMiniStop),
      onShaz('mini-mute', handleMiniMute),
      onShaz('mini-screen', handleMiniScreen),
      onShaz('app-settings-changed', handleAppSettings),
      onShaz('airmouse-panic-off', () => {
        setOsAirMouse(false);
        setGestureToast(g => ({ label: language === 'tr-TR' ? 'OS Air-Mouse Kapatıldı' : 'OS Air-Mouse Off', n: (g?.n || 0) + 1 }));
      }),
    ];

    return () => { unsubs.forEach(fn => fn()); };
  }, [sendTextMessage, startListening, stopListening, stopVoiceChat]);

  // Background options owned by the main process (start with Windows, Dynamic Island HUD, fullscreen guard)
  useEffect(() => {
    if (!checkElectronApp()) return;
    void invokeShaz<any>('get-app-settings').then((s) => s && setAppSettings(prev => ({ ...prev, ...s }))).catch(() => {});
  }, []);

  const updateAppSettings = async (patch: Partial<typeof appSettings>) => {
    setAppSettings(prev => ({ ...prev, ...patch }));
    const s = await invokeShaz<any>('set-app-settings', patch).catch(() => null);
    if (s) setAppSettings(prev => ({ ...prev, ...s }));
  };

  // Mirror Shaz's state to the desktop Dynamic Island
  useEffect(() => {
    if (!checkElectronApp()) return;
    sendShaz('shaz-state', {
      status,
      text: status === 'listening' ? liveTranscript : status === 'speaking' ? currentResponse : status === 'error' ? errorTitle() : notice,
      wake: isAlwaysListening && !isMuted,
      muted: isMuted,
      language,
    });
    // errorTitle only depends on errorKind and language
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, liveTranscript, currentResponse, errorKind, notice, isAlwaysListening, isMuted, language]);

  // Live level for the mini HUD's waveform, at most ~12 times a second
  const lastLevelSent = useRef(0);
  useEffect(() => {
    if (status !== 'listening' && status !== 'speaking') return;
    const now = performance.now();
    if (now - lastLevelSent.current < 80) return;
    lastLevelSent.current = now;
    sendShaz('shaz-level', audioLevel);
  }, [audioLevel, status]);

  const openExternalLink = (url: string) => {
    void openExternalUrl(url);
  };

  const handleSaveSettings = async () => {
    const cleanKey = apiKey.trim();
    setApiKey(cleanKey);
    savedKeyRef.current = cleanKey;
    setConnTest({ state: 'idle', message: '' });
    if (checkElectronApp()) {
      await invokeShaz('set-secret', { key: 'geminiApiKey', value: cleanKey }).catch(() => null);
      localStorage.removeItem('shaz_api_key');
    } else {
      localStorage.setItem('shaz_api_key', cleanKey);
    }
    localStorage.setItem('shaz_language', language);
    setHasSavedKey(!!cleanKey);
    setShowSettings(false);
  };

  // Dismiss settings without saving: restore what is persisted
  const handleCloseSettings = () => {
    setApiKey(checkElectronApp() ? savedKeyRef.current : (localStorage.getItem('shaz_api_key') || ''));
    setShowSettings(false);
  };

  const handleWindowControl = (action: string) => {
    if (checkElectronApp()) {
      sendShaz(`window-${action}`);
    }
  };

  const handleOpenQR = async () => {
    if (checkElectronApp()) {
      try {
        const info = await invokeShaz<any>('get-qr-info');
        if (info) {
          setQrData(info);
          setShowQR(true);
        }
      } catch (e) {
        console.error('IPC error', e);
      }
    }
  };

  const handleToggleCamera = () => setShowCamera(v => !v);

  useEffect(() => {
    if (videoRef.current && videoRef.current.srcObject !== camera.stream) videoRef.current.srcObject = camera.stream;
  }, [camera.stream, showCamera]);

  const handleCaptureAndAnalyze = () => {
    if (videoRef.current && canvasRef.current) {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
        const base64 = dataUrl.split(',')[1];
        sendImageToGemini(base64, t('Kameradaki bu görüntüyü detaylıca analiz et ve açıkla.', 'Analyse this camera image in detail and explain what you see.'));
        handleToggleCamera();
      }
    }
  };

  const handleAnalyzeScreen = async () => {
    if (checkElectronApp()) {
      try {
        const dataUrl = await invokeShaz<string | null>('capture-screen');
        if (dataUrl) {
          const base64 = dataUrl.split(',')[1];
          sendImageToGemini(base64, t(
            'Bu, şu an bakmakta olduğum ekranın görüntüsü. Ne olduğunu en fazla 2-3 kısa cümleyle anlat; bir hata ya da sorun görüyorsan çözümünü söyle.',
            'This is the screen I am looking at right now. Describe it in at most 2-3 short sentences; if you see an error or problem, say how to fix it.'
          ), '[[screen]]');
        } else {
          playShazSound('error');
        }
      } catch (e) {
        console.error('Screen capture error:', e);
      }
    }
  };

  miniActions.current = { toggleMute, analyzeScreen: handleAnalyzeScreen };

  const handleMediaControl = async (action: string) => {
    if (checkElectronApp()) {
      try {
        await invokeShaz('execute-tool', { name: 'control_media', args: { action } });
      } catch {}
    }
  };

  const handleLoadNotes = async () => {
    setShowNotes(true);
    if (checkElectronApp()) {
      try {
        const notesJson = await invokeShaz<string>('execute-tool', { name: 'get_notes', args: {} });
        if (notesJson) setNotes(JSON.parse(notesJson));
      } catch {}
    }
  };

  const handleAddNote = async () => {
    if (!newNoteText.trim()) return;
    if (checkElectronApp()) {
      try {
        await invokeShaz('execute-tool', { name: 'save_note', args: { text: newNoteText } });
        setNewNoteText('');
        void handleLoadNotes();
      } catch {}
    }
  };

  const handleDeleteNote = async (id: string) => {
    if (checkElectronApp()) {
      try {
        await invokeShaz('execute-tool', { name: 'delete_note', args: { id } });
        void handleLoadNotes();
      } catch {}
    }
  };

  const handleOrbClick = () => {
    if (status === 'error' && (errorKind === 'key' || errorKind === 'auth')) {
      clearError();
      setShowSettings(true);
    } else if (status === 'listening') {
      stopListening();
    } else if (status === 'speaking' || status === 'processing') {
      stopVoiceChat();
    } else {
      startListening();
    }
  };

  const handleTestConnection = async () => {
    setConnTest({ state: 'testing', message: '' });
    const res = await checkConnection(apiKey);
    setConnTest({ state: res.ok ? 'ok' : 'fail', message: res.message });
  };

  // Toast title that says what actually went wrong (it used to say "connection error" for everything)
  const errorTitle = () => {
    switch (errorKind) {
      case 'auth':
      case 'key': return t('API anahtarı sorunu', 'API key problem');
      case 'quota': return t('Kota doldu', 'Quota reached');
      case 'mic': return t('Mikrofon sorunu', 'Microphone problem');
      case 'network': return t('İnternet yok', 'No internet');
      case 'timeout': return t('Yanıt gecikti', 'Timed out');
      case 'region': return t('Bölge desteklenmiyor', 'Region not supported');
      case 'blocked': return t('Yanıt engellendi', 'Response blocked');
      default: return t('Bir sorun oluştu', 'Something went wrong');
    }
  };

  const handleErrorAction = () => {
    if (errorKind === 'auth' || errorKind === 'key') {
      clearError();
      setShowSettings(true);
    } else {
      startListening();
    }
  };

  // On narrow windows the sidebar is a drawer: close it after choosing something
  const closeDrawer = () => { if (isNarrow) setShowSidebar(false); };

  const handleSendText = () => {
    if (textInput.trim()) {
      sendTextMessage(textInput);
      setTextInput('');
    }
  };

  const handleAppLaunch = (appId: string, commandText: string) => {
    setActiveApp(appId);
    closeDrawer();
    sendTextMessage(commandText);
  };

  const t = (tr: string, en: string) => (language === 'tr-TR' ? tr : en);
  const isTr = language === 'tr-TR';

  /* ---------------- news ---------------- */

  const newsAbort = useRef<AbortController | null>(null);
  const loadNews = useCallback(async (force = false): Promise<NewsBrief | null> => {
    newsAbort.current?.abort();
    const controller = new AbortController();
    newsAbort.current = controller;
    setNewsLoading(true);
    setNewsError('');
    try {
      const brief = await loadNewsBrief(apiKey, { force, signal: controller.signal });
      if (controller.signal.aborted) return null;
      setNewsBrief(brief);
      return brief;
    } catch (e: any) {
      if (!controller.signal.aborted) setNewsError(e?.message || String(e));
      return null;
    } finally {
      if (newsAbort.current === controller) { newsAbort.current = null; setNewsLoading(false); }
    }
  }, [apiKey]);

  const openNews = useCallback(async (category: NewsCategory | 'all' = 'all') => {
    setShowNews(true);
    setNewsCategory(category);
    setNewsSelected(0);
    return loadNews(false);
  }, [loadNews]);

  const closeNews = useCallback(() => {
    setShowNews(false);
    newsAbort.current?.abort();
  }, []);

  const readStory = useCallback((story: NewsStory) => {
    const parts = [story.headline.replace(/[.!?]*$/, '.'), story.summary];
    if (story.comparison) parts.push(isTr ? `Kaynak karşılaştırması: ${story.comparison}` : `How outlets compare: ${story.comparison}`);
    say(parts.filter(Boolean).join(' '));
  }, [isTr, say]);


  /* ---------------- tools the model can call ---------------- */

  uiToolsRef.current = async (name, args) => {
    if (name === 'play_youtube') {
      const query = String(args.query || '').trim();
      if (!query) return isTr ? 'Ne oynatayım?' : 'What should I play?';
      const videos = await searchYouTube(query, 8);
      if (!videos.length) return isTr ? `"${query}" için video bulunamadı.` : `No videos found for "${query}".`;
      setVideo({ videos, index: 0 });
      return isTr ? `"${videos[0].title || query}" oynatılıyor.` : `Playing "${videos[0].title || query}".`;
    }
    if (name === 'video_control') {
      const action = String(args.action || '');
      if (!video) return isTr ? 'Açık bir video yok.' : 'No video is open.';
      if (action === 'close') { closeVideo(); return isTr ? 'Video kapatıldı.' : 'Video closed.'; }
      if (action === 'next' || action === 'previous') {
        const i = video.index + (action === 'next' ? 1 : -1);
        if (i < 0 || i >= video.videos.length) return isTr ? 'Listede başka video yok.' : 'No more videos in the list.';
        setVideoIndex(i);
        return isTr ? `"${video.videos[i].title}" oynatılıyor.` : `Playing "${video.videos[i].title}".`;
      }
      if (['pause', 'play', 'mute', 'unmute'].includes(action)) {
        sendVideo(action as PlayerCommand);
        const trText: Record<string, string> = { pause: 'Video duraklatıldı.', play: 'Video devam ediyor.', mute: 'Video sessize alındı.', unmute: 'Videonun sesi açıldı.' };
        const enText: Record<string, string> = { pause: 'Paused.', play: 'Resumed.', mute: 'Muted.', unmute: 'Unmuted.' };
        return isTr ? trText[action] : enText[action];
      }
      return isTr ? 'Bilinmeyen video komutu.' : 'Unknown video command.';
    }
    if (name === 'show_news') {
      const cat = (['gundem', 'ekonomi', 'dunya', 'spor', 'teknoloji', 'kultur'].includes(args.category) ? args.category : 'all') as NewsCategory | 'all';
      const brief = await openNews(cat);
      if (!brief) return isTr ? 'Haber kaynaklarına şu an ulaşamadım efendim.' : 'I couldn’t reach the news sources right now.';
      if (cat === 'all') return brief.spoken;
      const top = storiesFor(brief, cat).slice(0, 3).map(s => s.headline.replace(/[.!?]*$/, '')).join('. ');
      return top
        ? (isTr ? `${categoryLabel(cat, true)} başlıkları şöyle: ${top}.` : `Top ${categoryLabel(cat, false)} stories: ${top}.`)
        : (isTr ? `${categoryLabel(cat, true)} kategorisinde öne çıkan bir haber yok.` : 'Nothing notable in that category.');
    }
    if (name === 'set_view') {
      const on = args.enabled !== false;
      if (args.feature === 'mirror') { setMirrorMode(on); return on ? (isTr ? 'Ayna modu açıldı.' : 'Mirror mode on.') : (isTr ? 'Ayna modu kapatıldı.' : 'Mirror mode off.'); }
      if (args.feature === 'gestures') { setGesturesOn(on); return on ? (isTr ? 'El hareketleri açık. Elinizi kameraya gösterin.' : 'Hand gestures on.') : (isTr ? 'El hareketleri kapatıldı.' : 'Hand gestures off.'); }
      if (args.feature === 'news') {
        if (on) { void openNews('all'); return isTr ? 'Haberler açıldı.' : 'News opened.'; }
        closeNews();
        return isTr ? 'Haber paneli kapatıldı.' : 'News closed.';
      }
      return isTr ? 'Bilinmeyen görünüm.' : 'Unknown view.';
    }
    return isTr ? 'Bilinmeyen işlem.' : 'Unknown action.';
  };

  // Quieter video while Shaz listens or talks, so the mic hears the user, not the video
  const hasVideo = !!video;
  const ducked = hasVideo && (status === 'listening' || status === 'processing' || status === 'speaking');
  useEffect(() => { if (hasVideo) sendVideo(ducked ? 'duck' : 'unduck'); }, [ducked, hasVideo, sendVideo]);

  /* ---------------- hand gestures ---------------- */

  const gestureLabel: Record<string, [string, string]> = {
    pause: ['Oynat / Duraklat', 'Play / Pause'], nextVideo: ['Sonraki video', 'Next video'], prevVideo: ['Önceki video', 'Previous video'],
    closeVideo: ['Video kapatıldı', 'Video closed'], nextStory: ['Sonraki haber', 'Next story'], prevStory: ['Önceki haber', 'Previous story'],
    read: ['Okunuyor', 'Reading'], closeNews: ['Haberler kapatıldı', 'News closed'], listen: ['Dinliyorum', 'Listening'], stop: ['Durduruldu', 'Stopped'],
    news: ['Günün haberleri', 'Top stories'], wheelOpen: ['Hızlı Menü', 'Quick Ring'], wheelClose: ['Menü kapatıldı', 'Ring closed'],
    filesOpen: ['Son Dosyalar', 'Recent Files'], filesClose: ['Dosyalar kapatıldı', 'Files closed'],
  };
  const showGesture = (key: string) => {
    const [tr, en] = gestureLabel[key] || [key, key];
    setGestureToast(g => ({ label: isTr ? tr : en, n: (g?.n || 0) + 1 }));
  };
  useEffect(() => {
    if (!gestureToast) return;
    const id = setTimeout(() => setGestureToast(null), 1400);
    return () => clearTimeout(id);
  }, [gestureToast]);

  const loadQuickFiles = useCallback(async () => {
    if (!checkElectronApp()) return;
    setFilesLoading(true);
    try {
      const list = await invokeShaz<QuickFileItem[]>('list-quick-files');
      if (Array.isArray(list)) setQuickFiles(list);
    } catch { /* ignore */ } finally {
      setFilesLoading(false);
    }
  }, []);

  const toggleFilesPanel = useCallback(() => {
    setFilesOpen((prev) => {
      const next = !prev;
      if (next) void loadQuickFiles();
      return next;
    });
  }, [loadQuickFiles]);

  const handleOpenQuickFile = useCallback(async (file: QuickFileItem) => {
    if (!checkElectronApp()) return;
    playShazSound('success');
    const res = await invokeShaz<{ ok: boolean }>('open-quick-file', file.path).catch(() => ({ ok: false }));
    setGestureToast(g => ({ label: res?.ok ? file.name : (isTr ? 'Dosya açılamadı' : 'Could not open file'), n: (g?.n || 0) + 1 }));
    if (res?.ok) setFilesOpen(false);
  }, [isTr]);

  const handleWheelAction = useCallback((id: string) => {
    playShazSound('success');
    if (id === 'listen') {
      setWheelOpen(false);
      if (statusRef.current === 'listening') stopListening();
      else if (statusRef.current === 'speaking' || statusRef.current === 'processing') stopVoiceChat();
      else startListening();
      return;
    }
    if (id === 'files') {
      setWheelOpen(false);
      setFilesOpen(true);
      void loadQuickFiles();
      showGesture('filesOpen');
      return;
    }
    if (id === 'screen') {
      setWheelOpen(false);
      void handleAnalyzeScreen();
      return;
    }
    if (id === 'news') {
      setWheelOpen(false);
      void openNews('all');
      showGesture('news');
      return;
    }
    if (id === 'mirror') {
      setMirrorMode(!mirrorMode);
      setWheelOpen(false);
      return;
    }
    if (id.startsWith('app:')) {
      const appId = id.slice(4);
      setWheelOpen(false);
      void invokeShaz('execute-tool', { name: 'open_app', args: { appName: appId } });
      setGestureToast(g => ({ label: appId.toUpperCase(), n: (g?.n || 0) + 1 }));
      return;
    }
    if (id.startsWith('media:')) {
      const act = id.slice(6);
      void handleMediaControl(act);
      if (act === 'playpause' && video) sendVideo('toggle');
      return;
    }
    if (id === 'yt:lofi') {
      setWheelOpen(false);
      void uiTools('play_youtube', { query: 'lofi hip hop radio' });
      return;
    }
    if (id === 'yt:close') {
      closeVideo();
      setWheelOpen(false);
      showGesture('closeVideo');
      return;
    }
    if (id.startsWith('ws:')) {
      const wsId = id.slice(3);
      setWheelOpen(false);
      void invokeShaz('workspace-activate', wsId).then((res: any) => {
        if (res?.message) setGestureToast(g => ({ label: res.message, n: (g?.n || 0) + 1 }));
      });
      return;
    }
    if (id === 'os:tile') {
      setWheelOpen(false);
      void invokeShaz('os-tile-windows').then((res: any) => {
        if (res?.message) setGestureToast(g => ({ label: res.message, n: (g?.n || 0) + 1 }));
      });
      return;
    }
    if (id.startsWith('tool:')) {
      const tool = id.slice(5);
      setWheelOpen(false);
      if (tool === 'camera') setShowCamera(true);
      else if (tool === 'notes') void handleLoadNotes();
      else if (tool === 'chat') setShowChat(v => !v);
      else if (tool === 'routines') setShowRoutines(true);
      else if (tool === 'settings') setShowSettings(true);
      else if (tool === 'live') toggleLiveMode();
      else if (tool === 'commandCenter') setShowCommandCenter(true);
      else if (tool === 'calibrate') setShowCalibration(true);
      else if (tool === 'osAirMouse') {
        setOsAirMouse(v => {
          const next = !v;
          setGestureToast(g => ({ label: next ? (isTr ? 'OS Air-Mouse Açık (Ctrl+Alt+H)' : 'OS Air-Mouse On (Ctrl+Alt+H)') : (isTr ? 'OS Air-Mouse Kapalı' : 'OS Air-Mouse Off'), n: (g?.n || 0) + 1 }));
          return next;
        });
      }
      else if (tool === 'lock') {
        void invokeShaz('execute-tool', { name: 'lock_screen', args: {} });
      }
    }
  }, [closeVideo, handleAnalyzeScreen, handleLoadNotes, handleMediaControl, isTr, loadQuickFiles, mirrorMode, openNews, sendVideo, setMirrorMode, startListening, stopListening, stopVoiceChat, toggleLiveMode, uiTools, video]);

  const handleGesture = (g: Gesture) => {
    playShazSound('tap');
    if (g === 'thumb-up') {
      if (pendingDesktopConfirm) {
        void confirmDesktopAction(true);
        setGestureToast(t0 => ({ label: isTr ? 'Onaylandı' : 'Confirmed', n: (t0?.n || 0) + 1 }));
        return;
      }
      void handleMediaControl('playpause');
      setGestureToast(t0 => ({ label: isTr ? 'Oynat / Duraklat' : 'Play / Pause', n: (t0?.n || 0) + 1 }));
      return;
    }
    if (g === 'thumb-down') {
      if (pendingDesktopConfirm) {
        void confirmDesktopAction(false);
        setGestureToast(t0 => ({ label: isTr ? 'İptal Edildi' : 'Cancelled', n: (t0?.n || 0) + 1 }));
        return;
      }
      if (status === 'speaking' || status === 'processing' || status === 'listening') {
        stopVoiceChat();
        showGesture('stop');
      } else {
        void handleMediaControl('mute');
        setGestureToast(t0 => ({ label: isTr ? 'Sessiz' : 'Mute', n: (t0?.n || 0) + 1 }));
      }
      return;
    }
    if (g === 'peace') {
      setWheelOpen((prev) => {
        const next = !prev;
        if (next) setWheelMenu('root');
        showGesture(next ? 'wheelOpen' : 'wheelClose');
        return next;
      });
      return;
    }
    if (g === 'wave') {
      if (osAirMouseRef.current) {
        setOsAirMouse(false);
        setGestureToast(t0 => ({ label: isTr ? 'OS Air-Mouse Kapalı' : 'OS Air-Mouse Off', n: (t0?.n || 0) + 1 }));
        return;
      }
      if (wheelOpen) { setWheelOpen(false); showGesture('wheelClose'); return; }
      if (filesOpen) { setFilesOpen(false); showGesture('filesClose'); return; }
      if (video) { closeVideo(); showGesture('closeVideo'); return; }
      if (showNews) { closeNews(); showGesture('closeNews'); return; }
      if (status === 'speaking' || status === 'processing' || status === 'listening') { stopVoiceChat(); showGesture('stop'); }
      return;
    }
    const forward = g === 'swipe-left';
    if (osAirMouseRef.current && (g === 'swipe-left' || g === 'swipe-right')) {
      void invokeShaz('airmouse-desktop-switch', forward ? 'right' : 'left');
      setGestureToast(t0 => ({ label: forward ? (isTr ? 'Sonraki Masaüstü' : 'Next Desktop') : (isTr ? 'Önceki Masaüstü' : 'Prev Desktop'), n: (t0?.n || 0) + 1 }));
      return;
    }
    if (wheelOpen) {
      const order: WheelMenu[] = ['root', 'workspaces', 'apps', 'media', 'tools'];
      const cur = order.indexOf(wheelMenu);
      setWheelMenu(order[(cur + (forward ? 1 : -1) + order.length) % order.length]);
      return;
    }
    if (video) {
      if (g === 'palm') { sendVideo('toggle'); showGesture('pause'); return; }
      const i = video.index + (forward ? 1 : -1);
      if (i >= 0 && i < video.videos.length) { setVideoIndex(i); showGesture(forward ? 'nextVideo' : 'prevVideo'); }
      return;
    }
    if (showNews) {
      const list = storiesFor(newsBrief, newsCategory);
      if (g === 'palm') { const s = list[newsSelected]; if (s) { readStory(s); showGesture('read'); } return; }
      if (list.length) {
        setNewsSelected(i => (i + (forward ? 1 : -1) + list.length) % list.length);
        showGesture(forward ? 'nextStory' : 'prevStory');
      }
      return;
    }
    if (g === 'palm') {
      if (status === 'speaking' || status === 'processing') { stopVoiceChat(); showGesture('stop'); }
      else { startListening(); showGesture('listen'); }
      return;
    }
    if (g === 'swipe-left' || g === 'swipe-right') { void openNews('all'); showGesture('news'); }
  };

  // Direct manipulation via pinch-drag (move floating panels, spin the 3D orb, or scroll lists)
  const handDragRef = useRef<{ mode: 'orb' | 'video' | 'files' | 'scroll' | null; el: HTMLElement | null }>({ mode: null, el: null });
  const handleHandDragStart = (x: number, y: number) => {
    if (osAirMouseRef.current) {
      sendShaz('airmouse-drag-state', { down: true, button: 'left' });
      return;
    }
    const px = x * window.innerWidth;
    const py = y * window.innerHeight;
    const el = document.elementFromPoint(px, py) as HTMLElement | null;
    if (!el) return;
    const dragHost = el.closest('[data-hand-drag]') as HTMLElement | null;
    if (dragHost?.dataset.handDrag === 'video') {
      handDragRef.current = { mode: 'video', el: dragHost };
      return;
    }
    if (dragHost?.dataset.handDrag === 'files') {
      handDragRef.current = { mode: 'files', el: dragHost };
      return;
    }
    if (el.closest('.orb-container')) {
      orbMotionRef.current.dragging = true;
      handDragRef.current = { mode: 'orb', el: null };
      return;
    }
    const scroller = el.closest('.np-list, .np-detail, .chat-messages, .sf-list, .modal-content') as HTMLElement | null;
    if (scroller) {
      handDragRef.current = { mode: 'scroll', el: scroller };
    }
  };
  const handleHandDragMove = (dx: number, dy: number) => {
    if (osAirMouseRef.current) return;
    const d = handDragRef.current;
    if (!d.mode) return;
    if (d.mode === 'orb') {
      orbMotionRef.current.rotY = Math.max(-1.6, Math.min(1.6, orbMotionRef.current.rotY + dx * 4.2));
      orbMotionRef.current.rotX = Math.max(-1.2, Math.min(1.2, orbMotionRef.current.rotX + dy * 4.2));
    } else if (d.mode === 'video') {
      setVideoHandOffset(v => ({
        ...v,
        x: Math.max(-window.innerWidth * 0.4, Math.min(window.innerWidth * 0.4, v.x + dx * window.innerWidth)),
        y: Math.max(-window.innerHeight * 0.35, Math.min(window.innerHeight * 0.35, v.y + dy * window.innerHeight)),
      }));
    } else if (d.mode === 'files') {
      setFilesHandOffset(v => ({
        x: Math.max(-window.innerWidth * 0.3, Math.min(window.innerWidth * 0.5, v.x + dx * window.innerWidth)),
        y: Math.max(-window.innerHeight * 0.35, Math.min(window.innerHeight * 0.35, v.y + dy * window.innerHeight)),
      }));
    } else if (d.mode === 'scroll' && d.el) {
      d.el.scrollTop -= dy * window.innerHeight * 1.3;
    }
  };
  const handleHandDragEnd = () => {
    if (osAirMouseRef.current) {
      sendShaz('airmouse-drag-state', { down: false, button: 'left' });
      return;
    }
    orbMotionRef.current.dragging = false;
    handDragRef.current = { mode: null, el: null };
  };
  const handleHandZoom = (factor: number) => {
    if (osAirMouseRef.current) {
      const now = performance.now();
      if (now - twoHandActionLockRef.current > 1400) {
        if (factor > 1.14) {
          twoHandActionLockRef.current = now;
          void invokeShaz('airmouse-maximize');
          setGestureToast(t0 => ({ label: isTr ? 'Pencere Büyütüldü' : 'Window Maximized', n: (t0?.n || 0) + 1 }));
        } else if (factor < 0.86) {
          twoHandActionLockRef.current = now;
          void invokeShaz('os-tile-windows');
          setGestureToast(t0 => ({ label: isTr ? 'Pencereler Hizalandı' : 'Windows Tiled', n: (t0?.n || 0) + 1 }));
        }
      }
      return;
    }
    if (video) {
      setVideoHandOffset(v => ({ ...v, scale: Math.max(0.75, Math.min(1.32, v.scale * factor)) }));
    } else {
      orbMotionRef.current.scale = Math.max(0.72, Math.min(1.38, orbMotionRef.current.scale * factor));
    }
  };

  const handleHandPointerMove = (x: number, y: number, paused: boolean) => {
    if (osAirMouseRef.current && !paused) {
      sendShaz('airmouse-move', { x, y });
    }
  };

  const handleHandScroll = (dy: number) => {
    if (osAirMouseRef.current) {
      sendShaz('airmouse-scroll', { delta: Math.round(dy * 900) });
      return;
    }
    const scroller = document.querySelector('.np-list, .chat-messages, .sf-list, .modal-content') as HTMLElement | null;
    if (scroller) scroller.scrollTop += dy * window.innerHeight * 1.4;
  };

  const handleVolumeDial = (deltaSteps: number, active: boolean) => {
    clearTimeout(volHideTimerRef.current);
    if (deltaSteps !== 0) {
      sendShaz('airmouse-volume', { steps: deltaSteps });
    }
    if (active) {
      setVolDial(v => ({ active: true, delta: v.active ? v.delta + deltaSteps : deltaSteps }));
    } else {
      volHideTimerRef.current = setTimeout(() => setVolDial({ active: false, delta: 0 }), 700);
    }
  };

  // Closing the fingers presses whatever is under the air pointer, like a mouse click
  const [clickFx, setClickFx] = useState<{ x: number; y: number; n: number } | null>(null);
  const handleHandClick = (x: number, y: number) => {
    if (osAirMouseRef.current) {
      playShazSound('tap');
      void invokeShaz('airmouse-click', { button: 'left', count: 1 });
      return;
    }
    setClickFx(f => ({ x, y, n: (f?.n || 0) + 1 }));
    const target = handTargetAt(x, y);
    if (!target) return;
    playShazSound('tap');
    if (target.tagName === 'IFRAME') { sendVideo('toggle'); showGesture('pause'); return; }
    if (target instanceof HTMLInputElement && target.type === 'range') {
      const rect = target.getBoundingClientRect();
      const min = parseFloat(target.min || '0');
      const max = parseFloat(target.max || '100');
      const step = parseFloat(target.step || '1') || 1;
      const ratio = Math.max(0, Math.min(1, (x * window.innerWidth - rect.left) / Math.max(1, rect.width)));
      const raw = min + ratio * (max - min);
      const snapped = Math.round((raw - min) / step) * step + min;
      const val = String(Math.max(min, Math.min(max, Number(snapped.toFixed(4)))));
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(target, val);
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
      target.focus();
      return;
    }
    if (target.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, select')) {
      (target as HTMLElement).focus();
      target.click();
      return;
    }
    const rect = target.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const mOpts = { bubbles: true, cancelable: true, clientX: cx, clientY: cy, view: window, button: 0, detail: 1 } as const;
    const pOpts = { ...mOpts, pointerId: 1, isPrimary: true, pointerType: 'mouse' } as const;
    target.dispatchEvent(new PointerEvent('pointerdown', { ...pOpts, buttons: 1 }));
    target.dispatchEvent(new MouseEvent('mousedown', { ...mOpts, buttons: 1 }));
    target.dispatchEvent(new PointerEvent('pointerup', { ...pOpts, buttons: 0 }));
    target.dispatchEvent(new MouseEvent('mouseup', { ...mOpts, buttons: 0 }));
    target.click();
  };

  const handleHandDoubleClick = (x: number, y: number) => {
    if (osAirMouseRef.current) {
      playShazSound('tap');
      void invokeShaz('airmouse-click', { button: 'left', count: 2 });
      return;
    }
    handleHandClick(x, y);
  };

  const handleHandRightClick = (_x: number, _y: number) => {
    playShazSound('tap');
    if (osAirMouseRef.current) {
      void invokeShaz('airmouse-click', { button: 'right', count: 1 });
      setGestureToast(t0 => ({ label: isTr ? 'Sağ Tık' : 'Right Click', n: (t0?.n || 0) + 1 }));
      return;
    }
    // Inside Shaz UI: middle-finger pinch toggles the Quick Control Wheel right away
    setWheelOpen((prev) => {
      const next = !prev;
      if (next) setWheelMenu('root');
      return next;
    });
  };

  const gestures = useHandGestures({
    enabled: gesturesOn,
    stream: camera.stream,
    direct: mirrorMode && !osAirMouse,
    pointerSpeed,
    pointerSensitivity,
    boxX: handBox?.boxX,
    boxY: handBox?.boxY,
    showSkeleton,
    tr: isTr,
    onGesture: handleGesture,
    onClick: handleHandClick,
    onDoubleClick: handleHandDoubleClick,
    onRightClick: handleHandRightClick,
    onPointerMove: handleHandPointerMove,
    onDragStart: handleHandDragStart,
    onDragMove: handleHandDragMove,
    onDragEnd: handleHandDragEnd,
    onScroll: handleHandScroll,
    onVolumeDial: handleVolumeDial,
    onZoom: handleHandZoom,
  });

  const isActive = status === 'listening' || status === 'speaking' || status === 'processing';

  // Status capsule content (Dynamic Island–style)
  const renderCapsuleLead = () => {
    switch (status) {
      case 'listening':
        return <Wave level={audioLevel} color="var(--blue)" />;
      case 'speaking':
        return <Wave level={audioLevel} color="var(--orange)" />;
      case 'processing':
        return <div className="thinking-dots"><span /><span /><span /></div>;
      case 'error':
        return <span style={{ color: 'var(--red)', display: 'flex' }}><Icon.alert size={18} /></span>;
      default:
        return <span className="capsule-dot" />;
    }
  };

  const renderCapsuleText = () => {
    switch (status) {
      case 'listening':
        return liveTranscript
          ? <span className="capsule-caption live">{liveTranscript}</span>
          : <>
              <span className="capsule-title">{t('Dinliyorum…', 'Listening…')}</span>
              <span className="capsule-caption">{t('Konuşmaya başlayın', 'Go ahead, I’m listening')}</span>
            </>;
      case 'processing':
        return <span className="capsule-title">{t('Düşünüyor…', 'Thinking…')}</span>;
      case 'speaking':
        return currentResponse
          ? <span className="capsule-caption live">{currentResponse}</span>
          : <span className="capsule-title">{t('Yanıtlıyor…', 'Responding…')}</span>;
      case 'error':
        return <>
          <span className="capsule-title">{errorTitle()}</span>
          <span className="capsule-caption">{t('Tekrar denemek için dokunun', 'Tap to try again')}</span>
        </>;
      default:
        return notice
          ? <span className="capsule-title">{notice}</span>
          : <span className="capsule-title">{t('Konuşmak için dokunun', 'Tap to talk')}</span>;
    }
  };

  const formatMessage = (content: string) => {
    if (content === '[[voice]]') {
      return <span className="msg-meta"><Icon.mic size={14} /> {t('Sesli mesaj', 'Voice message')}</span>;
    }
    if (content === '[[screen]]') {
      return <span className="msg-meta"><Icon.display size={14} /> {t('Ekran analizi', 'Screen analysis')}</span>;
    }
    if (content === '[[image]]') {
      return <span className="msg-meta"><Icon.camera size={14} /> {t('Kamera görüntüsü', 'Camera image')}</span>;
    }
    return content;
  };

  const apps = [
    { id: 'chrome', name: 'Google Chrome', icon: <AppIcon.chrome />, cmd: t('Tarayıcıyı aç', 'Open the browser') },
    { id: 'spotify', name: 'Spotify', icon: <AppIcon.spotify />, cmd: t("Spotify'ı aç", 'Open Spotify') },
    { id: 'vscode', name: 'VS Code', icon: <AppIcon.vscode />, cmd: t('VS Code aç', 'Open VS Code') },
    { id: 'notepad', name: t('Not Defteri', 'Notepad'), icon: <AppIcon.notes />, cmd: t('Not defterini aç', 'Open Notepad') },
    { id: 'calc', name: t('Hesap Makinesi', 'Calculator'), icon: <AppIcon.calculator />, cmd: t('Hesap makinesi aç', 'Open Calculator') },
  ];

  const suggestions = [
    { icon: <Icon.news size={16} />, label: t('Günün haberlerini özetle', 'Summarize today’s news'), cmd: t('Günün önemli haberlerini özetle', 'Summarize today’s top news') },
    { icon: <Icon.note size={16} />, label: t('Bugünkü hedeflerimi not al', 'Take a note of today’s goals'), cmd: t('Bugünkü hedeflerimi not al', 'Take a note of my goals for today') },
    { icon: <Icon.clock size={16} />, label: t('10 dakika sonra su içmeyi hatırlat', 'Remind me to drink water in 10 min'), cmd: t('10 dakika sonra bana su içmeyi hatırlat', 'Remind me to drink water in 10 minutes') },
    { icon: <Icon.music size={16} />, label: t('Lo-fi müzik aç', 'Play some lo-fi music'), cmd: t("YouTube'dan lo-fi müzik aç", 'Play lo-fi music from YouTube') },
    { icon: <Icon.display size={16} />, label: t('Ekrandaki kontrolleri numaralandır', 'Number screen controls'), cmd: t('Numaraları göster', 'Show numbers') },
    { icon: <Icon.display size={16} />, label: t('Bilgisayarım nasıl?', 'How is my computer doing?'), cmd: t('Bilgisayarımın durumu nasıl?', 'How is my computer doing?') },
  ];

  const panelSpring = { type: 'spring', bounce: 0, duration: 0.42 } as const;
  const layoutSpring = { type: 'spring', bounce: 0.12, duration: 0.45 } as const;

  return (
    <MotionConfig reducedMotion="user">
    <div className={`app-container ${mirrorMode ? 'mirror-on' : ''}`}>
      {/* Mirror mode: the webcam fills the window, everything floats on top */}
      <AnimatePresence>
        {mirrorMode && (
          <motion.div
            className="mirror-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: camera.stream ? 1 : 0.4 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.6 }}
            aria-hidden="true"
          >
            <video
              ref={(el) => { mirrorVideoRef.current = el; if (el && el.srcObject !== camera.stream) el.srcObject = camera.stream; }}
              autoPlay
              muted
              playsInline
            />
            <div className="mirror-scrim" />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Window chrome */}
      <div className="titlebar">
        <div className="titlebar-title">Shaz</div>
        <div className="titlebar-controls">
          <button className="titlebar-btn" aria-label={t('Küçült', 'Minimize')} onClick={() => handleWindowControl('minimize')}>
            <svg width="10" height="10" viewBox="0 0 10 10"><line x1="0" y1="5" x2="10" y2="5" stroke="currentColor" strokeWidth="1" /></svg>
          </button>
          <button className="titlebar-btn" aria-label={t('Büyüt', 'Maximize')} onClick={() => handleWindowControl('maximize')}>
            <svg width="10" height="10" viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1" /></svg>
          </button>
          <button className="titlebar-btn close" aria-label={t('Kapat', 'Close')} onClick={() => handleWindowControl('close')}>
            <svg width="10" height="10" viewBox="0 0 10 10"><path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" strokeWidth="1" /></svg>
          </button>
        </div>
      </div>

      <div className="layout">
        {/* Drawer backdrop on narrow windows */}
        <AnimatePresence>
          {isNarrow && showSidebar && (
            <motion.div
              className="drawer-backdrop"
              onClick={() => setShowSidebar(false)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
            />
          )}
        </AnimatePresence>

        {/* Sidebar — macOS source list (a slide-in drawer on narrow windows) */}
        <aside className={`left-sidebar ${showSidebar ? 'open' : ''}`} aria-hidden={isNarrow && !showSidebar}>
          <div className="sidebar-section-title">{t('Sistem', 'System')}</div>
          <div className="sys-widget">
            <Gauge
              value={systemStats.cpuUsage}
              label={t('İşlemci', 'CPU')}
              detail={systemStats.cores ? t(`${systemStats.cores} çekirdek`, `${systemStats.cores} cores`) : t('Ölçülüyor', 'Measuring')}
            />
            <span className="sys-divider" />
            <Gauge
              value={systemStats.memUsage}
              label={t('Bellek', 'Memory')}
              detail={`${systemStats.usedMemGB} / ${systemStats.totalMemGB} GB`}
            />
          </div>

          <div className="sidebar-section-title">{t('Uygulamalar', 'Apps')}</div>
          <div className="nav-list">
            {apps.map(a => (
              <button
                key={a.id}
                className={`nav-row app ${activeApp === a.id ? 'active' : ''}`}
                onClick={() => handleAppLaunch(a.id, a.cmd)}
              >
                <span className="app-icon">{a.icon}</span>
                <span className="row-label">{a.name}</span>
                {activeApp === a.id && <span className="live-dot" />}
              </button>
            ))}
          </div>

          <div className="sidebar-section-title">{t('Medya', 'Media')}</div>
          <div className="media-group">
            <button className="media-btn" onClick={() => handleMediaControl('voldown')} title={t('Sesi kıs', 'Volume down')} aria-label={t('Sesi kıs', 'Volume down')}>
              <Icon.volLow size={16} />
            </button>
            <button className="media-btn primary" onClick={() => handleMediaControl('playpause')} title={t('Oynat / Duraklat', 'Play / Pause')} aria-label={t('Oynat / Duraklat', 'Play / Pause')}>
              <Icon.playPause size={18} />
            </button>
            <button className="media-btn primary" onClick={() => handleMediaControl('next')} title={t('Sonraki', 'Next')} aria-label={t('Sonraki', 'Next')}>
              <Icon.forward size={18} />
            </button>
            <button className="media-btn" onClick={() => handleMediaControl('volup')} title={t('Sesi aç', 'Volume up')} aria-label={t('Sesi aç', 'Volume up')}>
              <Icon.volHigh size={16} />
            </button>
          </div>

          <div className="sidebar-section-title">{t('Araçlar', 'Tools')}</div>
          <div className="nav-list">
            <button className="nav-row tool" onClick={() => { closeDrawer(); handleAnalyzeScreen(); }}>
              <span className="tool-icon blue"><ToolGlyph.display /></span>
              <span className="row-label">{t('Ekranı Analiz Et', 'Analyze Screen')}</span>
            </button>
            <button className="nav-row tool" onClick={() => { closeDrawer(); void sendTextMessage(t('Numaraları göster', 'Show numbers')); }}>
              <span className="tool-icon indigo"><ToolGlyph.numbers /></span>
              <span className="row-label">{t('Kontrol Numaraları', 'Control Numbers')}</span>
            </button>
            <button className={`nav-row tool ${showCamera ? 'active' : ''}`} onClick={() => { closeDrawer(); handleToggleCamera(); }}>
              <span className="tool-icon gray"><ToolGlyph.camera /></span>
              <span className="row-label">{t('Kamerayla Analiz', 'Camera Analysis')}</span>
            </button>
            <button className={`nav-row tool ${showNews ? 'active' : ''}`} onClick={() => { closeDrawer(); void openNews('all'); }}>
              <span className="tool-icon red"><ToolGlyph.news /></span>
              <span className="row-label">{t('Günün Haberleri', 'Top Stories')}</span>
            </button>
            <button className={`nav-row tool ${mirrorMode ? 'active' : ''}`} onClick={() => { closeDrawer(); setMirrorMode(!mirrorMode); }}>
              <span className="tool-icon teal"><ToolGlyph.mirror /></span>
              <span className="row-label">{t('Ayna Modu', 'Mirror Mode')}</span>
              {mirrorMode && <span className="live-dot" />}
            </button>
            <button className={`nav-row tool ${gesturesOn ? 'active' : ''}`} onClick={() => { closeDrawer(); setGesturesOn(!gesturesOn); }}>
              <span className="tool-icon orange"><ToolGlyph.hand /></span>
              <span className="row-label">{t('El Hareketleri', 'Hand Gestures')}</span>
              {gesturesOn && <span className="live-dot" />}
            </button>
            <button className={`nav-row tool ${isLiveMode ? 'active' : ''}`} onClick={() => { closeDrawer(); toggleLiveMode(); }}>
              <span className="tool-icon green"><ToolGlyph.bolt /></span>
              <span className="row-label">{t('Canlı Ses (Live)', 'Live Voice')}</span>
              {isLiveMode && <span className="live-dot" />}
            </button>
            {isElectronApp && (
              <button className={`nav-row tool ${showCommandCenter ? 'active' : ''}`} onClick={() => { closeDrawer(); setShowCommandCenter(true); }}>
                <span className="tool-icon purple"><ToolGlyph.gear /></span>
                <span className="row-label">{t('Komuta Merkezi v3', 'Command Center v3')}</span>
              </button>
            )}
            <button className={`nav-row tool ${showNotes ? 'active' : ''}`} onClick={() => { closeDrawer(); handleLoadNotes(); }}>
              <span className="tool-icon yellow"><ToolGlyph.note /></span>
              <span className="row-label">{t('Notlar', 'Notes')}</span>
            </button>
            <button className={`nav-row tool ${showQR ? 'active' : ''}`} onClick={() => { closeDrawer(); handleOpenQR(); }}>
              <span className="tool-icon green"><ToolGlyph.phone /></span>
              <span className="row-label">{t('Telefondan Bağlan', 'Connect Phone')}</span>
            </button>
            <button className={`nav-row tool ${showRoutines ? 'active' : ''}`} onClick={() => { closeDrawer(); setShowRoutines(true); }}>
              <span className="tool-icon purple"><ToolGlyph.bolt /></span>
              <span className="row-label">{t('Komutlar', 'Commands')}</span>
            </button>
            <button className="nav-row tool" onClick={() => { closeDrawer(); setShowSettings(true); }}>
              <span className="tool-icon graphite"><ToolGlyph.gear /></span>
              <span className="row-label">{t('Ayarlar', 'Settings')}</span>
            </button>
          </div>

          <button className="sidebar-footer" onClick={() => openExternalLink('https://shazagency.com')}>
            Designed by <strong>Shaz Agency</strong>
            <Icon.arrowUpRight size={11} />
          </button>
        </aside>

        {/* Stage */}
        <main className={`main-content ${showNews ? 'news-open' : ''} ${video ? 'video-open' : ''}`}>
          {/* Toolbar */}
          <div className="toolbar" role="toolbar">
            {isNarrow && (
              <>
                <button
                  className={`tool-btn ${showSidebar ? 'on' : ''}`}
                  onClick={() => setShowSidebar(!showSidebar)}
                  data-tip={t('Menü', 'Menu')}
                  aria-pressed={showSidebar}
                  aria-label={t('Menü', 'Menu')}
                >
                  <Icon.sidebar size={17} />
                </button>
                <span className="toolbar-divider" />
              </>
            )}
            <button
              className={`tool-btn ${isAlwaysListening ? 'on' : ''}`}
              onClick={toggleAlwaysListening}
              data-tip={isAlwaysListening ? t('“Wake Up Shaz” açık', '“Wake Up Shaz” on') : t('“Wake Up Shaz” ile uyandır', 'Wake with “Wake Up Shaz”')}
              aria-pressed={isAlwaysListening}
              aria-label={t('Sürekli dinleme', 'Always listening')}
            >
              <Icon.waveform size={17} />
            </button>
            <button
              className={`tool-btn ${isMuted ? 'danger' : ''}`}
              onClick={toggleMute}
              data-tip={isMuted ? t('Mikrofonu aç', 'Unmute') : t('Mikrofonu kapat', 'Mute')}
              aria-pressed={isMuted}
              aria-label={t('Mikrofon', 'Microphone')}
            >
              {isMuted ? <Icon.micOff size={17} /> : <Icon.mic size={17} />}
            </button>
            <span className="toolbar-divider" />
            <button
              className={`tool-btn ${showChat ? 'on' : ''}`}
              onClick={() => setShowChat(!showChat)}
              data-tip={t('Sohbet', 'Chat')}
              aria-pressed={showChat}
              aria-label={t('Sohbet', 'Chat')}
            >
              <Icon.bubble size={17} />
            </button>
            <button
              className={`tool-btn ${showNews ? 'on' : ''}`}
              onClick={() => (showNews ? closeNews() : void openNews('all'))}
              data-tip={t('Günün haberleri', 'Top stories')}
              aria-pressed={showNews}
              aria-label={t('Haberler', 'News')}
            >
              <Icon.news size={17} />
            </button>
            <button
              className={`tool-btn ${mirrorMode ? 'on' : ''}`}
              onClick={() => setMirrorMode(!mirrorMode)}
              data-tip={mirrorMode ? t('Ayna modunu kapat', 'Turn off mirror') : t('Ayna modu', 'Mirror mode')}
              aria-pressed={mirrorMode}
              aria-label={t('Ayna modu', 'Mirror mode')}
            >
              <Icon.mirror size={17} />
            </button>
            <button
              className={`tool-btn ${gesturesOn ? 'on' : ''}`}
              onClick={() => setGesturesOn(!gesturesOn)}
              data-tip={gesturesOn ? t('El hareketlerini kapat', 'Turn off gestures') : t('El hareketleriyle kontrol', 'Hand gestures')}
              aria-pressed={gesturesOn}
              aria-label={t('El hareketleri', 'Hand gestures')}
            >
              <Icon.hand size={17} />
            </button>
            <span className="toolbar-divider" />
            <button
              className="tool-btn"
              onClick={() => setShowSettings(true)}
              data-tip={t('Ayarlar', 'Settings')}
              aria-label={t('Ayarlar', 'Settings')}
            >
              <Icon.gear size={17} />
            </button>
          </div>

          {/* Error toast */}
          <AnimatePresence>
            {errorMessage && (
              <motion.div
                className="toast"
                role="alert"
                style={{ x: '-50%' }}
                initial={{ opacity: 0, y: -16, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -16, scale: 0.96 }}
                transition={panelSpring}
              >
                <span className="toast-icon"><Icon.alert size={16} /></span>
                <span className="toast-text">
                  <strong>{errorTitle()}</strong>
                  <span title={errorMessage}>{errorMessage}</span>
                </span>
                <button className="btn btn-plain" onClick={handleErrorAction}>
                  {errorKind === 'auth' || errorKind === 'key' ? t('Ayarlar', 'Settings') : t('Tekrar Dene', 'Try Again')}
                </button>
                <button className="icon-btn toast-close" onClick={clearError} aria-label={t('Kapat', 'Dismiss')}>
                  <Icon.close size={10} />
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="ai-presence">
            <div className="fui-radar-backdrop" />

            {/* 3D Visualizer Orb Canvas (unchanged) */}
            <motion.div
              className={`orb-container ${orbStyle}`}
              onClick={handleOrbClick}
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.96 }}
              role="button"
              aria-label={t('Konuş', 'Talk')}
            >
              <Canvas camera={{ position: [0, 0, 4.3], fov: 46 }}>
                <ambientLight intensity={0.6} />
                <pointLight position={[10, 10, 10]} intensity={1.5} color="#00f0ff" />
                <pointLight position={[-10, -10, -10]} intensity={0.8} color="#ff007f" />
                <pointLight position={[0, 0, 5]} intensity={0.5} />
                {orbStyle === 'plasma'
                  ? <OrbPlasma status={status} audioLevel={audioLevel} motionRef={orbMotionRef} />
                  : orbStyle === 'galaxy'
                    ? <OrbGalaxy status={status} audioLevel={audioLevel} motionRef={orbMotionRef} />
                    : <Orb status={status} audioLevel={audioLevel} motionRef={orbMotionRef} />}
              </Canvas>
            </motion.div>

            {pendingDesktopConfirm && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 14px',
                  borderRadius: 16,
                  background: 'rgba(15, 23, 42, 0.85)',
                  border: '1px solid rgba(56, 189, 248, 0.45)',
                  backdropFilter: 'blur(16px)',
                  fontSize: 13,
                  color: '#f8fafc',
                  maxWidth: 460,
                }}
              >
                <span style={{ flex: 1 }}>{pendingDesktopConfirm}</span>
                <button
                  onClick={() => confirmDesktopAction(true)}
                  style={{
                    padding: '5px 12px',
                    borderRadius: 10,
                    border: 'none',
                    background: '#38bdf8',
                    color: '#0f172a',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {t('Onayla', 'Allow')}
                </button>
                <button
                  onClick={() => confirmDesktopAction(false)}
                  style={{
                    padding: '5px 12px',
                    borderRadius: 10,
                    border: '1px solid rgba(255,255,255,0.2)',
                    background: 'transparent',
                    color: '#cbd5e1',
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                >
                  {t('İptal', 'Cancel')}
                </button>
              </div>
            )}

            {/* Status capsule — fixed-height slot keeps the orb from shifting between states */}
            <div className="capsule-slot">
              <motion.div
                className={`status-capsule ${status}`}
                onClick={handleOrbClick}
                transition={layoutSpring}
                style={{ borderRadius: 22 }}
                whileTap={{ scale: 0.97 }}
                role="button"
                aria-live="polite"
              >
                <div className="capsule-lead">{renderCapsuleLead()}</div>
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={status}
                    className="capsule-text"
                    initial={{ opacity: 0, filter: 'blur(3px)' }}
                    animate={{ opacity: 1, filter: 'blur(0px)' }}
                    exit={{ opacity: 0, filter: 'blur(3px)' }}
                    transition={{ duration: 0.16 }}
                  >
                    {renderCapsuleText()}
                  </motion.div>
                </AnimatePresence>
                {status === 'idle' && <span className="kbd">Alt + Space</span>}
                {isActive && (
                  <motion.button
                    className="capsule-stop"
                    onClick={(e) => { e.stopPropagation(); stopVoiceChat(); }}
                    title={t('Durdur (Esc)', 'Stop (Esc)')}
                    aria-label={t('Durdur', 'Stop')}
                    initial={{ opacity: 0, scale: 0.6 }}
                    animate={{ opacity: 1, scale: 1 }}
                  >
                    <svg width="10" height="10" viewBox="0 0 10 10"><rect width="10" height="10" rx="2.5" fill="currentColor" /></svg>
                  </motion.button>
                )}
              </motion.div>
              <div className="stage-hint" style={{ visibility: isAlwaysListening && status === 'idle' ? 'visible' : 'hidden' }}>
                {t('“Wake Up Shaz” demeniz yeterli', 'Just say “Wake Up Shaz”')}
              </div>
            </div>
          </div>

          {mirrorMode && <MirrorClock tr={isTr} />}

          <AnimatePresence>
            {showNews && (
              <NewsPanel
                key="news"
                brief={newsBrief}
                loading={newsLoading}
                error={newsError}
                category={newsCategory}
                onCategory={(c) => { setNewsCategory(c); setNewsSelected(0); }}
                selected={newsSelected}
                onSelect={setNewsSelected}
                onRefresh={() => void loadNews(true)}
                onClose={closeNews}
                onRead={readStory}
                onOpenLink={openExternalLink}
                tr={isTr}
              />
            )}
          </AnimatePresence>

          <AnimatePresence>
            {video && (
              <VideoPanel
                key="video"
                videos={video.videos}
                index={video.index}
                onIndex={setVideoIndex}
                onClose={closeVideo}
                command={videoCmd}
                onPlayingChange={onVideoPlaying}
                handOffset={videoHandOffset}
                tr={isTr}
              />
            )}
          </AnimatePresence>

          <SpatialFilesPanel
            open={filesOpen}
            files={quickFiles}
            loading={filesLoading}
            handOffset={filesHandOffset}
            onOpenFile={(f) => void handleOpenQuickFile(f)}
            onRefresh={() => void loadQuickFiles()}
            onClose={() => setFilesOpen(false)}
            tr={isTr}
          />

          <SpatialWheel
            open={wheelOpen}
            menu={wheelMenu}
            store={gestures.store}
            onMenu={setWheelMenu}
            onAction={handleWheelAction}
            onClose={() => setWheelOpen(false)}
            mirrorMode={mirrorMode}
            osAirMouse={osAirMouse}
            isLiveMode={isLiveMode}
            isListening={isActive}
            tr={isTr}
          />

          {gesturesOn && (
            <GestureDock
              ready={gestures.ready}
              onRetry={camera.error ? camera.retry : undefined}
              error={gestures.error || camera.error}
              store={gestures.store}
              toast={gestureToast}
              wheelOpen={wheelOpen}
              filesOpen={filesOpen}
              mirrorMode={mirrorMode}
              osAirMouse={osAirMouse}
              showSkeleton={showSkeleton}
              isActive={isActive}
              onToggleListen={handleOrbClick}
              onToggleWheel={() => { setWheelMenu('root'); setWheelOpen(v => !v); }}
              onToggleOsAirMouse={isElectronApp ? () => setOsAirMouse(v => !v) : undefined}
              onToggleSkeleton={() => setShowSkeleton(!showSkeleton)}
              onOpenCalibration={() => setShowCalibration(true)}
              onOpenMenu={(m) => { setWheelMenu(m); setWheelOpen(true); }}
              onToggleFiles={toggleFilesPanel}
              onToggleMirror={() => setMirrorMode(!mirrorMode)}
              onDisableGestures={() => { setGesturesOn(false); setOsAirMouse(false); setWheelOpen(false); setFilesOpen(false); }}
              tr={isTr}
            />
          )}
        </main>

        {/* Chat panel */}
        <AnimatePresence initial={false}>
          {showChat && (
            <motion.div
              className="chat-shell"
              initial={{ width: 0 }}
              animate={{ width: isPhone ? vw : 340 }}
              exit={{ width: 0 }}
              transition={panelSpring}
            >
              <aside className="chat-sidebar" style={{ width: isPhone ? vw : 340 }}>
                <div className="chat-header">
                  <span className="chat-title">{t('Sohbet', 'Chat')}</span>
                  <div className="chat-header-actions">
                    {conversation.length > 0 && (
                      <button className="icon-btn" onClick={clearConversation} aria-label={t('Sohbeti temizle', 'Clear chat')} title={t('Sohbeti temizle', 'Clear chat')}>
                        <Icon.trash size={12} />
                      </button>
                    )}
                    <button className="icon-btn" onClick={() => setShowChat(false)} aria-label={t('Sohbeti kapat', 'Close chat')}>
                      <Icon.close size={12} />
                    </button>
                  </div>
                </div>

                <div className="chat-messages" ref={chatMessagesRef}>
                  {conversation.length === 0 && (
                    <div className="chat-empty-state">
                      <div className="chat-empty-title">{t('Size nasıl yardımcı olabilirim?', 'How can I help?')}</div>
                      <p className="chat-empty-desc">
                        {t('Konuşmak için küreye dokunun ya da aşağıya yazın.', 'Tap the orb to talk, or type below.')}
                      </p>
                      <div className="suggestion-list">
                        {suggestions.map(sg => (
                          <button key={sg.label} className="suggestion" onClick={() => sendTextMessage(sg.cmd)}>
                            {sg.icon}
                            <span>{sg.label}</span>
                            <span className="chev"><Icon.chevron size={12} /></span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {conversation.map((msg, i) => {
                    if (msg.role === 'system') {
                      return (
                        <motion.div
                          key={i}
                          className="chat-action"
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ type: 'spring', bounce: 0, duration: 0.3 }}
                        >
                          <Icon.bolt size={11} />
                          <span>{msg.content}</span>
                        </motion.div>
                      );
                    }
                    const prev = conversation[i - 1];
                    const next = conversation[i + 1];
                    const runStart = !prev || prev.role !== msg.role;
                    const tail = !next || next.role !== msg.role;
                    return (
                      <motion.div
                        key={i}
                        className={`chat-bubble ${msg.role} ${runStart ? 'run-start' : ''} ${tail ? 'tail' : ''}`}
                        initial={{ opacity: 0, y: 8, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        transition={{ type: 'spring', bounce: 0, duration: 0.3 }}
                        style={{ transformOrigin: msg.role === 'user' ? 'bottom right' : 'bottom left' }}
                      >
                        {formatMessage(msg.content)}
                      </motion.div>
                    );
                  })}
                </div>

                <div className="chat-input-container">
                  <div className="chat-input-wrap">
                    <input
                      type="text"
                      className="chat-input"
                      placeholder={t('Shaz’a yazın', 'Message Shaz')}
                      value={textInput}
                      onChange={(e) => setTextInput(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && handleSendText()}
                    />
                    <AnimatePresence>
                      {textInput.trim() && (
                        <motion.button
                          className="chat-send-btn"
                          onClick={handleSendText}
                          aria-label={t('Gönder', 'Send')}
                          initial={{ opacity: 0, scale: 0.5 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.5 }}
                          transition={{ type: 'spring', bounce: 0.2, duration: 0.28 }}
                          whileTap={{ scale: 0.9 }}
                        >
                          <Icon.arrowUp size={15} />
                        </motion.button>
                      )}
                    </AnimatePresence>
                  </div>
                </div>
              </aside>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {gesturesOn && gestures.ready && !osAirMouse && (
        <HandCursor store={gestures.store} clickFx={clickFx} osAirMouse={osAirMouse} />
      )}
      {gesturesOn && gestures.ready && (
        <>
          <HandSkeletonHud store={gestures.store} visible={showSkeleton} osAirMouse={osAirMouse} tr={isTr} />
          <AirVolumeDial active={volDial.active} deltaAccum={volDial.delta} tr={isTr} />
          <HandCalibrationOverlay
            open={showCalibration}
            store={gestures.store}
            onComplete={(boxX, boxY) => {
              const next = { boxX, boxY };
              setHandBox(next);
              localStorage.setItem('shaz_hand_box', JSON.stringify(next));
              setShowCalibration(false);
              setGestureToast(g => ({ label: isTr ? 'Kalibrasyon Kaydedildi' : 'Calibration Saved', n: (g?.n || 0) + 1 }));
            }}
            onReset={() => {
              setHandBox(null);
              localStorage.removeItem('shaz_hand_box');
              setGestureToast(g => ({ label: isTr ? 'Varsayılan Alan' : 'Default Area', n: (g?.n || 0) + 1 }));
            }}
            onClose={() => setShowCalibration(false)}
            tr={isTr}
          />
        </>
      )}

      {/* Notes */}
      <Sheet open={showNotes} onClose={() => setShowNotes(false)} width={480}>
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">{t('Notlar', 'Notes')}</h2>
            <p className="sheet-subtitle">{t('Sesle ya da buradan eklediğiniz notlar.', 'Notes you added by voice or here.')}</p>
          </div>
          <button className="btn btn-plain" onClick={() => setShowNotes(false)}>{t('Bitti', 'Done')}</button>
        </div>

        <div className="group">
          <div className="group-row">
            <input
              type="text"
              className="text-field"
              placeholder={t('Yeni not', 'New note')}
              value={newNoteText}
              onChange={(e) => setNewNoteText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAddNote()}
            />
            <button className="btn btn-primary" onClick={handleAddNote} disabled={!newNoteText.trim()}>{t('Ekle', 'Add')}</button>
          </div>
        </div>

        <div className="group" style={{ marginTop: 12 }}>
          {notes.length === 0 && <div className="empty-hint">{t('Henüz not yok.', 'No notes yet.')}</div>}
          {notes.map(note => (
            <div key={note.id} className="note-row">
              <div style={{ minWidth: 0 }}>
                <div className="note-text">{note.text}</div>
                <div className="note-date">{note.date}</div>
              </div>
              <button className="icon-btn note-delete" onClick={() => handleDeleteNote(note.id)} aria-label={t('Notu sil', 'Delete note')} style={{ color: 'var(--red)' }}>
                <Icon.trash size={13} />
              </button>
            </div>
          ))}
        </div>
      </Sheet>

      {/* Camera */}
      <Sheet open={showCamera} onClose={handleToggleCamera} width={520}>
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">{t('Kamerayla Analiz', 'Camera Analysis')}</h2>
            <p className="sheet-subtitle">{t('Görüntüyü yakalayın, Shaz ne gördüğünü anlatsın.', 'Capture a frame and Shaz will describe what it sees.')}</p>
          </div>
        </div>
        <div className="camera-frame">
          <video ref={(el) => { videoRef.current = el; if (el && el.srcObject !== camera.stream) el.srcObject = camera.stream; }} autoPlay playsInline muted />
          {!camera.stream && (
            <div className="camera-status">
              <span>{camera.error || t('Kamera açılıyor…', 'Opening the camera…')}</span>
              {camera.error && <button className="btn btn-secondary btn-sm" onClick={camera.retry}>{t('Tekrar dene', 'Try again')}</button>}
            </div>
          )}
        </div>
        <canvas ref={canvasRef} style={{ display: 'none' }} />
        <div className="sheet-footer">
          <button className="btn btn-secondary" onClick={handleToggleCamera}>{t('Vazgeç', 'Cancel')}</button>
          <button className="btn btn-primary" onClick={handleCaptureAndAnalyze}>{t('Analiz Et', 'Analyze')}</button>
        </div>
      </Sheet>

      {/* Phone */}
      <Sheet open={showQR && !!qrData} onClose={() => setShowQR(false)} width={380}>
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">{t('Telefondan Bağlan', 'Connect Your Phone')}</h2>
            <p className="sheet-subtitle">{t('Aynı Wi‑Fi ağındayken QR kodu telefonunuzun kamerasıyla okutun.', 'On the same Wi‑Fi, scan this code with your phone’s camera.')}</p>
          </div>
        </div>
        {qrData && (
          <div style={{ textAlign: 'center' }}>
            <div className="qr-frame"><QRCodeSVG value={qrData.url} size={188} /></div>
            <div className="qr-url">{qrData.url}</div>
          </div>
        )}
        <div className="sheet-footer">
          <button className="btn btn-primary" onClick={() => setShowQR(false)}>{t('Bitti', 'Done')}</button>
        </div>
      </Sheet>

      <CommandCenterModal
        open={showCommandCenter}
        onClose={() => setShowCommandCenter(false)}
        language={language}
        appSettings={appSettings}
        onUpdateSettings={(patch) => void updateAppSettings(patch)}
        onAskShaz={(text) => sendTextMessage(text)}
      />

      {/* Custom commands */}
      <Sheet open={showRoutines} onClose={() => setShowRoutines(false)} width={560}>
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">{t('Özel Komutlar', 'Custom Commands')}</h2>
            <p className="sheet-subtitle">
              {t('Bir cümle söylediğinizde Shaz’ın ne diyeceğini ve ne yapacağını belirleyin. Değişiklikler hemen kaydedilir.', 'Choose what Shaz says and does when you say a phrase. Changes are saved right away.')}
            </p>
          </div>
          <button className="btn btn-plain" onClick={() => setShowRoutines(false)}>{t('Bitti', 'Done')}</button>
        </div>
        <RoutinesEditor
          routines={routines}
          onChange={setRoutines}
          language={language}
          onTry={(r) => { setShowRoutines(false); sendTextMessage(r.trigger.trim() ? r.trigger.trim() : 'Wake Up Shaz'); }}
        />
      </Sheet>

      {/* Settings */}
      <Sheet open={showSettings} onClose={handleCloseSettings} width={460}>
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">{hasSavedKey ? t('Ayarlar', 'Settings') : t('Shaz’a Hoş Geldiniz', 'Welcome to Shaz')}</h2>
            <p className="sheet-subtitle">
              {hasSavedKey
                ? t('Asistanınızın bağlantısını ve sesini ayarlayın.', 'Adjust your assistant’s connection and voice.')
                : t('Başlamak için Google Gemini API anahtarınızı girin.', 'Enter your Google Gemini API key to get started.')}
            </p>
          </div>
          <button className="icon-btn" onClick={handleCloseSettings} aria-label={t('Kapat', 'Close')}>
            <Icon.close size={12} />
          </button>
        </div>

        <div className="group-label">{t('Gemini API Anahtarı', 'Gemini API Key')}</div>
        <div className="group">
          <div className="group-row stack">
            <input
              type="password"
              className="text-field"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="AIzaSy…"
              autoFocus={!hasSavedKey}
            />
          </div>
        </div>
        <div className="group-footnote conn-row">
          <span>
            {appSettings.secretsEncrypted
              ? t('Anahtar Windows DPAPI ile şifrelenerek yalnızca bu cihazda saklanır.', 'Key is encrypted via Windows DPAPI on this device only.')
              : t('Anahtar yalnızca bu cihazda saklanır.', 'The key is stored only on this device.')}{' '}
            <button className="link-btn" onClick={() => openExternalLink('https://aistudio.google.com/apikey')}>
              {t('Anahtar al', 'Get a key')}
            </button>
          </span>
          <button className="btn btn-secondary btn-sm" onClick={handleTestConnection} disabled={!apiKey.trim() || connTest.state === 'testing'}>
            {connTest.state === 'testing' ? t('Deneniyor…', 'Testing…') : t('Bağlantıyı Test Et', 'Test Connection')}
          </button>
        </div>
        {connTest.state !== 'idle' && connTest.state !== 'testing' && (
          <div className={`conn-result ${connTest.state}`}>
            {connTest.state === 'ok' ? <Icon.check size={13} /> : <Icon.alert size={13} />}
            <span>{connTest.message}</span>
          </div>
        )}

        <div className="group-label" style={{ marginTop: 16 }}>{t('Genel', 'General')}</div>
        <div className="group">
          <div className="group-row">
            <span>{t('Dil', 'Language')}</span>
            <Segmented
              id="lang"
              value={language}
              onChange={(v) => { setLanguage(v as ShazLanguage); localStorage.setItem('shaz_language', v); }}
              options={[{ value: 'tr-TR', label: 'Türkçe' }, { value: 'en-US', label: 'English' }]}
            />
          </div>
          <div className="group-row">
            <span>{t('Küre görünümü', 'Orb style')}</span>
            <Segmented
              id="orb"
              value={orbStyle}
              onChange={(v) => setOrbStyle(v as 'plasma' | 'galaxy' | 'classic')}
              options={[
                { value: 'plasma', label: t('Plazma', 'Plasma') },
                { value: 'galaxy', label: t('Galaksi', 'Galaxy') },
                { value: 'classic', label: t('Klasik', 'Classic') },
              ]}
            />
          </div>
        </div>

        <div className="group-label" style={{ marginTop: 16 }}>{t('Komutlar', 'Commands')}</div>
        <div className="group">
          <div className="group-row">
            <span>
              {t('Özel komutlar', 'Custom commands')}
              <span className="row-sub">{t(`${routines.length} komut`, `${routines.length} commands`)}</span>
            </span>
            <button className="btn btn-secondary btn-sm" onClick={() => { setShowSettings(false); setShowRoutines(true); }}>
              {t('Düzenle', 'Edit')}
            </button>
          </div>
        </div>
        <div className="group-footnote">
          {t('Örn. “Wake Up Shaz” dediğinizde “Merhaba efendim, hoş geldiniz” deyip Brave’i açsın.', 'E.g. when you say “Wake Up Shaz”, greet you and open Brave.')}
        </div>

        <div className="group-label" style={{ marginTop: 16 }}>{t('Arka Plan & Başlangıç', 'Background & Startup')}</div>
        <div className="group">
          <div className="group-row">
            <span>{t('“Wake Up Shaz” ile uyandır', 'Wake with “Wake Up Shaz”')}</span>
            <Switch checked={isAlwaysListening} onChange={toggleAlwaysListening} label={t('“Wake Up Shaz” ile uyandır', 'Wake with “Wake Up Shaz”')} />
          </div>
          {isElectronApp && (
            <>
              <div className="group-row">
                <span>
                  {t('Bilgisayar açılınca başlat', 'Start with Windows')}
                  <span className="row-sub">
                    {t('Oturum açıldığında otomatik çalışır', 'Starts automatically at logon')}
                  </span>
                </span>
                <Switch
                  checked={appSettings.openAtLogin}
                  onChange={() => updateAppSettings({ openAtLogin: !appSettings.openAtLogin })}
                  disabled={!appSettings.canAutoStart}
                  label={t('Bilgisayar açılınca başlat', 'Start with Windows')}
                />
              </div>
              <div className="group-row">
                <span>{t('Başlangıç modu', 'Startup mode')}</span>
                <Segmented
                  id="startupMode"
                  value={appSettings.startupMode}
                  onChange={(v) => updateAppSettings({ startupMode: v as 'mini' | 'tray' | 'full' })}
                  options={[
                    { value: 'mini', label: t('Küçük HUD', 'Mini HUD') },
                    { value: 'tray', label: t('Tepsi', 'Tray') },
                    { value: 'full', label: t('Tam Ekran', 'Full') },
                  ]}
                />
              </div>
              <div className="group-row">
                <span>{t('Dynamic Island Mini HUD', 'Dynamic Island Mini HUD')}</span>
                <Switch checked={appSettings.miniBar} onChange={() => updateAppSettings({ miniBar: !appSettings.miniBar })} label={t('Dynamic Island Mini HUD', 'Dynamic Island Mini HUD')} />
              </div>
              <div className="group-row">
                <span>{t('Tam ekran oyun/videoda gizle', 'Hide on fullscreen games/video')}</span>
                <Switch checked={appSettings.hideOnFullscreen} onChange={() => updateAppSettings({ hideOnFullscreen: !appSettings.hideOnFullscreen })} label={t('Tam ekran oyun/videoda gizle', 'Hide on fullscreen games/video')} />
              </div>
              <div className="group-row">
                <span>{t('Kenara yapıştır (Edge Snap)', 'Snap to screen edges')}</span>
                <Switch checked={appSettings.edgeSnap} onChange={() => updateAppSettings({ edgeSnap: !appSettings.edgeSnap })} label={t('Kenara yapıştır (Edge Snap)', 'Snap to screen edges')} />
              </div>
              <div className="group-row">
                <span>
                  {t('Kapatınca 3D belleği boşalt', 'Unload 3D window on close')}
                  <span className="row-sub">{t('Ultra hafif RAM/GPU modu', 'Ultra-low RAM/GPU background mode')}</span>
                </span>
                <Switch checked={appSettings.unloadMainOnClose} onChange={() => updateAppSettings({ unloadMainOnClose: !appSettings.unloadMainOnClose })} label={t('Kapatınca 3D belleği boşalt', 'Unload 3D window on close')} />
              </div>
              <div className="group-row">
                <span>
                  {t('Akıllı ses kısma (Audio Ducking)', 'Smart Audio Ducking')}
                  <span className="row-sub">{t('Shaz dinlerken/konuşurken arka plan sesini kısar', 'Lowers background media volume while speaking/listening')}</span>
                </span>
                <Switch checked={appSettings.audioDucking} onChange={() => updateAppSettings({ audioDucking: !appSettings.audioDucking })} label={t('Akıllı ses kısma', 'Audio Ducking')} />
              </div>
              <div className="group-row">
                <span>
                  {t('Bağlam farkındalığı (Aktif Pencere & Pano)', 'Context awareness (Active Window & Clipboard)')}
                </span>
                <Switch checked={appSettings.contextAwareness} onChange={() => updateAppSettings({ contextAwareness: !appSettings.contextAwareness })} label={t('Bağlam farkındalığı', 'Context awareness')} />
              </div>
              <div className="group-row">
                <span>
                  {t('AI Beyinler, MCP, Hafıza & Çalışma Modları', 'AI Providers, MCP, Memory & Workspaces')}
                </span>
                <button className="btn btn-secondary btn-sm" onClick={() => { setShowSettings(false); setShowCommandCenter(true); }}>
                  {t('Komuta Merkezi', 'Command Center')}
                </button>
              </div>
            </>
          )}
        </div>
        <div className="group-footnote">
          {t(
            'Küçük HUD modunda PC açıldığında ağır 3D ekran yüklenmez; Alt+Space ile Dynamic Island’ı açıp doğrudan yazabilir, konuşabilir veya ekranı analiz ettirebilirsiniz.',
            'In Mini HUD mode the heavy 3D window stays unloaded on boot; press Alt+Space anytime to expand Dynamic Island for text, voice, or screen vision.'
          )}
        </div>

        <div className="group-label" style={{ marginTop: 16 }}>{t('Ses', 'Voice')}</div>
        <div className="group">
          <div className="group-row">
            <span>{t('Ses motoru', 'Voice engine')}</span>
            <Segmented
              id="engine"
              value={voiceEngine}
              onChange={(v) => setVoiceEngine(v as VoiceEngine)}
              options={[{ value: 'gemini', label: t('Gemini HD', 'Gemini HD') }, { value: 'edge', label: t('Hızlı', 'Fast') }]}
            />
          </div>
          <div className="group-row">
            <span>{t('Ses', 'Voice')}</span>
            <div className="voice-pick">
              <select
                className="select-field"
                value={voiceEngine === 'gemini' ? geminiVoice : edgeVoice}
                onChange={(e) => (voiceEngine === 'gemini' ? setGeminiVoice(e.target.value) : setEdgeVoice(e.target.value))}
              >
                {(voiceEngine === 'gemini' ? GEMINI_VOICES : EDGE_VOICES).map(v => (
                  <option key={v.id} value={v.id}>{language === 'tr-TR' ? v.tr : v.en}</option>
                ))}
              </select>
              <button
                className="icon-btn"
                onClick={() => previewVoice(voiceEngine, voiceEngine === 'gemini' ? geminiVoice : edgeVoice)}
                aria-label={t('Sesi dinle', 'Preview voice')}
                title={t('Sesi dinle', 'Preview voice')}
                disabled={voiceEngine === 'gemini' && !apiKey.trim()}
              >
                <Icon.play size={11} />
              </button>
            </div>
          </div>
          <div className="group-row stack">
            <div className="row-head">
              <span>{t('Ton', 'Pitch')}</span>
              <span className="row-value">{voicePitch.toFixed(2)}</span>
            </div>
            <Slider min={0.5} max={1.5} step={0.05} value={voicePitch} onChange={setVoicePitch} />
          </div>
          <div className="group-row stack">
            <div className="row-head">
              <span>{t('Hız', 'Speed')}</span>
              <span className="row-value">{voiceRate.toFixed(2)}×</span>
            </div>
            <Slider min={0.5} max={1.5} step={0.05} value={voiceRate} onChange={setVoiceRate} />
          </div>
        </div>
        <div className="group-footnote">
          {voiceEngine === 'gemini'
            ? t('Gemini HD stüdyo kalitesinde, en doğal sestir. Kota dolarsa Shaz otomatik olarak hızlı sese geçer.', 'Gemini HD is the most natural, studio-quality voice. If its quota runs out Shaz switches to the fast voice automatically.')
            : t('Hızlı ses, Microsoft nöral sesleriyle anında yanıt verir.', 'The fast voice answers instantly using Microsoft neural voices.')}
        </div>

        <div className="group-label" style={{ marginTop: 16 }}>{t('El İmleci', 'Hand Cursor')}</div>
        <div className="group">
          <div className="group-row stack">
            <div className="row-head">
              <span>{t('İmleç hızı', 'Cursor speed')}</span>
              <span className="row-value">{pointerSpeed.toFixed(1)}×</span>
            </div>
            <Slider min={0.5} max={2.0} step={0.1} value={pointerSpeed} onChange={setPointerSpeed} />
          </div>
          <div className="group-row stack">
            <div className="row-head">
              <span>{t('Takip hassasiyeti', 'Tracking sensitivity')}</span>
              <span className="row-value">{pointerSensitivity.toFixed(1)}×</span>
            </div>
            <Slider min={0.5} max={2.0} step={0.1} value={pointerSensitivity} onChange={setPointerSensitivity} />
          </div>
        </div>
        <div className="group-footnote">
          {t('Hız imlecin ekrandaki hareket mesafesini, hassasiyet ise parmağınıza tepki çabukluğunu ayarlar.', 'Speed controls cursor travel distance; sensitivity adjusts how sharply it reacts to your finger.')}
        </div>

        <div className="sheet-footer">
          <button className="btn btn-secondary btn-lg" onClick={handleCloseSettings}>
            {hasSavedKey ? t('Vazgeç', 'Cancel') : t('Şimdi Değil', 'Not Now')}
          </button>
          <button className="btn btn-primary btn-lg" onClick={handleSaveSettings} disabled={!apiKey.trim()}>
            {hasSavedKey ? t('Kaydet', 'Save') : t('Kaydet ve Başla', 'Save and Start')}
          </button>
        </div>
      </Sheet>
    </div>
    </MotionConfig>
  );
}

/* ==========================================================================
   UI primitives
   ========================================================================== */

const sheetSpring = { type: 'spring', bounce: 0, duration: 0.34 } as const;

/** Lock Screen–style clock shown over the camera in mirror mode. */
function MirrorClock({ tr }: { tr: boolean }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const locale = tr ? 'tr-TR' : 'en-US';
  return (
    <motion.div className="mirror-clock" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
      <span className="mirror-date">{now.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
      <span className="mirror-time">{now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</span>
    </motion.div>
  );
}

/** Elements the air pointer can press */
const HAND_TARGETS = 'button, a[href], [role="button"], [role="tab"], [role="switch"], [role="radio"], [role="menuitem"], input, select, textarea, label, iframe, .np-story, .vp-item';

/** Within this many pixels the pointer snaps onto the nearest control, so small buttons are easy to hit */
const HAND_SNAP_PX = 34;

function targetAtPx(px: number, py: number): HTMLElement | null {
  const el = document.elementFromPoint(px, py) as HTMLElement | null;
  const t = (el?.closest(HAND_TARGETS) as HTMLElement | null) ?? null;
  return t && !(t as HTMLButtonElement).disabled ? t : null;
}

/** The control under the pointer, or the nearest one within the snap radius. */
function handTargetAt(x: number, y: number): HTMLElement | null {
  const px = x * window.innerWidth;
  const py = y * window.innerHeight;
  const direct = targetAtPx(px, py);
  if (direct) return direct;
  let best: HTMLElement | null = null;
  let bestD = Infinity;
  for (const r of [HAND_SNAP_PX / 2, HAND_SNAP_PX]) {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const t = targetAtPx(px + Math.cos(a) * r, py + Math.sin(a) * r);
      if (!t) continue;
      const b = t.getBoundingClientRect();
      const d = Math.hypot(Math.max(b.left - px, 0, px - b.right), Math.max(b.top - py, 0, py - b.bottom));
      if (d < bestD) { bestD = d; best = t; }
    }
    if (best) return best;
  }
  return null;
}

/**
 * Air pointer drawn over the whole window. It highlights what it is over and
 * shows a press ring while the fingers are closed.
 */
function HandCursor({ store, clickFx, osAirMouse }: { store: HandStore; clickFx: { x: number; y: number; n: number } | null; osAirMouse?: boolean }) {
  const hand = useHandState(store);
  const hovered = useRef<HTMLElement | null>(null);
  const [snapTarget, setSnapTarget] = useState<{ cx: number; cy: number } | null>(null);

  // VisionOS-style magnetic hover & subtle center attraction
  useEffect(() => {
    const next = hand.visible && !hand.clutched ? handTargetAt(hand.x, hand.y) : null;
    if (next !== hovered.current) {
      hovered.current?.classList.remove('hand-hover');
      next?.classList.add('hand-hover');
      hovered.current = next;
    }
    if (next && !hand.dragging) {
      const b = next.getBoundingClientRect();
      // Magnetically attract only compact controls (buttons, pills, wheel nodes) — never giant panels
      if (b.width <= 260 && b.height <= 120) {
        setSnapTarget({ cx: b.left + b.width / 2, cy: b.top + b.height / 2 });
        return;
      }
    }
    setSnapTarget(null);
  }, [hand.visible, hand.x, hand.y, hand.clutched, hand.dragging]);
  useEffect(() => () => { hovered.current?.classList.remove('hand-hover'); }, []);

  const rawPx = hand.x * window.innerWidth;
  const rawPy = hand.y * window.innerHeight;
  const drawX = snapTarget ? rawPx + (snapTarget.cx - rawPx) * 0.42 : rawPx;
  const drawY = snapTarget ? rawPy + (snapTarget.cy - rawPy) * 0.42 : rawPy;

  const modeTag = hand.clutched
    ? 'CLUTCH'
    : hand.mode === 'volume'
      ? 'VOL'
      : hand.mode === 'scroll'
        ? 'SCROLL'
        : hand.mode === 'right'
          ? 'R-CLICK'
          : osAirMouse
            ? 'OS'
            : '';

  return (
    <>
      {hand.visible && (
        <span
          className={`hand-cursor ${hand.pressed ? 'pressed' : ''} ${hand.dragging ? 'dragging' : ''} ${hand.clutched ? 'clutched' : ''} ${hand.mode !== 'pointer' ? hand.mode : ''} ${hovered.current ? 'over' : ''}`}
          style={{
            transform: `translate(${drawX}px, ${drawY}px)`,
            ['--pinch' as string]: hand.pinch.toFixed(3),
            ['--peace' as string]: hand.peace.toFixed(3),
          }}
          aria-hidden="true"
        >
          <span className="hand-cursor-ring" />
          <span className="hand-cursor-dot" />
          {modeTag && <span className="hand-cursor-tag">{modeTag}</span>}
        </span>
      )}
      <AnimatePresence>
        {clickFx && (
          <motion.span
            key={clickFx.n}
            className="hand-click-fx"
            style={{ left: clickFx.x * window.innerWidth, top: clickFx.y * window.innerHeight }}
            initial={{ opacity: 0.9, scale: 0.4 }}
            animate={{ opacity: 0, scale: 1.8 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
            aria-hidden="true"
          />
        )}
      </AnimatePresence>
    </>
  );
}

function Sheet({ open, onClose, width = 440, children }: { open: boolean; onClose: () => void; width?: number; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="modal-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          onClick={onClose}
        >
          <motion.div
            className="modal-content"
            role="dialog"
            aria-modal="true"
            style={{ maxWidth: width }}
            initial={{ opacity: 0, scale: 0.95, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 6 }}
            transition={sheetSpring}
            onClick={(e) => e.stopPropagation()}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Segmented({ id, value, options, onChange }: { id: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map(o => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          className={value === o.value ? 'selected' : ''}
          onClick={() => onChange(o.value)}
        >
          {value === o.value && (
            <motion.span layoutId={`seg-${id}`} className="segmented-thumb" transition={{ type: 'spring', bounce: 0, duration: 0.3 }} />
          )}
          {o.label}
        </button>
      ))}
    </div>
  );
}

const isElectronApp = checkElectronApp();

function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: () => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`switch ${checked ? 'on' : ''}`}
      onClick={onChange}
    >
      <span className="switch-thumb" />
    </button>
  );
}

function Slider({ min, max, step, value, onChange }: { min: number; max: number; step: number; value: number; onChange: (v: number) => void }) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <input
      type="range"
      className="slider"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      style={{ '--pct': `${pct}%` } as CSSProperties}
    />
  );
}

function Wave({ level, color }: { level: number; color: string }) {
  const weights = [0.55, 0.85, 1, 0.8, 0.5];
  return (
    <div className="wave" aria-hidden="true">
      {weights.map((w, i) => (
        <span key={i} style={{ height: `${Math.max(3, Math.min(18, 3 + level * 30 * w))}px`, background: color }} />
      ))}
    </div>
  );
}

/* SF Symbols–style line icons */
type IconProps = { size?: number };
const svgProps = (size = 16) => ({
  width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true,
});

const Icon = {
  mic: ({ size }: IconProps) => <svg {...svgProps(size)}><rect x="9" y="2.5" width="6" height="12" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>,
  micOff: ({ size }: IconProps) => <svg {...svgProps(size)}><path d="M15 9.5V5.5a3 3 0 0 0-5.7-1.3M9 9v2.5a3 3 0 0 0 4.9 2.3M18.5 11a6.4 6.4 0 0 1-1 3.4M5.5 11a6.5 6.5 0 0 0 10.4 5.2M12 17.5V21M3 3l18 18" /></svg>,
  waveform: ({ size }: IconProps) => <svg {...svgProps(size)}><path d="M3 11v2M7 8v8M11 4v16M15 7v10M19 10v4" /></svg>,
  bubble: ({ size }: IconProps) => <svg {...svgProps(size)}><path d="M12 4c4.7 0 8.5 3 8.5 6.8s-3.8 6.7-8.5 6.7c-.9 0-1.8-.1-2.6-.3L5 19.5l1-3.4C4.4 14.9 3.5 13 3.5 10.8 3.5 7 7.3 4 12 4z" /></svg>,
  gear: ({ size }: IconProps) => <svg {...svgProps(size)}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>,
  globe: ({ size }: IconProps) => <svg {...svgProps(size)} strokeWidth={2}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></svg>,
  music: ({ size }: IconProps) => <svg {...svgProps(size)} strokeWidth={2}><path d="M9 18V5l11-2v13" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="16" r="2.5" /></svg>,
  code: ({ size }: IconProps) => <svg {...svgProps(size)} strokeWidth={2.2}><path d="M16 18l6-6-6-6M8 6l-6 6 6 6" /></svg>,
  doc: ({ size }: IconProps) => <svg {...svgProps(size)} strokeWidth={2}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></svg>,
  calc: ({ size }: IconProps) => <svg {...svgProps(size)} strokeWidth={2}><rect x="5" y="3" width="14" height="18" rx="2.5" /><path d="M8.5 7.5h7M9 12h.01M12 12h.01M15 12h.01M9 16h.01M12 16h.01M15 16h.01" /></svg>,
  display: ({ size }: IconProps) => <svg {...svgProps(size)}><rect x="2.5" y="4" width="19" height="13" rx="2" /><path d="M8.5 20.5h7M12 17v3.5" /></svg>,
  camera: ({ size }: IconProps) => <svg {...svgProps(size)}><path d="M3.5 8.5a2 2 0 0 1 2-2h2l1.5-2h6l1.5 2h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" /><circle cx="12" cy="13" r="3.5" /></svg>,
  note: ({ size }: IconProps) => <svg {...svgProps(size)}><rect x="4.5" y="3" width="15" height="18" rx="2.5" /><path d="M8.5 8h7M8.5 12h7M8.5 16h4" /></svg>,
  phone: ({ size }: IconProps) => <svg {...svgProps(size)}><rect x="6.5" y="2.5" width="11" height="19" rx="2.5" /><path d="M10.5 18.5h3" /></svg>,
  clock: ({ size }: IconProps) => <svg {...svgProps(size)}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>,
  volLow: ({ size }: IconProps) => <svg {...svgProps(size)}><path d="M4 9.5h3l4.5-4v13l-4.5-4H4z" /><path d="M15 10a3 3 0 0 1 0 4" /></svg>,
  volHigh: ({ size }: IconProps) => <svg {...svgProps(size)}><path d="M3 9.5h3l4.5-4v13l-4.5-4H3z" /><path d="M14 10a3 3 0 0 1 0 4M17 7.5a7 7 0 0 1 0 9" /></svg>,
  playPause: ({ size }: IconProps) => <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 5.6v12.8a.8.8 0 0 0 1.2.7l9.6-6.4a.8.8 0 0 0 0-1.4L3.2 4.9A.8.8 0 0 0 2 5.6z" /><rect x="15" y="5" width="2.6" height="14" rx="1" /><rect x="19.4" y="5" width="2.6" height="14" rx="1" /></svg>,
  forward: ({ size }: IconProps) => <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2.5 6.2v11.6a.8.8 0 0 0 1.2.7l8.3-5.8a.8.8 0 0 0 0-1.4L3.7 5.5a.8.8 0 0 0-1.2.7zM12 6.2v11.6a.8.8 0 0 0 1.2.7l8.3-5.8a.8.8 0 0 0 0-1.4l-8.3-5.8a.8.8 0 0 0-1.2.7z" /></svg>,
  alert: ({ size }: IconProps) => <svg {...svgProps(size)} strokeWidth={2}><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5M12 16.2v.3" /></svg>,
  close: ({ size }: IconProps) => <svg {...svgProps(size)} strokeWidth={2.4}><path d="M6 6l12 12M18 6L6 18" /></svg>,
  chevron: ({ size }: IconProps) => <svg {...svgProps(size)} strokeWidth={2.2}><path d="M9 5l7 7-7 7" /></svg>,
  arrowUp: ({ size }: IconProps) => <svg {...svgProps(size)} strokeWidth={2.4}><path d="M12 19V5M6 11l6-6 6 6" /></svg>,
  arrowUpRight: ({ size }: IconProps) => <svg {...svgProps(size)} strokeWidth={2}><path d="M7 17L17 7M8 7h9v9" /></svg>,
  trash: ({ size }: IconProps) => <svg {...svgProps(size)} strokeWidth={2}><path d="M4 7h16M10 11v6M14 11v6M5.5 7l1 12a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2l1-12M9 7V4.5h6V7" /></svg>,
  sidebar: ({ size }: IconProps) => <svg {...svgProps(size)}><rect x="3" y="4.5" width="18" height="15" rx="3" /><path d="M9.5 4.5v15M5.5 8.5h2M5.5 11.5h2" /></svg>,
  bolt: ({ size }: IconProps) => <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 2 4.8 13.2a.6.6 0 0 0 .5 1H11l-1.2 7.4c-.1.6.6.9 1 .4l8.6-11.2a.6.6 0 0 0-.5-1H13l1.5-7.3c.1-.6-.6-.9-1-.5z" /></svg>,
  check: ({ size }: IconProps) => <svg {...svgProps(size)} strokeWidth={2.4}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>,
  play: ({ size }: IconProps) => <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.6v14.8a1 1 0 0 0 1.5.9l12-7.4a1 1 0 0 0 0-1.8l-12-7.4A1 1 0 0 0 7 4.6z" /></svg>,
  news: ({ size }: IconProps) => <svg {...svgProps(size)}><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h10A1.5 1.5 0 0 1 17 5.5V18a2 2 0 0 0 2 2H6a2 2 0 0 1-2-2z" /><path d="M17 9h2.5A1.5 1.5 0 0 1 21 10.5V18a2 2 0 0 1-2 2M7.5 8h6M7.5 11.5h6M7.5 15h4" /></svg>,
  mirror: ({ size }: IconProps) => <svg {...svgProps(size)}><rect x="3" y="4" width="18" height="16" rx="3.5" /><circle cx="12" cy="10.5" r="2.6" /><path d="M7.5 20a4.8 4.8 0 0 1 9 0" /></svg>,
  hand: ({ size }: IconProps) => <svg {...svgProps(size)}><path d="M8 13V5.8a1.4 1.4 0 0 1 2.8 0V11M10.8 10.5V4.4a1.4 1.4 0 0 1 2.8 0v6.1M13.6 10.5V5.6a1.4 1.4 0 0 1 2.8 0v6.6M16.4 9.2a1.4 1.4 0 0 1 2.8 0V14a7 7 0 0 1-7 7h-.5a6.5 6.5 0 0 1-5.2-2.6l-2.4-3.3a1.45 1.45 0 0 1 2.3-1.75L8 15" /></svg>,
};

/* System Settings–style tool icons: white filled glyph on a colored squircle tile.
   Cut-outs use evenodd so the tile color shows through, like SF Symbols ".fill". */
const glyph = { width: 15, height: 15, viewBox: '0 0 24 24', fill: '#fff', 'aria-hidden': true } as const;
const ToolGlyph = {
  news: () => (
    <svg {...glyph}>
      <path fillRule="evenodd" d="M4.5 3.5h11A2.5 2.5 0 0 1 18 6v12a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 2 18V6a2.5 2.5 0 0 1 2.5-2.5zm2 3.5a.9.9 0 0 0 0 1.8h7a.9.9 0 0 0 0-1.8zm0 3.6a.9.9 0 0 0 0 1.8h7a.9.9 0 0 0 0-1.8zm0 3.6a.9.9 0 0 0 0 1.8h4.5a.9.9 0 0 0 0-1.8z" />
      <path d="M19.5 8.5H20a2 2 0 0 1 2 2v7a3 3 0 0 1-3 3h-.5V8.5z" opacity="0.85" />
    </svg>
  ),
  numbers: () => (
    <svg {...glyph}>
      <path fillRule="evenodd" d="M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm4.8 4.2a.9.9 0 0 0-1.7.4v1.8H6.4a.9.9 0 1 0 0 1.8h1.7v1.6H6.4a.9.9 0 1 0 0 1.8h1.7v1.8a.9.9 0 1 0 1.8 0v-1.8h4.2v1.8a.9.9 0 1 0 1.8 0v-1.8h1.7a.9.9 0 1 0 0-1.8h-1.7v-1.6h1.7a.9.9 0 1 0 0-1.8h-1.7V7.6a.9.9 0 1 0-1.8 0v1.8H9.9V7.6a.9.9 0 0 0-.1-.4zm.1 4v1.6h4.2v-1.6H9.9z" />
    </svg>
  ),
  mirror: () => (
    <svg {...glyph}>
      <path fillRule="evenodd" d="M5 3.5h14A2.5 2.5 0 0 1 21.5 6v12a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 18V6A2.5 2.5 0 0 1 5 3.5zm7 8.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6zm-4.8 5.7h9.6a4.8 4.8 0 0 0-9.6 0z" />
    </svg>
  ),
  hand: () => (
    <svg {...glyph}>
      <path d="M11.2 2.6a1.4 1.4 0 0 1 1.4 1.4v5.8h.8V4.8a1.4 1.4 0 0 1 2.8 0v5.3h.8V6.6a1.4 1.4 0 0 1 2.8 0v7.1a7.2 7.2 0 0 1-7.2 7.2h-.9a6.4 6.4 0 0 1-5.2-2.7l-2.4-3.3a1.4 1.4 0 0 1 2.2-1.7l1.5 1.5V6.2a1.4 1.4 0 0 1 2.8 0v3.6h.6V4a1.4 1.4 0 0 1 1.4-1.4z" />
    </svg>
  ),
  bolt: () => (
    <svg {...glyph}>
      <path d="M13.8 2.3 5.4 12.9a.75.75 0 0 0 .58 1.22h5.05l-1.1 7.04c-.1.62.7.94 1.08.44l8.4-10.6a.75.75 0 0 0-.58-1.22h-5.05l1.1-7.04c.1-.62-.7-.94-1.08-.44z" />
    </svg>
  ),
  display: () => (
    <svg {...glyph}>
      <path fillRule="evenodd" d="M4.2 3.8h15.6A2.2 2.2 0 0 1 22 6v9.2a2.2 2.2 0 0 1-2.2 2.2H4.2A2.2 2.2 0 0 1 2 15.2V6a2.2 2.2 0 0 1 2.2-2.2zm.3 2.2v9h15V6h-15z" />
      <path d="M9 19.6h6a.9.9 0 0 1 0 1.8H9a.9.9 0 0 1 0-1.8z" />
      <circle cx="12" cy="10.5" r="2.2" />
    </svg>
  ),
  camera: () => (
    <svg {...glyph}>
      <path fillRule="evenodd" d="M9.4 4h5.2c.6 0 1.1.3 1.4.8l.9 1.5h2.6A2.5 2.5 0 0 1 22 8.8v8.7a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17.5V8.8a2.5 2.5 0 0 1 2.5-2.5h2.6L8 4.8c.3-.5.8-.8 1.4-.8zM12 16.8a3.8 3.8 0 1 0 0-7.6 3.8 3.8 0 0 0 0 7.6zm0-1.8a2 2 0 1 1 0-4 2 2 0 0 1 0 4z" />
    </svg>
  ),
  note: () => (
    <svg {...glyph}>
      <path fillRule="evenodd" d="M6 2.8h12A2.5 2.5 0 0 1 20.5 5.3v13.4a2.5 2.5 0 0 1-2.5 2.5H6a2.5 2.5 0 0 1-2.5-2.5V5.3A2.5 2.5 0 0 1 6 2.8zm1.6 5.4a.9.9 0 0 0 0 1.8h8.8a.9.9 0 0 0 0-1.8zm0 3.6a.9.9 0 0 0 0 1.8h8.8a.9.9 0 0 0 0-1.8zm0 3.6a.9.9 0 0 0 0 1.8h5.2a.9.9 0 0 0 0-1.8z" />
    </svg>
  ),
  phone: () => (
    <svg {...glyph}>
      <path fillRule="evenodd" d="M8.2 2h7.6A2.2 2.2 0 0 1 18 4.2v15.6a2.2 2.2 0 0 1-2.2 2.2H8.2A2.2 2.2 0 0 1 6 19.8V4.2A2.2 2.2 0 0 1 8.2 2zm2.3 2.1a.6.6 0 0 0 0 1.2h3a.6.6 0 0 0 0-1.2zM12 19.8a1 1 0 1 0 0-2 1 1 0 0 0 0 2z" />
    </svg>
  ),
  gear: () => (
    <svg {...glyph}>
      <path fillRule="evenodd" d="M10.4 2.5h3.2l.45 2.35c.58.2 1.13.5 1.62.88l2.28-.82 1.6 2.77-1.84 1.56c.1.6.1 1.22 0 1.82l1.84 1.56-1.6 2.77-2.28-.82c-.49.38-1.04.68-1.62.88L13.6 21.5h-3.2l-.45-2.35a6.3 6.3 0 0 1-1.62-.88l-2.28.82-1.6-2.77 1.84-1.56a6.4 6.4 0 0 1 0-1.82L4.45 11.4l1.6-2.77 2.28.82c.49-.38 1.04-.68 1.62-.88zm1.6 12.1a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2z" />
    </svg>
  ),
};

/* iOS-style app icons (squircle, full-bleed artwork) */
const AppIcon = {
  chrome: () => (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id="ai-chrome-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffffff" /><stop offset="1" stopColor="#e6e6eb" /></linearGradient>
      </defs>
      <rect width="24" height="24" fill="url(#ai-chrome-bg)" />
      <path d="M12 12L4.2 7.5A9 9 0 0 1 19.8 7.5Z" fill="#ea4335" />
      <path d="M12 12L19.8 7.5A9 9 0 0 1 12 21Z" fill="#fbbc04" />
      <path d="M12 12L12 21A9 9 0 0 1 4.2 7.5Z" fill="#34a853" />
      <circle cx="12" cy="12" r="4.3" fill="#fff" />
      <circle cx="12" cy="12" r="3.4" fill="#4285f4" />
    </svg>
  ),
  spotify: () => (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect width="24" height="24" fill="#0a0a0a" />
      <circle cx="12" cy="12" r="8" fill="#1ed760" />
      <g fill="none" stroke="#0a0a0a" strokeLinecap="round">
        <path d="M7.4 9.7c3-1 6.6-.7 9.3.8" strokeWidth="1.6" />
        <path d="M7.9 12.3c2.5-.7 5.4-.4 7.6.8" strokeWidth="1.35" />
        <path d="M8.4 14.8c2-.5 4.1-.3 5.9.6" strokeWidth="1.15" />
      </g>
    </svg>
  ),
  vscode: () => (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id="ai-code-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#3a3a3e" /><stop offset="1" stopColor="#1c1c1e" /></linearGradient>
        <linearGradient id="ai-code-fg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#3fb6ff" /><stop offset="1" stopColor="#0065a9" /></linearGradient>
      </defs>
      <rect width="24" height="24" fill="url(#ai-code-bg)" />
      <g transform="translate(5 5) scale(0.5833)">
        <path fill="url(#ai-code-fg)" d="M23.15 2.587L18.21.21a1.494 1.494 0 0 0-1.705.29l-9.46 8.63-4.12-3.128a.999.999 0 0 0-1.276.057L.327 7.261A1 1 0 0 0 .326 8.74L3.899 12 .326 15.26a1 1 0 0 0 .001 1.479L1.65 17.94a.999.999 0 0 0 1.276.057l4.12-3.128 9.46 8.63a1.492 1.492 0 0 0 1.704.29l4.942-2.377A1.5 1.5 0 0 0 24 20.06V3.939a1.5 1.5 0 0 0-.85-1.352zm-5.146 14.861L10.826 12l7.178-5.448v10.896z" />
      </g>
    </svg>
  ),
  notes: () => (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id="ai-notes-top" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffe066" /><stop offset="1" stopColor="#ffc700" /></linearGradient>
      </defs>
      <rect width="24" height="24" fill="#fbfbf8" />
      <rect width="24" height="7.2" fill="url(#ai-notes-top)" />
      <path d="M2 7.9h20" stroke="#c9c6bd" strokeWidth="0.5" strokeDasharray="0.6 0.9" />
      <path d="M0 11.6h24M0 15.2h24M0 18.8h24" stroke="#d9d6cf" strokeWidth="0.6" />
    </svg>
  ),
  calculator: () => (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id="ai-calc-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#2c2c2e" /><stop offset="1" stopColor="#0d0d0f" /></linearGradient>
      </defs>
      <rect width="24" height="24" fill="url(#ai-calc-bg)" />
      {[0, 1, 2, 3].map(row => [0, 1, 2, 3].map(col => (
        <circle
          key={`${row}-${col}`}
          cx={5.4 + col * 4.4}
          cy={5.4 + row * 4.4}
          r={1.75}
          fill={col === 3 ? '#ff9f0a' : row === 0 ? '#a5a5aa' : '#4d4d52'}
        />
      )))}
    </svg>
  ),
};

export default App;
