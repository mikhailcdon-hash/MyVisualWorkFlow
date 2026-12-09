// Frame-accurate decoders used during export. For each clip on the timeline we
// spawn one ffmpeg process that outputs raw RGBA frames at exactly the project
// frame rate (and clip speed), starting at the clip's in-point. The renderer
// pulls frames one by one, so export never depends on <video> seeking.
const { spawn } = require('child_process');
const { ffmpegPath } = require('./ffmpeg-paths.cjs');

const decoders = new Map();

function open(id, file, start, speed, fps, w, h, frames) {
  close(id);
  const vf = [
    `setpts=(PTS-STARTPTS)/${Math.max(0.01, speed)}`,
    `fps=${fps}`,
    `scale=${w}:${h}:flags=bicubic`,
    'format=rgba',
  ].join(',');
  const args = ['-v', 'error', '-ss', String(Math.max(0, start)), '-i', file, '-an', '-vf', vf, '-frames:v', String(frames + 2), '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'];
  const proc = spawn(ffmpegPath, args, { windowsHide: true });
  const frameSize = w * h * 4;
  const d = { proc, frameSize, chunks: [], buffered: 0, ended: false, waiters: [], last: null };
  proc.stdout.on('data', (chunk) => {
    d.chunks.push(chunk);
    d.buffered += chunk.length;
    if (d.buffered > frameSize * 4) proc.stdout.pause();
    flush(d);
  });
  proc.stdout.on('end', () => { d.ended = true; flush(d); });
  proc.on('error', () => { d.ended = true; flush(d); });
  proc.stderr.on('data', () => {});
  decoders.set(id, d);
}

function take(d) {
  if (d.buffered < d.frameSize) return null;
  const all = d.chunks.length === 1 ? d.chunks[0] : Buffer.concat(d.chunks);
  const frame = Buffer.from(all.subarray(0, d.frameSize));
  const rest = all.subarray(d.frameSize);
  d.chunks = rest.length ? [rest] : [];
  d.buffered = rest.length;
  if (d.buffered < d.frameSize * 4) d.proc.stdout.resume();
  return frame;
}

function flush(d) {
  while (d.waiters.length) {
    const f = take(d);
    if (f) { d.last = f; d.waiters.shift()(f); continue; }
    if (d.ended) { d.waiters.shift()(d.last); continue; } // past the end: hold last frame
    break;
  }
}

function read(id) {
  const d = decoders.get(id);
  if (!d) return Promise.resolve(null);
  return new Promise((resolve) => { d.waiters.push(resolve); flush(d); });
}

function close(id) {
  const d = decoders.get(id);
  if (!d) return;
  try { d.proc.kill('SIGKILL'); } catch (_) {}
  decoders.delete(id);
}

function closeAll() { for (const id of [...decoders.keys()]) close(id); }

module.exports = { open, read, close, closeAll };
