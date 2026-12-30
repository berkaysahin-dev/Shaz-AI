const fs = require('fs');
const path = require('path');

const BLOCKED_EXTENSIONS_RE = /\.(exe|msi|bat|cmd|com|scr|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|pif|cpl|jar|reg|lnk|dll|sys|inf|msp)$/i;

function isBlockedFileExtension(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return true;
  return BLOCKED_EXTENSIONS_RE.test(filePath.trim());
}

function isPathInsideDirs(targetPath, allowedDirs) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
  let resolvedTarget;
  try {
    resolvedTarget = fs.existsSync(targetPath) ? fs.realpathSync(targetPath) : path.resolve(targetPath);
  } catch {
    return false;
  }

  const normalizedTarget = process.platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget;
  for (const dir of allowedDirs) {
    if (!dir) continue;
    let resolvedDir;
    try {
      resolvedDir = fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir);
    } catch {
      continue;
    }
    const normalizedDir = process.platform === 'win32' ? resolvedDir.toLowerCase() : resolvedDir;
    const prefix = normalizedDir.endsWith(path.sep) ? normalizedDir : normalizedDir + path.sep;
    if (normalizedTarget.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

function isSafeQuickFile(filePath, allowedDirs) {
  if (isBlockedFileExtension(filePath)) return false;
  if (!isPathInsideDirs(filePath, allowedDirs)) return false;
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

module.exports = {
  BLOCKED_EXTENSIONS_RE,
  isBlockedFileExtension,
  isPathInsideDirs,
  isSafeQuickFile,
};
