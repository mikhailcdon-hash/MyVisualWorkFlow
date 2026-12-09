// Media helpers that run in the main (Node) process: probing files with ffprobe,
// building thumbnail strips, audio waveforms and playback proxies with ffmpeg.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ffmpegPath, ffprobePath } = require('./ffmpeg-paths.cjs');

// Codecs Chromium can decode natively. Anything else gets a proxy.
const PLAYABLE_VIDEO = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1', 'mjpeg', 'png']);
const PLAYABLE_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'pcm_f32le', 'pcm_s16be', 'pcm_s24be', 'alac']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

function run(bin, args, { onStderr, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true, cwd });
    const out = [];
    let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err += d.toString(); if (onStderr) onStderr(d.toString()); if (err.length > 200000) err = err.slice(-100000); });
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`${path.basename(bin)} exited with ${code}: ${err.slice(-1500)}`));
    });
  });
}

function parseRate(r) {
  if (!r || r === '0/0') return 0;
  const [a, b] = r.split('/').map(Number);
  return b ? a / b : a;
}

async function probe(file) {
  const ext = path.extname(file).toLowerCase();
  const buf = await run(ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const info = JSON.parse(buf.toString());
  const v = (info.streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const a = (info.streams || []).find((s) => s.codec_type === 'audio');
  const isImage = IMAGE_EXT.has(ext);
  let duration = parseFloat(info.format && info.format.duration) || 0;
  if (!duration && v && v.duration) duration = parseFloat(v.duration);
  let width = v ? v.width : 0;
  let height = v ? v.height : 0;
  // Respect rotation metadata from phones
  const rot = v && ((v.tags && Number(v.tags.rotate)) || (v.side_data_list || []).map((s) => s.rotation).find((x) => x != null));
  if (rot && Math.abs(Number(rot)) % 180 === 90) [width, height] = [height, width];
  const kind = isImage ? 'image' : v ? 'video' : a ? 'audio' : 'unknown';
  const videoCodec = v ? v.codec_name : null;
  const audioCodec = a ? a.codec_name : null;
  const needsProxy = kind === 'video' && (!PLAYABLE_VIDEO.has(videoCodec) || (a && !PLAYABLE_AUDIO.has(audioCodec)));
  const needsAudioProxy = kind === 'audio' && !PLAYABLE_AUDIO.has(audioCodec);
  return {
    kind,
    duration: isImage ? 5 : duration,
    width,
    height,
    fps: v ? parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate) || 30 : 0,
    videoCodec,
    audioCodec,
    hasAudio: !!a,
    sampleRate: a ? Number(a.sample_rate) : 0,
    channels: a ? a.channels : 0,
    size: Number(info.format && info.format.size) || 0,
    needsProxy: needsProxy || needsAudioProxy,
  };
}

function cacheKey(file, extra = '') {
  let stamp = '';
  try { const st = fs.statSync(file); stamp = `${st.size}-${st.mtimeMs}`; } catch (_) {}
  return crypto.createHash('sha1').update(file + stamp + extra).digest('hex').slice(0, 16);
}

// One horizontal JPEG strip of `count` frames, each `w` pixels wide.
async function thumbnails(cacheDir, file, duration, count = 12, w = 160) {
  const out = path.join(cacheDir, `thumbs-${cacheKey(file, `${count}x${w}`)}.jpg`);
  if (fs.existsSync(out)) return out;
  const fps = Math.max(count / Math.max(duration, 0.1), 0.01);
  const args = ['-v', 'error', '-y'];
  if (duration > 0 && IMAGE_EXT.has(path.extname(file).toLowerCase()) === false) args.push('-i', file, '-vf', `fps=${fps},scale=${w}:-2,tile=${count}x1`, '-frames:v', '1');
  else args.push('-i', file, '-vf', `scale=${w}:-2`, '-frames:v', '1');
  args.push('-q:v', '5', out);
  await run(ffmpegPath, args);
  return out;
}

// Peak amplitudes, 100 per second, as an array of numbers 0..1
async function waveform(cacheDir, file) {
  const out = path.join(cacheDir, `wave-${cacheKey(file)}.json`);
  if (fs.existsSync(out)) return JSON.parse(fs.readFileSync(out, 'utf8'));
  const rate = 8000;
  const buf = await run(ffmpegPath, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-']);
  const samples = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2));
  const per = rate / 100;
  const peaks = [];
  for (let i = 0; i < samples.length; i += per) {
    let m = 0;
    const end = Math.min(i + per, samples.length);
    for (let j = i; j < end; j++) { const v = Math.abs(samples[j]); if (v > m) m = v; }
    peaks.push(Math.round((m / 32768) * 1000) / 1000);
  }
  fs.writeFileSync(out, JSON.stringify(peaks));
  return peaks;
}

// Runs one proxy encode into `out` (via a .part file), reporting 0..1 progress.
async function encodeProxy(file, out, duration, videoArgs, onProgress) {
  const tmp = out + '.part.mp4';
  await run(ffmpegPath, [
    '-v', 'error', '-stats', '-y', '-i', file,
    '-map', '0:v:0?', '-map', '0:a:0?',
    ...videoArgs,
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmp,
  ], {
    onStderr: (s) => {
      const m = /time=(\d+):(\d+):(\d+\.?\d*)/.exec(s);
      if (m && onProgress && duration) onProgress(Math.min(1, (+m[1] * 3600 + +m[2] * 60 + +m[3]) / duration));
    },
  });
  fs.renameSync(tmp, out);
  return out;
}

// Make an H.264/AAC proxy for formats Chromium can't play (ProRes, DNxHD, etc).
async function makeProxy(cacheDir, file, duration, onProgress) {
  const out = path.join(cacheDir, `proxy-${cacheKey(file)}.mp4`);
  if (fs.existsSync(out)) return out;
  return encodeProxy(file, out, duration, [
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-g', '15',
    '-vf', "scale='min(1920,iw)':-2",
  ], onProgress);
}

/** Normalized options for on-demand optimized media (see optimizedArgs). */
function optimizedOptions(opts = {}) {
  const maxWidth = Math.max(16, Math.round(Number(opts.maxWidth) || 1920));
  const scale = Math.min(1, Math.max(0.1, Number(opts.scale) || 0.5));
  const gop = Math.max(1, Math.round(Number(opts.gop) || 1));
  return { maxWidth, scale, gop };
}

/** ffmpeg video arguments for optimized media: scaled (fraction of source, capped), short-GOP H.264 for smooth scrubbing. */
function optimizedArgs(opts) {
  const { maxWidth, scale, gop } = optimizedOptions(opts);
  // even width: min(cap, source * scale); height keeps the aspect ratio
  const w = `min(${maxWidth}\\,trunc(iw*${scale}/2)*2)`;
  return [
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p',
    '-g', String(gop), '-keyint_min', String(gop), '-bf', '0', '-sc_threshold', '0',
    '-vf', `scale=${w}:-2`,
  ];
}

// "Generate Optimized Media": a proxy made on request, even for codecs Chromium
// can play (4K / HEVC / long-GOP footage that stutters when scrubbing). Uses its
// own cache name so it never collides with the required proxies above.
async function makeOptimized(cacheDir, file, duration, opts, onProgress) {
  const o = optimizedOptions(opts);
  const out = path.join(cacheDir, `optimized-${cacheKey(file, `${o.maxWidth}:${o.scale}:${o.gop}`)}.mp4`);
  if (fs.existsSync(out)) return out;
  return encodeProxy(file, out, duration, optimizedArgs(o), onProgress);
}

/** Deletes an optimized-media file, but only one of ours inside the cache folder. */
function deleteOptimized(cacheDir, file) {
  const abs = path.resolve(String(file || ''));
  if (path.dirname(abs) !== path.resolve(cacheDir) || !/^optimized-[0-9a-f]+\.mp4$/.test(path.basename(abs))) return false;
  try { fs.unlinkSync(abs); return true; } catch (_) { return false; }
}

async function grabFrame(cacheDir, file, t) {
  const out = path.join(cacheDir, `frame-${cacheKey(file, String(t))}.png`);
  if (!fs.existsSync(out)) await run(ffmpegPath, ['-v', 'error', '-y', '-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', out]);
  return out;
}

// Render a reversed copy of [start, start+dur] of a file. Long ranges are
// reversed in 2 s chunks (the reverse filter keeps every frame in memory) and
// the chunks are joined back in reverse order.
async function reverseRange(cacheDir, file, start, dur, hasAudio, onProgress) {
  const out = path.join(cacheDir, `rev-${cacheKey(file, `${start.toFixed(3)}:${dur.toFixed(3)}`)}.mp4`);
  if (fs.existsSync(out)) return out;
  const CH = 2;
  const n = Math.max(1, Math.ceil(dur / CH - 1e-6));
  const parts = [];
  for (let i = 0; i < n; i++) {
    const ss = start + i * CH, len = Math.min(CH, dur - i * CH);
    const part = `${out}.${i}.mp4`;
    await run(ffmpegPath, [
      '-v', 'error', '-y', '-ss', ss.toFixed(4), '-t', len.toFixed(4), '-i', file,
      '-map', '0:v:0', ...(hasAudio ? ['-map', '0:a:0'] : []),
      '-vf', 'reverse', ...(hasAudio ? ['-af', 'areverse', '-c:a', 'aac', '-b:a', '256k', '-ar', '48000'] : []),
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '14', '-pix_fmt', 'yuv420p', '-g', '15', part,
    ]);
    parts.push(part);
    if (onProgress) onProgress((i + 1) / n);
  }
  const list = `${out}.txt`;
  fs.writeFileSync(list, parts.reverse().map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
  const tmp = out + '.part.mp4';
  await run(ffmpegPath, ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', tmp]);
  fs.renameSync(tmp, out);
  for (const p of parts) try { fs.unlinkSync(p); } catch {}
  try { fs.unlinkSync(list); } catch {}
  return out;
}

// Stabilize [start, start+dur] of a file with vid.stab (two passes: analyse the
// camera shake, then smooth it out and zoom slightly to hide the moving edges).
async function stabilizeRange(cacheDir, file, start, dur, hasAudio, strength) {
  const smooth = Math.round(5 + 25 * Math.max(0, Math.min(1, strength ?? 0.5)));
  const out = path.join(cacheDir, `stab-${cacheKey(file, `${start.toFixed(3)}:${dur.toFixed(3)}:${smooth}`)}.mp4`);
  if (fs.existsSync(out)) return out;
  const trf = out + '.trf';
  // vid.stab writes the analysis file relative to the working directory, so run inside the cache dir
  const trfName = path.basename(trf);
  const opts = { cwd: cacheDir };
  await run(ffmpegPath, ['-v', 'error', '-y', '-ss', start.toFixed(4), '-t', dur.toFixed(4), '-i', file,
    '-vf', `vidstabdetect=shakiness=6:accuracy=12:result=${trfName}`, '-f', 'null', '-'], opts);
  const tmp = out + '.part.mp4';
  await run(ffmpegPath, ['-v', 'error', '-y', '-ss', start.toFixed(4), '-t', dur.toFixed(4), '-i', file,
    '-map', '0:v:0', ...(hasAudio ? ['-map', '0:a:0', '-c:a', 'aac', '-b:a', '256k', '-ar', '48000'] : []),
    '-vf', `vidstabtransform=input=${trfName}:smoothing=${smooth}:optzoom=1:interpol=bicubic,unsharp=5:5:0.6:3:3:0.3`,
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '14', '-pix_fmt', 'yuv420p', '-g', '15', '-movflags', '+faststart', tmp], opts);
  fs.renameSync(tmp, out);
  try { fs.unlinkSync(trf); } catch {}
  return out;
}

module.exports = { grabFrame, reverseRange, stabilizeRange, probe, thumbnails, waveform, makeProxy, makeOptimized, optimizedArgs, optimizedOptions, deleteOptimized, run };
