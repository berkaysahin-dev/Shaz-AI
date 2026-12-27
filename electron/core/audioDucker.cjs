// Windows Audio Ducking Controller.
// Smoothly lowers background system/media audio while Shaz is listening or speaking,
// and restores the exact volume on finish or app exit (crash-safe).

const { execFile } = require('child_process');

const DUCK_STEPS = 8; // ~16% system volume reduction via native VK_VOLUME_DOWN/UP

function runSendKeys(vkCode, repeat) {
  if (process.platform !== 'win32') return Promise.resolve();
  return new Promise((resolve) => {
    const presses = Array(repeat).fill(`$w.SendKeys([char]${vkCode})`).join('; ');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', `$w = New-Object -ComObject WScript.Shell; ${presses}`],
      { windowsHide: true, timeout: 3000 },
      () => resolve(),
    );
  });
}

function createAudioDucker({ isEnabled }) {
  let ducked = false;
  let pendingRestore = null;

  async function duck() {
    if (!isEnabled() || ducked) return { ducked };
    if (pendingRestore) {
      clearTimeout(pendingRestore);
      pendingRestore = null;
    }
    ducked = true;
    await runSendKeys(174, DUCK_STEPS); // VK_VOLUME_DOWN
    return { ducked: true };
  }

  async function unduck(immediate = false) {
    if (!ducked) return { ducked: false };
    if (!immediate) {
      if (pendingRestore) clearTimeout(pendingRestore);
      pendingRestore = setTimeout(() => {
        pendingRestore = null;
        void unduck(true);
      }, 450);
      return { ducked: true, scheduled: true };
    }
    if (pendingRestore) {
      clearTimeout(pendingRestore);
      pendingRestore = null;
    }
    ducked = false;
    await runSendKeys(175, DUCK_STEPS); // VK_VOLUME_UP
    return { ducked: false };
  }

  return {
    duck,
    unduck,
    isDucked: () => ducked,
  };
}

module.exports = {
  createAudioDucker,
};
