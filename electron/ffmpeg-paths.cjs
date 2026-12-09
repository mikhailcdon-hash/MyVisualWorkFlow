// Finds the ffmpeg / ffprobe binaries. We ship them with the app via the
// ffmpeg-static and ffprobe-static packages, and fall back to whatever is on PATH
// (for example `brew install ffmpeg`).
const fs = require('fs');

function fixAsar(p) {
  // Inside a packaged app the binaries live in app.asar.unpacked
  return p ? p.replace('app.asar' + require('path').sep, 'app.asar.unpacked' + require('path').sep) : p;
}

function resolveBinary(modName, getter, fallback) {
  try {
    const p = fixAsar(getter(require(modName)));
    if (p && fs.existsSync(p)) return p;
  } catch (_) { /* not installed */ }
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
    const p = `${dir}/${fallback}`;
    if (fs.existsSync(p)) return p;
  }
  return fallback;
}

const ffmpegPath = resolveBinary('ffmpeg-static', (m) => m, 'ffmpeg');
const ffprobePath = resolveBinary('ffprobe-static', (m) => m.path, 'ffprobe');

module.exports = { ffmpegPath, ffprobePath };
