import { useEffect, useState } from 'react';
import { invokeShaz, openExternalUrl } from '../lib/ipc';
import './commandCenter.css';

interface Props {
  open: boolean;
  onClose: () => void;
  language: string;
  appSettings: any;
  onUpdateSettings: (patch: any) => void;
  onAskShaz: (text: string) => void;
}

type Tab = 'memory' | 'workspaces' | 'models' | 'mcp';

export function CommandCenterModal({ open, onClose, language, appSettings, onUpdateSettings, onAskShaz }: Props) {
  const tr = language === 'tr-TR';
  const t = (a: string, b: string) => (tr ? a : b);

  const [tab, setTab] = useState<Tab>('memory');

  // Memory / History / Reminders / Clipboard
  const [memories, setMemories] = useState<any[]>([]);
  const [messages, setMessages] = useState<any[]>([]);
  const [reminders, setReminders] = useState<any[]>([]);
  const [clipHistory, setClipHistory] = useState<any[]>([]);
  const [memSearch, setMemSearch] = useState('');
  const [newMemKey, setNewMemKey] = useState('');
  const [newMemVal, setNewMemVal] = useState('');
  const [newRemTitle, setNewRemTitle] = useState('');
  const [newRemMins, setNewRemMins] = useState('15');
  const [newRemRepeat, setNewRemRepeat] = useState<'once' | 'hourly' | 'daily'>('once');

  // Workspaces
  const [workspaces, setWorkspaces] = useState<any[]>([]);
  const [wsName, setWsName] = useState('');
  const [wsApps, setWsApps] = useState('vscode, chrome');
  const [wsUrls, setWsUrls] = useState('');
  const [wsTile, setWsTile] = useState(true);
  const [wsMsg, setWsMsg] = useState('');

  // Models & Providers
  const [openaiKey, setOpenaiKey] = useState('');
  const [anthropicKey, setAnthropicKey] = useState('');
  const [ollamaUrl, setOllamaUrl] = useState(appSettings?.ollamaUrl || 'http://127.0.0.1:11434');
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [ollamaOnline, setOllamaOnline] = useState<boolean | null>(null);
  const [providerMsg, setProviderMsg] = useState('');
  const [updateInfo, setUpdateInfo] = useState<any>(null);

  // MCP
  const [mcpServers, setMcpServers] = useState<any[]>([]);
  const [mcpTemplates, setMcpTemplates] = useState<any[]>([]);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [customMcpName, setCustomMcpName] = useState('');
  const [customMcpTransport, setCustomMcpTransport] = useState<'stdio' | 'http'>('stdio');
  const [customMcpCmd, setCustomMcpCmd] = useState('npx');
  const [customMcpArgs, setCustomMcpArgs] = useState('');
  const [customMcpUrl, setCustomMcpUrl] = useState('');

  const loadAll = async () => {
    const [mems, msgs, rems, clips, wss, srvs, tpls, oai, ant] = await Promise.all([
      invokeShaz<any[]>('db-list-memories', memSearch).catch(() => []),
      invokeShaz<any[]>('db-get-messages', { limit: 35 }).catch(() => []),
      invokeShaz<any[]>('db-list-reminders', {}).catch(() => []),
      invokeShaz<any[]>('db-list-clipboard', 15).catch(() => []),
      invokeShaz<any[]>('workspace-list').catch(() => []),
      invokeShaz<any[]>('mcp-list-servers').catch(() => []),
      invokeShaz<any[]>('mcp-get-templates').catch(() => []),
      invokeShaz<string>('get-secret', 'openaiApiKey').catch(() => ''),
      invokeShaz<string>('get-secret', 'anthropicApiKey').catch(() => ''),
    ]);
    if (Array.isArray(mems)) setMemories(mems);
    if (Array.isArray(msgs)) setMessages(msgs);
    if (Array.isArray(rems)) setReminders(rems);
    if (Array.isArray(clips)) setClipHistory(clips);
    if (Array.isArray(wss)) setWorkspaces(wss);
    if (Array.isArray(srvs)) setMcpServers(srvs);
    if (Array.isArray(tpls)) setMcpTemplates(tpls);
    if (typeof oai === 'string') setOpenaiKey(oai);
    if (typeof ant === 'string') setAnthropicKey(ant);
  };

  useEffect(() => {
    if (!open) return;
    setOllamaUrl(appSettings?.ollamaUrl || 'http://127.0.0.1:11434');
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const handleAddMemory = async () => {
    if (!newMemKey.trim() || !newMemVal.trim()) return;
    await invokeShaz('db-save-memory', { key: newMemKey.trim(), value: newMemVal.trim(), category: 'general' });
    setNewMemKey('');
    setNewMemVal('');
    const list = await invokeShaz<any[]>('db-list-memories', memSearch);
    if (Array.isArray(list)) setMemories(list);
  };

  const handleAddReminder = async () => {
    if (!newRemTitle.trim()) return;
    const mins = Math.max(1, parseInt(newRemMins, 10) || 10);
    await invokeShaz('db-add-reminder', {
      title: newRemTitle.trim(),
      triggerAt: Date.now() + mins * 60 * 1000,
      repeatRule: newRemRepeat,
    });
    setNewRemTitle('');
    const list = await invokeShaz<any[]>('db-list-reminders', {});
    if (Array.isArray(list)) setReminders(list);
  };

  const handleSaveWorkspace = async () => {
    if (!wsName.trim()) return;
    await invokeShaz('workspace-save', {
      name: wsName.trim(),
      apps: wsApps.split(',').map((s) => s.trim()).filter(Boolean),
      urls: wsUrls.split(',').map((s) => s.trim()).filter(Boolean),
      tile: wsTile,
      description: t('Özel çalışma modu', 'Custom workspace preset'),
    });
    setWsName('');
    const list = await invokeShaz<any[]>('workspace-list');
    if (Array.isArray(list)) setWorkspaces(list);
  };

  const handleScanOllama = async () => {
    setOllamaOnline(null);
    const res = await invokeShaz<{ online: boolean; models: string[] }>('ollama-list-models', ollamaUrl);
    setOllamaOnline(!!res?.online);
    setOllamaModels(res?.models || []);
  };

  const handleSaveProviders = async () => {
    await invokeShaz('set-secret', { key: 'openaiApiKey', value: openaiKey.trim() });
    await invokeShaz('set-secret', { key: 'anthropicApiKey', value: anthropicKey.trim() });
    onUpdateSettings({ ollamaUrl });
    setProviderMsg(t('Sağlayıcı anahtarları DPAPI ile şifrelenerek kaydedildi.', 'Provider keys encrypted and saved via DPAPI.'));
    setTimeout(() => setProviderMsg(''), 3000);
  };

  const handleAddMcpTemplate = async (tpl: any) => {
    setMcpBusy(true);
    try {
      const list = await invokeShaz<any[]>('mcp-upsert-server', { ...tpl, enabled: true });
      if (Array.isArray(list)) setMcpServers(list);
    } finally {
      setMcpBusy(false);
    }
  };

  const handleAddCustomMcp = async () => {
    if (!customMcpName.trim()) return;
    setMcpBusy(true);
    try {
      const list = await invokeShaz<any[]>('mcp-upsert-server', {
        name: customMcpName.trim(),
        transport: customMcpTransport,
        command: customMcpCmd.trim(),
        args: customMcpArgs.split(/\s+/).filter(Boolean),
        url: customMcpUrl.trim(),
        enabled: true,
      });
      if (Array.isArray(list)) setMcpServers(list);
      setCustomMcpName('');
      setCustomMcpArgs('');
      setCustomMcpUrl('');
    } finally {
      setMcpBusy(false);
    }
  };

  const handleCheckUpdates = async () => {
    const info = await invokeShaz<any>('check-updates');
    setUpdateInfo(info);
  };

  return (
    <div className="cc-backdrop" onClick={onClose}>
      <div className="cc-modal" onClick={(e) => e.stopPropagation()}>
        <div className="cc-header">
          <div>
            <h2>{t('Shaz v3 Komuta Merkezi', 'Shaz v3 Command Center')}</h2>
            <p className="cc-sub">
              {appSettings?.sqliteActive ? 'SQLite WAL' : 'JSON Store'} · v{appSettings?.version || '3.0.0'}
            </p>
          </div>
          <div className="cc-header-right">
            <button className="btn btn-secondary btn-sm" onClick={() => void handleCheckUpdates()}>
              {t('Güncelleme Kontrolü', 'Check Updates')}
            </button>
            <button className="cc-close" onClick={onClose} aria-label="Close">✕</button>
          </div>
        </div>

        {updateInfo && (
          <div className={`cc-banner ${updateInfo.hasUpdate ? 'highlight' : ''}`}>
            {updateInfo.hasUpdate ? (
              <>
                <span>{t(`Yeni sürüm mevcut: v${updateInfo.latestVersion}`, `Update available: v${updateInfo.latestVersion}`)}</span>
                <button className="btn btn-primary btn-sm" onClick={() => void openExternalUrl(updateInfo.releaseUrl)}>
                  {t('İndir', 'Download')}
                </button>
              </>
            ) : (
              <span>{t(`Güncelsiniz (v${updateInfo.currentVersion})`, `Up to date (v${updateInfo.currentVersion})`)}</span>
            )}
          </div>
        )}

        <div className="cc-tabs">
          <button className={tab === 'memory' ? 'active' : ''} onClick={() => setTab('memory')}>
            {t('Hafıza & Geçmiş', 'Memory & History')}
          </button>
          <button className={tab === 'workspaces' ? 'active' : ''} onClick={() => setTab('workspaces')}>
            {t('Çalışma Modları', 'Workspaces')}
          </button>
          <button className={tab === 'models' ? 'active' : ''} onClick={() => setTab('models')}>
            {t('AI Beyinler', 'AI Providers')}
          </button>
          <button className={tab === 'mcp' ? 'active' : ''} onClick={() => setTab('mcp')}>
            {t(`MCP (${mcpServers.filter((s) => s.status === 'connected').length})`, `MCP (${mcpServers.filter((s) => s.status === 'connected').length})`)}
          </button>
        </div>

        <div className="cc-body">
          {tab === 'memory' && (
            <div className="cc-grid-2">
              <section className="cc-card">
                <div className="cc-card-head">
                  <h3>{t('Kalıcı Hafıza (SQLite)', 'Persistent Memory')}</h3>
                  <input
                    className="cc-input sm"
                    value={memSearch}
                    onChange={async (e) => {
                      setMemSearch(e.target.value);
                      const list = await invokeShaz<any[]>('db-list-memories', e.target.value);
                      if (Array.isArray(list)) setMemories(list);
                    }}
                    placeholder={t('Ara…', 'Search…')}
                  />
                </div>
                <div className="cc-inline-form">
                  <input className="cc-input" value={newMemKey} onChange={(e) => setNewMemKey(e.target.value)} placeholder={t('Anahtar (ör. meslek)', 'Key')} />
                  <input className="cc-input" value={newMemVal} onChange={(e) => setNewMemVal(e.target.value)} placeholder={t('Değer', 'Value')} />
                  <button className="btn btn-primary btn-sm" onClick={() => void handleAddMemory()}>{t('Ekle', 'Add')}</button>
                </div>
                <div className="cc-list">
                  {memories.length === 0 && <div className="cc-empty">{t('Henüz kayıtlı hafıza yok.', 'No memories yet.')}</div>}
                  {memories.map((m) => (
                    <div key={m.key} className="cc-row">
                      <div>
                        <strong>{m.key}</strong>
                        <div className="cc-muted">{m.value}</div>
                      </div>
                      <button
                        className="cc-del"
                        onClick={async () => {
                          await invokeShaz('db-delete-memory', m.key);
                          setMemories((prev) => prev.filter((x) => x.key !== m.key));
                        }}
                      >✕</button>
                    </div>
                  ))}
                </div>
              </section>

              <section className="cc-card">
                <div className="cc-card-head">
                  <h3>{t('Kalıcı Hatırlatıcılar', 'Persistent Reminders')}</h3>
                </div>
                <div className="cc-inline-form">
                  <input className="cc-input" value={newRemTitle} onChange={(e) => setNewRemTitle(e.target.value)} placeholder={t('Hatırlatma…', 'Reminder…')} />
                  <input className="cc-input xs" type="number" min="1" value={newRemMins} onChange={(e) => setNewRemMins(e.target.value)} title={t('Dakika', 'Minutes')} />
                  <select className="cc-select" value={newRemRepeat} onChange={(e) => setNewRemRepeat(e.target.value as any)}>
                    <option value="once">{t('Tek', 'Once')}</option>
                    <option value="hourly">{t('Saatlik', 'Hourly')}</option>
                    <option value="daily">{t('Günlük', 'Daily')}</option>
                  </select>
                  <button className="btn btn-primary btn-sm" onClick={() => void handleAddReminder()}>{t('Kur', 'Set')}</button>
                </div>
                <div className="cc-list">
                  {reminders.length === 0 && <div className="cc-empty">{t('Aktif hatırlatıcı yok.', 'No active reminders.')}</div>}
                  {reminders.map((r) => (
                    <div key={r.id} className="cc-row">
                      <div>
                        <strong>{r.title}</strong>
                        <div className="cc-muted">
                          {new Date(r.trigger_at).toLocaleString(tr ? 'tr-TR' : 'en-US')} · {r.repeat_rule}
                        </div>
                      </div>
                      <button
                        className="cc-del"
                        onClick={async () => {
                          await invokeShaz('db-delete-reminder', r.id);
                          setReminders((prev) => prev.filter((x) => x.id !== r.id));
                        }}
                      >✕</button>
                    </div>
                  ))}
                </div>
              </section>

              <section className="cc-card">
                <div className="cc-card-head">
                  <h3>{t('Pano Geçmişi', 'Clipboard History')}</h3>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={async () => {
                      await invokeShaz('db-clear-clipboard');
                      setClipHistory([]);
                    }}
                  >{t('Temizle', 'Clear')}</button>
                </div>
                <div className="cc-list">
                  {clipHistory.length === 0 && <div className="cc-empty">{t('Pano geçmişi boş.', 'Clipboard history empty.')}</div>}
                  {clipHistory.map((c) => (
                    <div key={c.id} className="cc-row">
                      <div className="cc-clip-text">
                        <div>{String(c.text).slice(0, 120)}</div>
                        <div className="cc-muted">{c.app_name || 'Desktop'}</div>
                      </div>
                      <div className="cc-row-btns">
                        <button className="btn btn-secondary btn-sm" onClick={() => void invokeShaz('db-write-clipboard', c.text)}>
                          {t('Kopyala', 'Copy')}
                        </button>
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => {
                            onClose();
                            onAskShaz(t(`Şunu kısaca açıkla: ${String(c.text).slice(0, 1000)}`, `Explain briefly: ${String(c.text).slice(0, 1000)}`));
                          }}
                        >{t('Sor', 'Ask')}</button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section className="cc-card">
                <div className="cc-card-head">
                  <h3>{t('Kalıcı Sohbet Arşivi', 'Persistent Chat Archive')}</h3>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={async () => {
                      await invokeShaz('db-clear-messages');
                      setMessages([]);
                    }}
                  >{t('Arşivi Sil', 'Clear Archive')}</button>
                </div>
                <div className="cc-list">
                  {messages.length === 0 && <div className="cc-empty">{t('Henüz arşivlenmiş sohbet yok.', 'No archived messages yet.')}</div>}
                  {messages.slice(-20).reverse().map((m) => (
                    <div key={m.id} className="cc-row">
                      <div>
                        <span className={`cc-role ${m.role}`}>{m.role === 'user' ? t('Sen', 'You') : 'Shaz'}</span>{' '}
                        <span>{String(m.content).slice(0, 150)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}

          {tab === 'workspaces' && (
            <div className="cc-stack">
              {wsMsg && <div className="cc-banner highlight">{wsMsg}</div>}
              <div className="cc-ws-grid">
                {workspaces.map((ws) => (
                  <div key={ws.id} className="cc-card">
                    <div className="cc-card-head">
                      <h3>{ws.name}</h3>
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={async () => {
                          const res = await invokeShaz<{ message?: string }>('workspace-activate', ws.id);
                          setWsMsg(res?.message || `${ws.name} başlatıldı.`);
                        }}
                      >{t('Başlat', 'Launch')}</button>
                    </div>
                    <p className="cc-muted">{ws.description}</p>
                    <div className="cc-tags">
                      {(ws.apps || []).map((a: string) => <span key={a} className="cc-tag">{a}</span>)}
                      {ws.tile && <span className="cc-tag accent">{t('Yan Yana Hizala', 'Auto-Tile')}</span>}
                    </div>
                  </div>
                ))}
              </div>

              <div className="cc-card">
                <div className="cc-card-head">
                  <h3>{t('Yeni Çalışma Modu Oluştur', 'Create Workspace Preset')}</h3>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={async () => {
                      const res = await invokeShaz<{ message?: string }>('os-tile-windows');
                      setWsMsg(res?.message || '');
                    }}
                  >{t('Pencereleri Şimdi Hizala', 'Tile Open Windows Now')}</button>
                </div>
                <div className="cc-inline-form">
                  <input className="cc-input" value={wsName} onChange={(e) => setWsName(e.target.value)} placeholder={t('Mod adı (ör. Yayın Modu)', 'Preset name')} />
                  <input className="cc-input" value={wsApps} onChange={(e) => setWsApps(e.target.value)} placeholder={t('Uygulamalar (virgülle)', 'Apps (comma-separated)')} />
                  <input className="cc-input" value={wsUrls} onChange={(e) => setWsUrls(e.target.value)} placeholder={t('URL’ler (opsiyonel)', 'URLs (optional)')} />
                  <label className="cc-check">
                    <input type="checkbox" checked={wsTile} onChange={(e) => setWsTile(e.target.checked)} />
                    <span>{t('Hizala', 'Tile')}</span>
                  </label>
                  <button className="btn btn-primary btn-sm" onClick={() => void handleSaveWorkspace()}>{t('Kaydet', 'Save')}</button>
                </div>
              </div>
            </div>
          )}

          {tab === 'models' && (
            <div className="cc-stack">
              {providerMsg && <div className="cc-banner highlight">{providerMsg}</div>}
              <div className="cc-card">
                <h3>{t('Aktif Yönlendirme Motoru (Model Router)', 'Active AI Model Router')}</h3>
                <div className="cc-provider-pills">
                  {(['auto', 'gemini', 'claude', 'openai', 'ollama'] as const).map((p) => (
                    <button
                      key={p}
                      className={`cc-pill-btn ${appSettings?.aiProvider === p ? 'active' : ''}`}
                      onClick={() => onUpdateSettings({ aiProvider: p })}
                    >
                      {p === 'auto' ? t('Akıllı Otomatik (Auto)', 'Smart Auto') : p.toUpperCase()}
                    </button>
                  ))}
                </div>
                <p className="cc-muted">
                  {t(
                    'Otomatik modda hızlı komutlar Gemini Flash’a, karmaşık kod/analiz soruları Claude/Pro’ya, internet kesildiğinde yerel Ollama’ya yönlendirilir.',
                    'Auto mode routes quick commands to Gemini Flash, deep code/analysis to Claude/Pro, and falls back to local Ollama offline.',
                  )}
                </p>
              </div>

              <div className="cc-grid-2">
                <div className="cc-card">
                  <h3>Anthropic Claude (DPAPI Şifreli)</h3>
                  <input className="cc-input" type="password" value={anthropicKey} onChange={(e) => setAnthropicKey(e.target.value)} placeholder="sk-ant-..." />
                  <input
                    className="cc-input"
                    value={appSettings?.claudeModel || 'claude-sonnet-4-5'}
                    onChange={(e) => onUpdateSettings({ claudeModel: e.target.value })}
                    placeholder="claude-sonnet-4-5"
                  />
                </div>
                <div className="cc-card">
                  <h3>OpenAI (DPAPI Şifreli)</h3>
                  <input className="cc-input" type="password" value={openaiKey} onChange={(e) => setOpenaiKey(e.target.value)} placeholder="sk-..." />
                  <input
                    className="cc-input"
                    value={appSettings?.openaiModel || 'gpt-4o-mini'}
                    onChange={(e) => onUpdateSettings({ openaiModel: e.target.value })}
                    placeholder="gpt-4o-mini"
                  />
                </div>
              </div>

              <div className="cc-card">
                <div className="cc-card-head">
                  <h3>{t('Yerel Ollama (İnternetsiz / Gizli Mod)', 'Local Ollama (Offline / Private)')}</h3>
                  <button className="btn btn-secondary btn-sm" onClick={() => void handleScanOllama()}>
                    {t('Modelleri Tara', 'Scan Local Models')}
                  </button>
                </div>
                <div className="cc-inline-form">
                  <input className="cc-input" value={ollamaUrl} onChange={(e) => setOllamaUrl(e.target.value)} placeholder="http://127.0.0.1:11434" />
                  <select
                    className="cc-select"
                    value={appSettings?.ollamaModel || ''}
                    onChange={(e) => onUpdateSettings({ ollamaModel: e.target.value })}
                  >
                    <option value="">{t('Otomatik İlk Model', 'Auto First Model')}</option>
                    {ollamaModels.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </div>
                {ollamaOnline !== null && (
                  <div className="cc-muted">
                    {ollamaOnline
                      ? t(`Ollama çevrimiçi — ${ollamaModels.length} yerel model bulundu.`, `Ollama online — ${ollamaModels.length} local models found.`)
                      : t('Ollama erişilemiyor (127.0.0.1:11434 üzerinde çalışıyor mu?).', 'Ollama unreachable on 127.0.0.1:11434.')}
                  </div>
                )}
              </div>

              <div className="cc-footer-bar">
                <button className="btn btn-primary" onClick={() => void handleSaveProviders()}>
                  {t('Sağlayıcı Anahtarlarını Şifreli Kaydet', 'Save Encrypted Provider Keys')}
                </button>
              </div>
            </div>
          )}

          {tab === 'mcp' && (
            <div className="cc-stack">
              <div className="cc-card">
                <h3>{t('Tek Tıkla MCP Şablonları', 'One-Click MCP Templates')}</h3>
                <div className="cc-ws-grid">
                  {mcpTemplates.map((tpl) => (
                    <div key={tpl.id} className="cc-subcard">
                      <div className="cc-card-head">
                        <strong>{tpl.name}</strong>
                        <button className="btn btn-secondary btn-sm" disabled={mcpBusy} onClick={() => void handleAddMcpTemplate(tpl)}>
                          {t('Ekle', 'Add')}
                        </button>
                      </div>
                      <div className="cc-muted">{tpl.description}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="cc-card">
                <h3>{t('Bağlı MCP Sunucuları', 'Configured MCP Servers')}</h3>
                <div className="cc-list">
                  {mcpServers.length === 0 && <div className="cc-empty">{t('Henüz MCP sunucusu eklenmedi.', 'No MCP servers configured yet.')}</div>}
                  {mcpServers.map((s) => (
                    <div key={s.id} className="cc-row">
                      <div>
                        <strong>{s.name}</strong>{' '}
                        <span className={`cc-status ${s.status}`}>{s.status}</span>{' '}
                        {s.toolsCount > 0 && <span className="cc-tag accent">{s.toolsCount} {t('araç', 'tools')}</span>}
                        <div className="cc-muted">{s.transport === 'http' ? s.url : `${s.command} ${(s.args || []).join(' ')}`}</div>
                        {s.error && <div className="cc-err">{s.error}</div>}
                      </div>
                      <div className="cc-row-btns">
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={async () => {
                            await invokeShaz('mcp-reconnect-server', s.id);
                            const list = await invokeShaz<any[]>('mcp-list-servers');
                            if (Array.isArray(list)) setMcpServers(list);
                          }}
                        >{t('Bağlan', 'Reconnect')}</button>
                        <button
                          className="cc-del"
                          onClick={async () => {
                            const list = await invokeShaz<any[]>('mcp-remove-server', s.id);
                            if (Array.isArray(list)) setMcpServers(list);
                          }}
                        >✕</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="cc-card">
                <h3>{t('Özel MCP Sunucusu Ekle', 'Add Custom MCP Server')}</h3>
                <div className="cc-inline-form">
                  <input className="cc-input" value={customMcpName} onChange={(e) => setCustomMcpName(e.target.value)} placeholder={t('Sunucu adı', 'Server name')} />
                  <select className="cc-select" value={customMcpTransport} onChange={(e) => setCustomMcpTransport(e.target.value as any)}>
                    <option value="stdio">stdio</option>
                    <option value="http">HTTP</option>
                  </select>
                  {customMcpTransport === 'stdio' ? (
                    <>
                      <input className="cc-input sm" value={customMcpCmd} onChange={(e) => setCustomMcpCmd(e.target.value)} placeholder="npx" />
                      <input className="cc-input" value={customMcpArgs} onChange={(e) => setCustomMcpArgs(e.target.value)} placeholder="-y @modelcontextprotocol/server-..." />
                    </>
                  ) : (
                    <input className="cc-input" value={customMcpUrl} onChange={(e) => setCustomMcpUrl(e.target.value)} placeholder="http://127.0.0.1:8080/mcp" />
                  )}
                  <button className="btn btn-primary btn-sm" disabled={mcpBusy} onClick={() => void handleAddCustomMcp()}>
                    {t('Ekle & Bağlan', 'Add & Connect')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default CommandCenterModal;
