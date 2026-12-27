// Upgraded Headless Streaming & Autonomous Agent Bridge (v3.0).
// Powered by Multi-Provider Model Router (Gemini / Claude / OpenAI / Ollama),
// MCP Tools, SQLite Persistent Memory & History, Ambient Context, and OS Controls.

const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';

const BASE_TOOLS = [
  {
    name: 'open_app',
    description: 'Bilgisayarda bir uygulamayı veya klasörü açar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        app: {
          type: 'STRING',
          enum: ['chrome', 'brave', 'edge', 'firefox', 'operagx', 'youtube', 'spotify', 'discord', 'steam', 'whatsapp', 'telegram', 'vscode', 'notepad', 'calculator', 'explorer', 'downloads', 'desktop', 'documents', 'settings', 'task_manager', 'paint', 'terminal', 'camera_app', 'mail', 'calendar', 'word', 'excel', 'powerpoint', 'teams'],
        },
      },
      required: ['app'],
    },
  },
  {
    name: 'web_search',
    description: 'Tarayıcıda Google, YouTube, Haritalar, Vikipedi veya Çeviri araması açar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING' },
        site: { type: 'STRING', enum: ['google', 'youtube', 'maps', 'wikipedia', 'translate'] },
      },
      required: ['query'],
    },
  },
  {
    name: 'control_media',
    description: 'Müzik/medya oynatımını ve sistem sesini kontrol eder.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: { type: 'STRING', enum: ['playpause', 'next', 'previous', 'volume_up', 'volume_down', 'mute'] },
      },
      required: ['action'],
    },
  },
  {
    name: 'set_reminder',
    description: 'Yeniden başlatmalarda kaybolmayan kalıcı hatırlatma ayarlar (tek seferlik, saatlik veya günlük).',
    parameters: {
      type: 'OBJECT',
      properties: {
        message: { type: 'STRING' },
        delay_seconds: { type: 'NUMBER' },
        repeat: { type: 'STRING', enum: ['once', 'hourly', 'daily'] },
      },
      required: ['message', 'delay_seconds'],
    },
  },
  {
    name: 'save_note',
    description: 'Kullanıcının notlarına yeni bir not ekler.',
    parameters: { type: 'OBJECT', properties: { text: { type: 'STRING' } }, required: ['text'] },
  },
  {
    name: 'get_notes',
    description: 'Kayıtlı notları okur.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'search_file',
    description: 'İndirilenler, Masaüstü veya Belgeler klasöründe adıyla dosya bulup açar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        file_name: { type: 'STRING' },
        folder: { type: 'STRING', enum: ['downloads', 'desktop', 'documents', 'any'] },
      },
      required: ['file_name'],
    },
  },
  {
    name: 'remember',
    description: 'Kullanıcı hakkında kalıcı bir bilgiyi SQLite uzun süreli hafızaya kaydeder.',
    parameters: {
      type: 'OBJECT',
      properties: {
        key: { type: 'STRING' },
        value: { type: 'STRING' },
        category: { type: 'STRING', enum: ['general', 'preference', 'project', 'contact'] },
      },
      required: ['key', 'value'],
    },
  },
  {
    name: 'get_system_status',
    description: 'İşlemci, bellek, ağ ve sistem çalışma süresini verir.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'lock_screen',
    description: 'Bilgisayarı kilitler.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'activate_workspace',
    description: 'Önceden tanımlı çalışma modunu başlatır (ör. coding / Kodlama Modu, focus / Odak Modu, meeting / Toplantı Modu, creative).',
    parameters: {
      type: 'OBJECT',
      properties: { workspace: { type: 'STRING', description: 'Workspace id veya adı (coding, focus, meeting, creative vb.)' } },
      required: ['workspace'],
    },
  },
  {
    name: 'list_open_windows',
    description: 'Açık Windows pencerelerini listeler.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'focus_window',
    description: 'Açık bir pencereyi adıyla öne getirir.',
    parameters: { type: 'OBJECT', properties: { query: { type: 'STRING' } }, required: ['query'] },
  },
  {
    name: 'tile_windows',
    description: 'Aktif iki pencereyi ekranda yan yana hizalar.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'get_clipboard',
    description: 'Windows panosundaki güncel metni okur.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'set_clipboard',
    description: 'Verilen metni Windows panosuna kopyalar.',
    parameters: { type: 'OBJECT', properties: { text: { type: 'STRING' } }, required: ['text'] },
  },
  {
    name: 'run_shell_command',
    description: 'Bir PowerShell komutu çalıştırmak için kullanıcıdan onay ister. Asla onaysız çalışmaz.',
    parameters: {
      type: 'OBJECT',
      properties: {
        command: { type: 'STRING', description: 'Çalıştırılacak PowerShell komutu' },
        reason: { type: 'STRING', description: 'Komutun kısa açıklaması' },
      },
      required: ['command'],
    },
  },
  {
    name: 'inspect_screen',
    description: 'Aktif ekranın görüntüsünü ve tıklanabilir UI kontrollerinin (0-1000) koordinatlarını alır.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'desktop_click',
    description: 'Ekranda belirli bir koordinata, kontrol adına veya numaraya tıklar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        x: { type: 'NUMBER' },
        y: { type: 'NUMBER' },
        control_name: { type: 'STRING' },
        number: { type: 'NUMBER' },
        button: { type: 'STRING', enum: ['left', 'right', 'double'] },
      },
    },
  },
  {
    name: 'desktop_type',
    description: 'Odaklanmış aktif pencereye metin yazar.',
    parameters: { type: 'OBJECT', properties: { text: { type: 'STRING' } }, required: ['text'] },
  },
  {
    name: 'desktop_press',
    description: 'Klavye tuşuna veya kısayola basar (ör. enter, ctrl+c, alt+tab).',
    parameters: { type: 'OBJECT', properties: { key: { type: 'STRING' } }, required: ['key'] },
  },
  {
    name: 'desktop_scroll',
    description: 'Aktif pencereyi yukarı veya aşağı kaydırır.',
    parameters: {
      type: 'OBJECT',
      properties: {
        direction: { type: 'STRING', enum: ['up', 'down'] },
        amount: { type: 'NUMBER' },
      },
      required: ['direction'],
    },
  },
  {
    name: 'show_numbers',
    description: 'Aktif penceredeki tıklanabilir kontrollerin yanına numara gösterir veya gizler.',
    parameters: { type: 'OBJECT', properties: { visible: { type: 'BOOLEAN' } }, required: ['visible'] },
  },
  {
    name: 'point_to',
    description: 'Ekrandaki bir kontrolü tıklamadan görsel olarak işaretler.',
    parameters: {
      type: 'OBJECT',
      properties: { control_name: { type: 'STRING' }, x: { type: 'NUMBER' }, y: { type: 'NUMBER' }, label: { type: 'STRING' } },
    },
  },
];

const INFO_TOOLS = new Set([
  'get_notes', 'get_system_status', 'list_open_windows', 'get_clipboard',
]);
const AGENT_TOOLS = new Set([
  'inspect_screen', 'desktop_click', 'desktop_type', 'desktop_press', 'desktop_scroll', 'show_numbers', 'point_to',
]);

function createAiBridge({
  modelRouter,
  mcpManager,
  db,
  contextEngine,
  osControls,
  getSecrets,
  getSettings,
  runSystemTool,
  captureScreen,
  inspectDesktop,
  desktopOps,
  emit,
}) {
  let history = [];
  let activeAbort = null;
  let activeRunId = 0;
  let pendingShellCommand = null;

  async function buildSystemPrompt() {
    const settings = getSettings();
    const lang = settings.language || 'tr-TR';
    const when = new Date().toLocaleString(lang, { dateStyle: 'full', timeStyle: 'short' });
    const memory = db?.getMemorySummary?.() || '';
    const ctx = settings.contextAwareness ? contextEngine?.getCurrentContext?.() : null;
    const mcpCount = mcpManager?.getAggregatedTools?.().length || 0;

    const contextLines = [];
    if (ctx?.activeApp && ctx.activeApp !== 'Desktop') {
      contextLines.push(
        lang === 'en-US'
          ? `Active window: ${ctx.activeApp} — "${ctx.activeTitle}"`
          : `Aktif pencere: ${ctx.activeApp} — "${ctx.activeTitle}"`,
      );
    }
    if (ctx?.clipboardPreview) {
      contextLines.push(
        lang === 'en-US'
          ? `Clipboard (${ctx.clipboardKind}): "${ctx.clipboardPreview}"`
          : `Pano içeriği (${ctx.clipboardKind}): "${ctx.clipboardPreview}"`,
      );
    }

    if (lang === 'en-US') {
      return [
        'You are Shaz v3.0: an OS-level autonomous personal AI running in the Windows Dynamic Island HUD.',
        'Be sharp, helpful, and concise (1-3 crisp sentences unless detail or code is asked).',
        'Use tools proactively for apps, workspaces, windows, clipboard, reminders, memory, screen vision, desktop UI automation, and connected MCP servers.',
        `Now: ${when}.`,
        mcpCount ? `Connected MCP external tools available: ${mcpCount}.` : '',
        ...contextLines,
        memory ? `Long-term user memory: ${memory}.` : '',
      ].filter(Boolean).join('\n');
    }

    return [
      'Sen Shaz v3.0’sın: Windows masaüstünde Dynamic Island içinde çalışan üst düzey, hızlı, zeki ve otonom kişisel yapay zeka asistanı.',
      'Yanıtların net, doğal ve öz olsun (ayrıntı veya kod istenmedikçe 1-3 cümle).',
      'Uygulama açma, çalışma modu (workspace), pencere hizalama, pano okuma/yazma, kalıcı hatırlatma, hafıza, ekran analizi, masaüstü kontrolü ve bağlı MCP araçlarını gerektiğinde hemen çağır.',
      `Şu an: ${when}.`,
      mcpCount ? `Bağlı dış MCP araç sayısı: ${mcpCount}.` : '',
      ...contextLines,
      memory ? `Kullanıcı hakkında uzun süreli hafıza: ${memory}.` : '',
    ].filter(Boolean).join('\n');
  }

  async function executeToolCall(name, args = {}) {
    // External MCP tool
    if (name.startsWith('mcp__') && mcpManager) {
      const text = await mcpManager.callPrefixedTool(name, args);
      return { text, isInfo: true };
    }

    if (name === 'inspect_screen') {
      const res = await inspectDesktop();
      const img = typeof res?.image === 'string' ? res.image.split(',')[1] : undefined;
      const hintText = res?.hints
        ? `Aktif penceredeki ${res.controlCount} kontrol (0-1000):\n${res.hints}`
        : 'Aktif pencerede UI kontrolü bulunamadı; ekran görüntüsüne göre değerlendirebilirsin.';
      return { text: hintText, imageBase64: img };
    }
    if (name === 'desktop_click') {
      const btn = args.button === 'double' ? 'left' : (args.button || 'left');
      const count = args.button === 'double' ? 2 : 1;
      const res = await desktopOps.click({ x: args.x, y: args.y, controlName: args.control_name, number: args.number, button: btn, count });
      if (res?.needsConfirm) return { text: res.description, needsConfirm: true, confirmType: 'desktop' };
      return { text: res?.message || 'Tıklandı.' };
    }
    if (name === 'desktop_type') return { text: (await desktopOps.type({ text: args.text }))?.message || 'Yazıldı.' };
    if (name === 'desktop_press') return { text: (await desktopOps.press({ key: args.key }))?.message || 'Tuşa basıldı.' };
    if (name === 'desktop_scroll') return { text: (await desktopOps.scroll({ direction: args.direction || 'down', amount: args.amount || 4 }))?.message || 'Kaydırıldı.' };
    if (name === 'show_numbers') return { text: (await desktopOps.showNumbers(args.visible !== false))?.message || 'Tamam.' };
    if (name === 'point_to') return { text: (await desktopOps.pointTo({ controlName: args.control_name, x: args.x, y: args.y, label: args.label }))?.message || 'İşaretlendi.' };

    // New v3 OS & Context Tools
    if (name === 'activate_workspace') {
      const list = db?.listWorkspaces?.() || [];
      const q = String(args.workspace || '').toLowerCase();
      const ws = list.find((w) => w.id.toLowerCase() === q || w.name.toLowerCase().includes(q));
      if (!ws) return { text: `"${args.workspace}" adlı çalışma modu bulunamadı.` };
      const res = await osControls.activateWorkspace(ws, runSystemTool);
      return { text: res.message };
    }
    if (name === 'list_open_windows') {
      const wins = await osControls.listOpenWindows();
      return { text: wins.length ? wins.map((w) => `${w.app}: ${w.title}`).join('\n') : 'Açık pencere bulunamadı.', isInfo: true };
    }
    if (name === 'focus_window') {
      const res = await osControls.focusWindowByQuery(args.query);
      return { text: res.message };
    }
    if (name === 'tile_windows') {
      const res = await osControls.tileTopTwoWindows();
      return { text: res.message };
    }
    if (name === 'get_clipboard') {
      const txt = osControls.readClipboardText();
      return { text: txt ? txt.slice(0, 3000) : 'Pano şu an boş.', isInfo: true };
    }
    if (name === 'set_clipboard') {
      const ok = osControls.writeClipboardText(args.text);
      return { text: ok ? 'Metin panoya kopyalandı.' : 'Panoya yazılamadı.' };
    }
    if (name === 'run_shell_command') {
      const cmd = String(args.command || '').trim();
      if (!cmd) return { text: 'Komut boş.' };
      pendingShellCommand = { command: cmd, reason: String(args.reason || '') };
      return {
        text: `PowerShell komutu çalıştırmak için onay gerekiyor:\n${cmd}`,
        needsConfirm: true,
        confirmType: 'shell',
      };
    }

    const map = {
      open_app: ['open_app', { appName: args.app }],
      web_search: ['web_search', { query: args.query, site: args.site || 'google' }],
      control_media: ['control_media', { action: args.action }],
      set_reminder: ['set_reminder', { title: args.message, delaySeconds: Math.max(1, Math.round(args.delay_seconds || 60)), repeat: args.repeat || 'once' }],
      save_note: ['save_note', { text: args.text }],
      get_notes: ['get_notes', {}],
      search_file: ['search_file', { fileName: args.file_name, targetFolder: args.folder || '' }],
      remember: ['save_memory', { key: args.key, value: args.value, category: args.category || 'general' }],
      get_system_status: ['get_system_status', {}],
      lock_screen: ['lock_screen', {}],
    };
    const mapped = map[name];
    if (!mapped) return { text: `Desteklenmeyen araç: ${name}` };
    const result = await runSystemTool(mapped[0], mapped[1]);
    return { text: String(result || 'Tamamlandı.') };
  }

  async function confirmPending({ allow }) {
    if (pendingShellCommand) {
      const cmd = pendingShellCommand;
      pendingShellCommand = null;
      if (!allow) return { ok: false, message: 'Komut iptal edildi.' };
      const res = await osControls.runApprovedShellCommand(cmd.command);
      return { ok: res.ok, message: res.output };
    }
    return desktopOps.confirm({ allow });
  }

  async function transcribeAudio(wavBase64, signal) {
    const apiKey = String(getSecrets().geminiApiKey || '').trim();
    if (!apiKey) throw new Error('Ses çözümleme için Gemini API anahtarı gerekli.');
    const body = {
      systemInstruction: {
        parts: [{ text: 'You are a speech-to-text engine. Transcribe the audio accurately in the spoken language (Turkish or English). Spell the assistant name as "Shaz". Output only the transcript text.' }],
      },
      contents: [{
        role: 'user',
        parts: [
          { text: 'Transcribe this audio.' },
          { inline_data: { mime_type: 'audio/wav', data: wavBase64 } },
        ],
      }],
      generationConfig: { temperature: 0, maxOutputTokens: 300 },
    };
    const res = await fetch(`${GEMINI_API}/models/gemini-2.5-flash:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData?.error?.message || `STT HTTP ${res.status}`);
    }
    const data = await res.json();
    return (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
  }

  function abort() {
    activeRunId += 1;
    if (activeAbort) {
      try { activeAbort.abort(); } catch { /* ignore */ }
      activeAbort = null;
    }
    emit('hud-status', { status: 'idle' });
  }

  function clearHistory() {
    history = [];
  }

  async function ask({ text, includeScreen = false, providerOverride = '' }) {
    const settings = getSettings();
    const tr = (settings.language || 'tr-TR') === 'tr-TR';

    abort();
    const runId = activeRunId;
    const controller = new AbortController();
    activeAbort = controller;

    emit('hud-status', { status: 'processing', prompt: text });

    try {
      const cleanPrompt = String(text || '').trim();
      const userParts = [{ text: cleanPrompt }];
      if (includeScreen) {
        emit('hud-tool-step', { runId, tool: 'capture_screen', state: 'running', label: tr ? 'Ekran yakalanıyor…' : 'Capturing screen…' });
        const dataUrl = await captureScreen();
        if (dataUrl) {
          userParts.push({ inline_data: { mime_type: 'image/jpeg', data: dataUrl.split(',')[1] } });
          emit('hud-tool-step', { runId, tool: 'capture_screen', state: 'done', label: tr ? 'Ekran eklendi' : 'Screen attached' });
        }
      }

      const system = await buildSystemPrompt();
      const allTools = [...BASE_TOOLS, ...(mcpManager?.getAggregatedTools?.() || [])];
      let loopContents = [...history, { role: 'user', parts: userParts }];
      let finalText = '';
      let usedProvider = '';
      let usedModel = '';

      for (let step = 0; step < 10; step++) {
        if (runId !== activeRunId) return { ok: false, aborted: true };

        let streamedInStep = false;
        const result = await modelRouter.generate({
          providerOverride: providerOverride || undefined,
          promptHint: cleanPrompt,
          messages: loopContents,
          system,
          tools: allTools,
          signal: controller.signal,
          onTextDelta: (delta, acc) => {
            if (runId !== activeRunId) return;
            streamedInStep = true;
            emit('hud-stream-chunk', { runId, delta, fullText: acc });
          },
        });

        if (runId !== activeRunId) return { ok: false, aborted: true };
        usedProvider = result.provider || usedProvider;
        usedModel = result.model || usedModel;
        finalText = result.text || finalText;

        if (!result.functionCalls?.length) break;

        const outputs = [];
        for (const call of result.functionCalls) {
          emit('hud-tool-step', { runId, tool: call.name, state: 'running', label: call.name.replace(/^mcp__/, 'MCP: ') });
          const out = await executeToolCall(call.name, call.args);
          outputs.push({ id: call.id, name: call.name, result: out.text, imageBase64: out.imageBase64, needsConfirm: out.needsConfirm, isInfo: out.isInfo });
          emit('hud-tool-step', { runId, tool: call.name, state: out.needsConfirm ? 'confirm' : 'done', label: out.text.slice(0, 90) });
        }

        const confirmItem = outputs.find((o) => o.needsConfirm);
        if (confirmItem) {
          finalText = confirmItem.result;
          emit('hud-confirm-needed', { runId, description: confirmItem.result });
          break;
        }

        const needsFollowUp =
          outputs.some((o) => o.isInfo || INFO_TOOLS.has(o.name) || AGENT_TOOLS.has(o.name)) ||
          (!result.text && outputs.every((o) => !o.result));

        if (!needsFollowUp) {
          if (!finalText) {
            finalText = outputs.map((o) => o.result).filter(Boolean).join(' ');
            if (!streamedInStep && finalText) {
              emit('hud-stream-chunk', { runId, delta: finalText, fullText: finalText });
            }
          }
          break;
        }

        const responseParts = outputs.map((o) => ({
          functionResponse: { id: o.id, name: o.name, response: { result: o.result } },
        }));
        for (const o of outputs) {
          if (o.imageBase64) {
            responseParts.push({ inline_data: { mime_type: 'image/jpeg', data: o.imageBase64 } });
          }
        }
        loopContents = [
          ...loopContents,
          { role: 'model', parts: result.functionCalls.map((fc) => ({ functionCall: fc })) },
          { role: 'user', parts: responseParts },
        ];
      }

      if (!finalText) finalText = tr ? 'İşlem tamamlandı.' : 'Done.';

      history = [
        ...history,
        { role: 'user', parts: [{ text: cleanPrompt }] },
        { role: 'model', parts: [{ text: finalText }] },
      ].slice(-18);

      // Persist turn to SQLite so Shaz remembers across reboots
      db?.appendMessage({ sessionId: 'hud', source: 'hud', role: 'user', content: cleanPrompt });
      db?.appendMessage({ sessionId: 'hud', source: 'hud', role: 'model', content: finalText });

      emit('hud-stream-end', { runId, text: finalText, provider: usedProvider, model: usedModel });
      emit('hud-status', { status: 'idle', text: finalText });
      return { ok: true, text: finalText, provider: usedProvider, model: usedModel };
    } catch (e) {
      if (runId !== activeRunId || controller.signal.aborted) return { ok: false, aborted: true };
      const msg = e?.message || (tr ? 'Bir hata oluştu.' : 'Something went wrong.');
      emit('hud-error', { message: msg, kind: e?.status === 401 || e?.status === 403 ? 'auth' : 'server' });
      emit('hud-status', { status: 'error', text: msg });
      return { ok: false, error: msg };
    } finally {
      if (activeAbort === controller) activeAbort = null;
    }
  }

  async function voiceAsk({ wavBase64, includeScreen = false, providerOverride = '' }) {
    const tr = (getSettings().language || 'tr-TR') === 'tr-TR';
    abort();
    const runId = activeRunId;
    const controller = new AbortController();
    activeAbort = controller;
    emit('hud-status', { status: 'processing', text: tr ? 'Ses çözümleniyor…' : 'Transcribing…' });

    try {
      const transcript = await transcribeAudio(wavBase64, controller.signal);
      if (runId !== activeRunId) return { ok: false, aborted: true };
      if (!transcript) {
        emit('hud-status', { status: 'idle', text: tr ? 'Ses algılanmadı' : 'No speech detected' });
        return { ok: false, empty: true };
      }
      const res = await ask({ text: transcript, includeScreen, providerOverride });
      return { ...res, transcript };
    } catch (e) {
      if (runId !== activeRunId || controller.signal.aborted) return { ok: false, aborted: true };
      const msg = e?.message || (tr ? 'Ses çözümlenemedi.' : 'Could not transcribe audio.');
      emit('hud-error', { message: msg, kind: 'server' });
      emit('hud-status', { status: 'error', text: msg });
      return { ok: false, error: msg };
    }
  }

  return {
    ask,
    voiceAsk,
    abort,
    clearHistory,
    confirmPending,
  };
}

module.exports = {
  createAiBridge,
};
