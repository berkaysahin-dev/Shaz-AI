// Lightweight GitHub Releases update checker for Shaz AI.

const REPO = 'berkaysahin-dev/Shaz-AI';

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

async function checkForUpdates(currentVersion) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Shaz-AI/${currentVersion}` },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, currentVersion, hasUpdate: false };
    const data = await res.json();
    const latest = String(data.tag_name || '').replace(/^v/i, '');
    const hasUpdate = latest ? compareSemver(latest, currentVersion) > 0 : false;
    return {
      ok: true,
      currentVersion,
      latestVersion: latest || currentVersion,
      hasUpdate,
      releaseUrl: data.html_url || `https://github.com/${REPO}/releases/latest`,
      notes: String(data.body || '').slice(0, 600),
    };
  } catch (e) {
    return { ok: false, currentVersion, hasUpdate: false, error: e.message };
  }
}

module.exports = { checkForUpdates, compareSemver };
