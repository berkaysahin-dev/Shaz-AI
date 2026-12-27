// Multi-Provider Streaming & Tool-Calling AI Router:
// Supports Google Gemini, Anthropic Claude, OpenAI, and Local Ollama (100% offline).
// Normalizes tool schemas & messages cleanly across all providers.

const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
const OPENAI_API = 'https://api.openai.com/v1';
const ANTHROPIC_API = 'https://api.anthropic.com/v1';

const DEFAULT_GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.5-flash-lite'];
const GEMINI_EXCLUDE = /(tts|image|live|native-audio|embedding|computer-use|robotics|learnlm|gemma|aqa|veo|imagen|lyria|thinking-exp|deep-research|customtools)/i;

// Normalize Gemini uppercase schema types (OBJECT/STRING/NUMBER/BOOLEAN/ARRAY) to standard JSON Schema lowercase
function toJsonSchema(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} };
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'type' && typeof v === 'string') {
      out.type = v.toLowerCase();
    } else if (k === 'properties' && v && typeof v === 'object') {
      out.properties = {};
      for (const [pk, pv] of Object.entries(v)) {
        out.properties[pk] = toJsonSchema(pv);
      }
    } else if (k === 'items' && v && typeof v === 'object') {
      out.items = toJsonSchema(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function toGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'OBJECT', properties: {} };
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'type' && typeof v === 'string') {
      out.type = v.toUpperCase();
    } else if (k === 'properties' && v && typeof v === 'object') {
      out.properties = {};
      for (const [pk, pv] of Object.entries(v)) {
        out.properties[pk] = toGeminiSchema(pv);
      }
    } else if (k === 'items' && v && typeof v === 'object') {
      out.items = toGeminiSchema(v);
    } else if (['description', 'enum', 'required'].includes(k)) {
      out[k] = v;
    }
  }
  return out;
}

function isComplexPrompt(text) {
  const s = String(text || '');
  if (s.length > 260) return true;
  return /\b(analiz|mimari|kod yaz|refactor|debug|karşılaştır|planla|strateji|algoritma|architecture|analyze|implement|compare|explain in detail)\b/i.test(s);
}

async function listOllamaModels(baseUrl = 'http://127.0.0.1:11434') {
  const clean = String(baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(`${clean}/api/tags`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { online: false, models: [] };
    const data = await res.json();
    const models = (data.models || []).map((m) => String(m.name)).filter(Boolean);
    return { online: true, models };
  } catch {
    return { online: false, models: [] };
  }
}

function createModelRouter({ getSecrets, getConfig }) {
  let geminiCache = { key: '', names: [], at: 0 };

  async function discoverGemini(apiKey, preferPro = false) {
    const now = Date.now();
    if (geminiCache.key === apiKey && now - geminiCache.at < 30 * 60 * 1000 && geminiCache.names.length) {
      return rankGemini(geminiCache.names, preferPro);
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${GEMINI_API}/models?pageSize=200`, {
        headers: { 'x-goog-api-key': apiKey },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const names = (data.models || [])
          .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
          .map((m) => String(m.name).replace(/^models\//, ''));
        geminiCache = { key: apiKey, names, at: now };
        const ranked = rankGemini(names, preferPro);
        if (ranked.length) return ranked;
      }
    } catch { /* fallback */ }
    return DEFAULT_GEMINI_MODELS;
  }

  function rankGemini(names, preferPro) {
    const usable = names.filter((n) => n.startsWith('gemini') && !GEMINI_EXCLUDE.test(n) && /(flash|pro)/.test(n));
    const score = (n) => {
      const m = n.match(/gemini-(\d+(?:\.\d+)?)/);
      const ver = m ? parseFloat(m[1]) : 0;
      const isPro = /pro/.test(n) && !/flash/.test(n);
      const isLite = /flash-lite/.test(n);
      let s = ver * 100;
      if (preferPro && isPro) s += 80;
      else if (!isPro && !isLite) s += 60;
      else if (isLite) s += 20;
      if (/(preview|exp|\d{2}-\d{2}$)/i.test(n)) s -= 15;
      return s;
    };
    return [...usable].sort((a, b) => score(b) - score(a)).slice(0, 3);
  }

  /* ---------------- Gemini Streaming ---------------- */
  async function callGemini({ apiKey, messages, system, tools, signal, onTextDelta, preferPro }) {
    const models = await discoverGemini(apiKey, preferPro);
    let lastErr = null;

    const geminiTools = tools?.length
      ? [{
          functionDeclarations: tools.map((t) => ({
            name: t.name,
            description: t.description || t.name,
            parameters: toGeminiSchema(t.parameters),
          })),
        }]
      : undefined;

    for (const model of models) {
      if (signal?.aborted) throw new Error('İptal edildi.');
      const thinking = /gemini-3/.test(model)
        ? { thinkingLevel: 'minimal' }
        : /2\.5-flash|flash-latest/.test(model)
          ? { thinkingBudget: 0 }
          : undefined;

      const body = {
        contents: messages,
        generationConfig: {
          maxOutputTokens: 1536,
          temperature: 0.7,
          ...(thinking ? { thinkingConfig: thinking } : {}),
        },
      };
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      if (geminiTools) body.tools = geminiTools;

      try {
        const res = await fetch(`${GEMINI_API}/models/${model}:streamGenerateContent?alt=sse`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify(body),
          signal,
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          const err = new Error(errData?.error?.message || `Gemini HTTP ${res.status}`);
          err.status = res.status;
          if (res.status === 401 || res.status === 403) throw err;
          lastErr = err;
          continue;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let fullText = '';
        const functionCalls = [];

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            try {
              const chunk = JSON.parse(payload);
              const parts = chunk?.candidates?.[0]?.content?.parts || [];
              for (const p of parts) {
                if (p.text && !p.thought) {
                  fullText += p.text;
                  onTextDelta?.(p.text, fullText);
                }
                if (p.functionCall) {
                  functionCalls.push({
                    id: `fc_${Date.now()}_${functionCalls.length}`,
                    name: p.functionCall.name,
                    args: p.functionCall.args || {},
                  });
                }
              }
            } catch { /* partial chunk */ }
          }
        }
        return { text: fullText.trim(), functionCalls, provider: 'gemini', model };
      } catch (e) {
        if (signal?.aborted) throw e;
        if (e.status === 401 || e.status === 403) throw e;
        lastErr = e;
      }
    }
    throw lastErr || new Error('Gemini yanıt vermedi.');
  }

  /* ---------------- OpenAI Streaming ---------------- */
  function geminiMessagesToOpenAI(messages, system) {
    const out = [];
    if (system) out.push({ role: 'system', content: system });
    for (const msg of messages) {
      const parts = msg.parts || [];
      if (msg.role === 'model') {
        const fcs = parts.filter((p) => p.functionCall);
        const txt = parts.filter((p) => p.text).map((p) => p.text).join('\n');
        if (fcs.length) {
          out.push({
            role: 'assistant',
            content: txt || null,
            tool_calls: fcs.map((p, idx) => ({
              id: p.functionCall.id || `call_${idx}`,
              type: 'function',
              function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args || {}) },
            })),
          });
        } else if (txt) {
          out.push({ role: 'assistant', content: txt });
        }
        continue;
      }

      const fnResps = parts.filter((p) => p.functionResponse);
      if (fnResps.length) {
        for (let i = 0; i < fnResps.length; i++) {
          const fr = fnResps[i].functionResponse;
          out.push({
            role: 'tool',
            tool_call_id: fr.id || `call_${i}`,
            content: JSON.stringify(fr.response ?? {}),
          });
        }
        const extraImgs = parts.filter((p) => p.inline_data);
        if (extraImgs.length) {
          out.push({
            role: 'user',
            content: extraImgs.map((img) => ({
              type: 'image_url',
              image_url: { url: `data:${img.inline_data.mime_type};base64,${img.inline_data.data}` },
            })),
          });
        }
        continue;
      }

      const hasImg = parts.some((p) => p.inline_data);
      if (hasImg) {
        out.push({
          role: 'user',
          content: parts.map((p) =>
            p.inline_data
              ? { type: 'image_url', image_url: { url: `data:${p.inline_data.mime_type};base64,${p.inline_data.data}` } }
              : { type: 'text', text: p.text || '' },
          ),
        });
      } else {
        out.push({ role: 'user', content: parts.map((p) => p.text || '').join('\n') });
      }
    }
    return out;
  }

  async function callOpenAI({ apiKey, model, messages, system, tools, signal, onTextDelta }) {
    const oaiMessages = geminiMessagesToOpenAI(messages, system);
    const body = {
      model: model || 'gpt-4o-mini',
      messages: oaiMessages,
      stream: true,
      max_tokens: 1536,
    };
    if (tools?.length) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description || t.name,
          parameters: toJsonSchema(t.parameters),
        },
      }));
    }

    const res = await fetch(`${OPENAI_API}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      const err = new Error(errData?.error?.message || `OpenAI HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let fullText = '';
    const toolAcc = new Map();

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const chunk = JSON.parse(payload);
          const delta = chunk?.choices?.[0]?.delta;
          if (!delta) continue;
          if (delta.content) {
            fullText += delta.content;
            onTextDelta?.(delta.content, fullText);
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const cur = toolAcc.get(idx) || { id: tc.id || `call_${idx}`, name: '', args: '' };
              if (tc.id) cur.id = tc.id;
              if (tc.function?.name) cur.name += tc.function.name;
              if (tc.function?.arguments) cur.args += tc.function.arguments;
              toolAcc.set(idx, cur);
            }
          }
        } catch { /* ignore */ }
      }
    }

    const functionCalls = [];
    for (const tc of toolAcc.values()) {
      let parsedArgs = {};
      try { parsedArgs = JSON.parse(tc.args || '{}'); } catch { /* ignore */ }
      if (tc.name) functionCalls.push({ id: tc.id, name: tc.name, args: parsedArgs });
    }
    return { text: fullText.trim(), functionCalls, provider: 'openai', model: body.model };
  }

  /* ---------------- Anthropic Claude Streaming ---------------- */
  function geminiMessagesToClaude(messages) {
    const out = [];
    for (const msg of messages) {
      const parts = msg.parts || [];
      if (msg.role === 'model') {
        const blocks = [];
        for (const p of parts) {
          if (p.text) blocks.push({ type: 'text', text: p.text });
          if (p.functionCall) {
            blocks.push({
              type: 'tool_use',
              id: p.functionCall.id || `toolu_${blocks.length}`,
              name: p.functionCall.name,
              input: p.functionCall.args || {},
            });
          }
        }
        if (blocks.length) out.push({ role: 'assistant', content: blocks });
        continue;
      }

      const blocks = [];
      for (const p of parts) {
        if (p.functionResponse) {
          blocks.push({
            type: 'tool_result',
            tool_use_id: p.functionResponse.id || 'toolu_0',
            content: JSON.stringify(p.functionResponse.response ?? {}),
          });
        } else if (p.inline_data) {
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: p.inline_data.mime_type, data: p.inline_data.data },
          });
        } else if (p.text) {
          blocks.push({ type: 'text', text: p.text });
        }
      }
      if (blocks.length) out.push({ role: 'user', content: blocks });
    }
    return out;
  }

  async function callClaude({ apiKey, model, messages, system, tools, signal, onTextDelta }) {
    const body = {
      model: model || 'claude-sonnet-4-5',
      max_tokens: 1536,
      stream: true,
      messages: geminiMessagesToClaude(messages),
    };
    if (system) body.system = system;
    if (tools?.length) {
      body.tools = tools.map((t) => ({
        name: t.name,
        description: t.description || t.name,
        input_schema: toJsonSchema(t.parameters),
      }));
    }

    const res = await fetch(`${ANTHROPIC_API}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      const err = new Error(errData?.error?.message || `Claude HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let fullText = '';
    const functionCalls = [];
    let currentTool = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        try {
          const ev = JSON.parse(payload);
          if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
            currentTool = { id: ev.content_block.id, name: ev.content_block.name, json: '' };
          } else if (ev.type === 'content_block_delta') {
            if (ev.delta?.type === 'text_delta' && ev.delta.text) {
              fullText += ev.delta.text;
              onTextDelta?.(ev.delta.text, fullText);
            } else if (ev.delta?.type === 'input_json_delta' && currentTool) {
              currentTool.json += ev.delta.partial_json || '';
            }
          } else if (ev.type === 'content_block_stop' && currentTool) {
            let parsedArgs = {};
            try { parsedArgs = JSON.parse(currentTool.json || '{}'); } catch { /* ignore */ }
            functionCalls.push({ id: currentTool.id, name: currentTool.name, args: parsedArgs });
            currentTool = null;
          }
        } catch { /* ignore */ }
      }
    }
    return { text: fullText.trim(), functionCalls, provider: 'claude', model: body.model };
  }

  /* ---------------- Local Ollama Streaming (Offline) ---------------- */
  async function callOllama({ baseUrl, model, messages, system, tools, signal, onTextDelta }) {
    const cleanUrl = String(baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    let chosenModel = model;
    if (!chosenModel) {
      const scan = await listOllamaModels(cleanUrl);
      if (!scan.online || !scan.models.length) {
        throw new Error('Yerel Ollama çalışmıyor veya yüklü model yok.');
      }
      chosenModel = scan.models[0];
    }

    const ollamaMsgs = [];
    if (system) ollamaMsgs.push({ role: 'system', content: system });
    for (const msg of messages) {
      const parts = msg.parts || [];
      const text = parts.filter((p) => p.text).map((p) => p.text).join('\n');
      const images = parts.filter((p) => p.inline_data).map((p) => p.inline_data.data);
      const fnResp = parts.filter((p) => p.functionResponse);
      if (fnResp.length) {
        for (const p of fnResp) {
          ollamaMsgs.push({ role: 'tool', content: JSON.stringify(p.functionResponse.response ?? {}) });
        }
      } else {
        const role = msg.role === 'model' ? 'assistant' : 'user';
        const entry = { role, content: text || '' };
        if (images.length) entry.images = images;
        ollamaMsgs.push(entry);
      }
    }

    const body = {
      model: chosenModel,
      messages: ollamaMsgs,
      stream: true,
    };
    if (tools?.length) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description || t.name,
          parameters: toJsonSchema(t.parameters),
        },
      }));
    }

    const res = await fetch(`${cleanUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      throw new Error(`Ollama HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let fullText = '';
    const functionCalls = [];

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const chunk = JSON.parse(trimmed);
          const content = chunk?.message?.content;
          if (content) {
            fullText += content;
            onTextDelta?.(content, fullText);
          }
          const tcs = chunk?.message?.tool_calls;
          if (Array.isArray(tcs)) {
            for (const tc of tcs) {
              if (tc.function?.name) {
                functionCalls.push({
                  id: `ollama_${Date.now()}_${functionCalls.length}`,
                  name: tc.function.name,
                  args: tc.function.arguments || {},
                });
              }
            }
          }
        } catch { /* ignore */ }
      }
    }

    return { text: fullText.trim(), functionCalls, provider: 'ollama', model: chosenModel };
  }

  /* ---------------- Unified Smart Router ---------------- */
  async function generate({ providerOverride, promptHint = '', messages, system, tools, signal, onTextDelta }) {
    const cfg = getConfig();
    const secrets = getSecrets();
    const requested = providerOverride || cfg.aiProvider || 'auto';
    const complex = isComplexPrompt(promptHint);

    // Explicit provider selection
    if (requested === 'ollama') {
      return callOllama({ baseUrl: cfg.ollamaUrl, model: cfg.ollamaModel, messages, system, tools, signal, onTextDelta });
    }
    if (requested === 'claude') {
      if (!secrets.anthropicApiKey) throw new Error('Anthropic Claude API anahtarı eksik.');
      return callClaude({ apiKey: secrets.anthropicApiKey, model: cfg.claudeModel, messages, system, tools, signal, onTextDelta });
    }
    if (requested === 'openai') {
      if (!secrets.openaiApiKey) throw new Error('OpenAI API anahtarı eksik.');
      return callOpenAI({ apiKey: secrets.openaiApiKey, model: cfg.openaiModel, messages, system, tools, signal, onTextDelta });
    }
    if (requested === 'gemini') {
      if (!secrets.geminiApiKey) throw new Error('Gemini API anahtarı eksik.');
      return callGemini({ apiKey: secrets.geminiApiKey, messages, system, tools, signal, onTextDelta, preferPro: complex });
    }

    // Smart Auto-Routing:
    // 1. Complex prompt -> prefer Claude/OpenAI if configured, else Gemini Pro/Flash
    // 2. Fast/general -> Gemini Flash -> OpenAI -> Claude -> Offline Ollama fallback!
    const chain = [];
    if (complex && secrets.anthropicApiKey) chain.push('claude');
    if (secrets.geminiApiKey) chain.push('gemini');
    if (secrets.openaiApiKey) chain.push('openai');
    if (!complex && secrets.anthropicApiKey) chain.push('claude');
    chain.push('ollama');

    let lastErr = null;
    for (const p of chain) {
      if (signal?.aborted) throw new Error('İptal edildi.');
      try {
        if (p === 'gemini') return await callGemini({ apiKey: secrets.geminiApiKey, messages, system, tools, signal, onTextDelta, preferPro: complex });
        if (p === 'claude') return await callClaude({ apiKey: secrets.anthropicApiKey, model: cfg.claudeModel, messages, system, tools, signal, onTextDelta });
        if (p === 'openai') return await callOpenAI({ apiKey: secrets.openaiApiKey, model: cfg.openaiModel, messages, system, tools, signal, onTextDelta });
        if (p === 'ollama') return await callOllama({ baseUrl: cfg.ollamaUrl, model: cfg.ollamaModel, messages, system, tools, signal, onTextDelta });
      } catch (e) {
        if (signal?.aborted) throw e;
        lastErr = e;
      }
    }
    throw lastErr || new Error('Aktif bir yapay zeka sağlayıcısı bulunamadı. Ayarlar’dan API anahtarı girin veya Ollama başlatın.');
  }

  return {
    generate,
    listOllamaModels,
  };
}

module.exports = {
  createModelRouter,
  listOllamaModels,
  toJsonSchema,
  toGeminiSchema,
  isComplexPrompt,
};
