const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const DEFAULT_SETTINGS = {
  openAtLogin: true,
  startupMode: 'mini', // 'mini' | 'tray' | 'full'
  miniBar: true,
  hideOnFullscreen: true,
  unloadMainOnClose: false,
  edgeSnap: true,
  hudVoiceReply: true,
  audioDucking: true,
  liveVoice: true,
  contextAwareness: true,
  wakePhrase: 'Wake Up Shaz',
  aiProvider: 'auto', // 'auto' | 'gemini' | 'claude' | 'openai' | 'ollama'
  claudeModel: 'claude-sonnet-4-5',
  openaiModel: 'gpt-4o-mini',
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaModel: '',
  language: 'tr-TR',
  hideNoticeShown: false,
  miniPos: null,
};

let cachedSettings = { ...DEFAULT_SETTINGS };
let settingsLoaded = false;

function settingsPath() {
  return path.join(app.getPath('userData'), 'shaz_settings.json');
}

function secretsPath() {
  return path.join(app.getPath('userData'), 'shaz_secrets.json');
}

function ensureUserDataDir() {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
  } catch { /* ignore */ }
}

function loadSettings() {
  try {
    const raw = fs.readFileSync(settingsPath(), 'utf-8');
    const parsed = JSON.parse(raw);
    cachedSettings = { ...DEFAULT_SETTINGS, ...parsed };
    if (!['mini', 'tray', 'full'].includes(cachedSettings.startupMode)) cachedSettings.startupMode = 'mini';
    if (!['auto', 'gemini', 'claude', 'openai', 'ollama'].includes(cachedSettings.aiProvider)) cachedSettings.aiProvider = 'auto';
  } catch {
    cachedSettings = { ...DEFAULT_SETTINGS };
  }
  settingsLoaded = true;
  return { ...cachedSettings };
}

function getSettings() {
  if (!settingsLoaded) loadSettings();
  return { ...cachedSettings };
}

function saveSettings() {
  ensureUserDataDir();
  try {
    fs.writeFileSync(settingsPath(), JSON.stringify(cachedSettings, null, 2), 'utf-8');
  } catch (e) {
    console.warn('[Settings] save failed:', e.message);
  }
}

function patchSettings(patch) {
  if (!settingsLoaded) loadSettings();
  if (patch && typeof patch === 'object') {
    const bools = [
      'openAtLogin', 'miniBar', 'hideOnFullscreen', 'unloadMainOnClose',
      'edgeSnap', 'hudVoiceReply', 'audioDucking', 'liveVoice',
      'contextAwareness', 'hideNoticeShown',
    ];
    for (const k of bools) {
      if (typeof patch[k] === 'boolean') cachedSettings[k] = patch[k];
    }
    if (['mini', 'tray', 'full'].includes(patch.startupMode)) cachedSettings.startupMode = patch.startupMode;
    if (['auto', 'gemini', 'claude', 'openai', 'ollama'].includes(patch.aiProvider)) cachedSettings.aiProvider = patch.aiProvider;
    if (patch.language === 'tr-TR' || patch.language === 'en-US') cachedSettings.language = patch.language;
    if (typeof patch.claudeModel === 'string' && patch.claudeModel.trim()) cachedSettings.claudeModel = patch.claudeModel.trim().slice(0, 80);
    if (typeof patch.openaiModel === 'string' && patch.openaiModel.trim()) cachedSettings.openaiModel = patch.openaiModel.trim().slice(0, 80);
    if (typeof patch.ollamaUrl === 'string' && patch.ollamaUrl.trim()) cachedSettings.ollamaUrl = patch.ollamaUrl.trim().slice(0, 160);
    if (typeof patch.ollamaModel === 'string') cachedSettings.ollamaModel = patch.ollamaModel.trim().slice(0, 80);
    if (typeof patch.wakePhrase === 'string') cachedSettings.wakePhrase = patch.wakePhrase.trim().slice(0, 60) || 'Wake Up Shaz';
    if (patch.miniPos === null) {
      cachedSettings.miniPos = null;
    } else if (patch.miniPos && Number.isFinite(patch.miniPos.cx) && Number.isFinite(patch.miniPos.y)) {
      cachedSettings.miniPos = { cx: Math.round(patch.miniPos.cx), y: Math.round(patch.miniPos.y) };
    }
  }
  saveSettings();
  return { ...cachedSettings };
}

/* --------------------------------------------------------------------------
   Encrypted Secrets Store (Windows DPAPI via Electron safeStorage)
   -------------------------------------------------------------------------- */
const ALLOWED_SECRETS = new Set(['geminiApiKey', 'openaiApiKey', 'anthropicApiKey']);

function readSecretsMap() {
  try {
    const raw = fs.readFileSync(secretsPath(), 'utf-8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeSecretsMap(map) {
  ensureUserDataDir();
  try {
    fs.writeFileSync(secretsPath(), JSON.stringify(map, null, 2), 'utf-8');
  } catch (e) {
    console.warn('[Secrets] save failed:', e.message);
  }
}

function isEncryptionAvailable() {
  try {
    return typeof safeStorage?.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function setSecret(key, value) {
  if (!ALLOWED_SECRETS.has(key)) throw new Error(`Unknown secret key: ${key}`);
  const map = readSecretsMap();
  const clean = String(value || '').trim();
  if (!clean) {
    delete map[key];
    writeSecretsMap(map);
    return { ok: true, encrypted: isEncryptionAvailable(), hasValue: false };
  }
  if (isEncryptionAvailable()) {
    const enc = safeStorage.encryptString(clean).toString('base64');
    map[key] = { enc: true, data: enc };
  } else {
    map[key] = { enc: false, data: Buffer.from(clean, 'utf-8').toString('base64') };
  }
  writeSecretsMap(map);
  return { ok: true, encrypted: isEncryptionAvailable(), hasValue: true };
}

function getSecret(key) {
  if (!ALLOWED_SECRETS.has(key)) return '';
  const map = readSecretsMap();
  const entry = map[key];
  if (!entry || typeof entry.data !== 'string') return '';
  try {
    const buf = Buffer.from(entry.data, 'base64');
    if (entry.enc) {
      if (!isEncryptionAvailable()) return '';
      return safeStorage.decryptString(buf);
    }
    return buf.toString('utf-8');
  } catch (e) {
    console.warn(`[Secrets] decrypt failed for ${key}:`, e.message);
    return '';
  }
}

function hasSecret(key) {
  return !!getSecret(key);
}

function getAllSecrets() {
  return {
    geminiApiKey: getSecret('geminiApiKey'),
    openaiApiKey: getSecret('openaiApiKey'),
    anthropicApiKey: getSecret('anthropicApiKey'),
  };
}

function getSecretStatus() {
  return {
    encrypted: isEncryptionAvailable(),
    geminiApiKey: hasSecret('geminiApiKey'),
    openaiApiKey: hasSecret('openaiApiKey'),
    anthropicApiKey: hasSecret('anthropicApiKey'),
  };
}

module.exports = {
  DEFAULT_SETTINGS,
  loadSettings,
  getSettings,
  saveSettings,
  patchSettings,
  setSecret,
  getSecret,
  hasSecret,
  getAllSecrets,
  getSecretStatus,
  isEncryptionAvailable,
};
