const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_INVOKE = new Set([
  'get-app-settings',
  'set-app-settings',
  'get-secret',
  'set-secret',
  'get-secret-status',
  'get-auto-start-status',
  'get-system-stats',
  'get-qr-info',
  'focus-app',
  'pick-file',
  'list-quick-files',
  'open-quick-file',
  'execute-tool',
  'capture-screen',
  'desktop-inspect',
  'desktop-show-numbers',
  'desktop-hide-numbers',
  'desktop-point-to',
  'desktop-click',
  'desktop-confirm',
  'desktop-type',
  'desktop-press',
  'desktop-scroll',
  'synthesize-speech',
  'news-fetch',
  'youtube-search',
  'open-external',
  // Dynamic Island & Headless AI Bridge
  'hud-ask',
  'hud-voice-ask',
  'hud-abort',
  'hud-clear',
  'hud-confirm',
  'hud-get-state',
  'hud-set-expanded',
  'hud-tts',
  // Audio Ducking
  'audio-duck',
  'audio-unduck',
  // Persistent DB, Reminders, Context, Clipboard, Workspaces
  'db-list-memories',
  'db-save-memory',
  'db-delete-memory',
  'db-get-messages',
  'db-append-message',
  'db-clear-messages',
  'db-list-reminders',
  'db-add-reminder',
  'db-delete-reminder',
  'db-list-clipboard',
  'db-clear-clipboard',
  'db-write-clipboard',
  'context-get',
  'workspace-list',
  'workspace-save',
  'workspace-delete',
  'workspace-activate',
  'os-list-windows',
  'os-focus-window',
  'os-tile-windows',
  // Multi-Provider Router & MCP Client
  'ollama-list-models',
  'mcp-list-servers',
  'mcp-get-templates',
  'mcp-upsert-server',
  'mcp-remove-server',
  'mcp-reconnect-server',
  'mcp-list-tools',
  'mcp-call-tool',
  // Update checker
  'check-updates',
  // Air-Mouse & MediaPipe packaged asset bridge
  'read-mediapipe-asset',
  'airmouse-click',
  'airmouse-desktop-switch',
  'airmouse-maximize',
]);

const ALLOWED_SEND = new Set([
  'window-minimize',
  'window-maximize',
  'window-close',
  'show-and-focus-window',
  'shaz-state',
  'shaz-level',
  'mini-action',
  'mini-move-start',
  'mini-move',
  'mini-move-end',
  'mini-resize',
  'airmouse-move',
  'airmouse-drag-state',
  'airmouse-scroll',
  'airmouse-volume',
]);

const ALLOWED_LISTEN = new Set([
  'mobile-command',
  'trigger-voice-listening',
  'reminder-triggered',
  'mini-listen',
  'mini-stop',
  'mini-mute',
  'mini-screen',
  'app-settings-changed',
  'shaz-state',
  'shaz-level',
  // Dynamic Island & v3 Live Events
  'hud-toggle-expand',
  'hud-stream-chunk',
  'hud-stream-end',
  'hud-tool-step',
  'hud-confirm-needed',
  'hud-status',
  'hud-fullscreen-state',
  'hud-error',
  'hud-main-window-state',
  'context-updated',
  'clipboard-updated',
  'airmouse-panic-off',
]);

contextBridge.exposeInMainWorld('shaz', {
  isElectron: true,
  invoke(channel, ...args) {
    if (!ALLOWED_INVOKE.has(channel)) {
      return Promise.reject(new Error(`Blocked IPC invoke channel: ${channel}`));
    }
    return ipcRenderer.invoke(channel, ...args);
  },
  send(channel, ...args) {
    if (!ALLOWED_SEND.has(channel)) {
      console.warn(`[Preload] Blocked IPC send channel: ${channel}`);
      return;
    }
    ipcRenderer.send(channel, ...args);
  },
  on(channel, listener) {
    if (!ALLOWED_LISTEN.has(channel)) {
      console.warn(`[Preload] Blocked IPC listen channel: ${channel}`);
      return () => {};
    }
    const wrapped = (_event, ...args) => listener(...args);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
  openExternal(url) {
    return ipcRenderer.invoke('open-external', url);
  },
});
