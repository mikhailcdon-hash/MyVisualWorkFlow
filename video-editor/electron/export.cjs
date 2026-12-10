// Export ("Deliver") pipeline.
//
// The renderer draws every frame with the exact same WebGL engine used for the
// preview (so what you see is what you get), reads the pixels back and streams
// them here as raw RGBA. We pipe them into ffmpeg, which also mixes all audio
// clips straight from the source files and muxes everything into the output.
const { spawn } = require('child_process');
const { ffmpegPath } = require('./ffmpeg-paths.cjs');

let job = null;
let lastJob = null; // the most recent job, so finish() works even if ffmpeg already exited (audio-only exports don't read stdin)
const cancelled = new WeakSet(); // ffmpeg processes killed by cancel()

function atempoChain(speed) {
  // atempo accepts 0.5..2.0 per instance on older builds, so chain them
  const parts = [];
  let s = speed;
  while (s > 2.0) { parts.push('atempo=2.0'); s /= 2.0; }
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-3) parts.push(`atempo=${s.toFixed(5)}`);
  return parts;
}

// Speed ramps: source seconds advanced after `lt` timeline seconds of a clip whose
// speed is piecewise linear through keys [{t, v}] (held outside them). Same math
// as srcOffsetAt in src/model.ts (exact trapezoids).
const RAMP_SEG = 0.1; // seconds of timeline per constant-tempo audio segment
const RAMP_MAX_SEGS = 600;
function rampSpeedAt(keys, t) {
  if (t <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.v;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (t <= b.t) return a.v + (b.v - a.v) * ((t - a.t) / Math.max(1e-9, b.t - a.t));
  }
  return last.v;
}
function rampOffset(keys, lt) {
  let sum = 0, x0 = 0, s0 = rampSpeedAt(keys, 0);
  for (const k of keys) {
    if (k.t <= 0) continue;
    if (k.t >= lt) break;
    sum += (k.t - x0) * (s0 + k.v) / 2;
    x0 = k.t; s0 = k.v;
  }
  return sum + (lt - x0) * (s0 + rampSpeedAt(keys, lt)) / 2;
}

// Piecewise-linear expression for ffmpeg's volume filter from keyframes [{t, v}]
function keyExpr(keys) {
  const k = [...keys].sort((a, b) => a.t - b.t);
  let expr = k[k.length - 1].v.toFixed(5);
  for (let i = k.length - 2; i >= 0; i--) {
    const a = k[i], b = k[i + 1];
    const span = Math.max(1e-6, b.t - a.t);
    const lerp = `(${a.v.toFixed(5)}+(${(b.v - a.v).toFixed(5)})*(t-${a.t.toFixed(5)})/${span.toFixed(5)})`;
    expr = `if(lt(t\\,${b.t.toFixed(5)})\\,${lerp}\\,${expr})`;
  }
  return `if(lt(t\\,${k[0].t.toFixed(5)})\\,${k[0].v.toFixed(5)}\\,${expr})`;
}

function videoCodecArgs(s) {
  const crf = { high: 16, medium: 21, low: 27 }[s.quality] ?? 18;
  switch (s.codec) {
    case 'h264_hw':
      return ['-c:v', 'h264_videotoolbox', '-b:v', `${s.bitrateMbps || 20}M`, '-pix_fmt', 'yuv420p'];
    case 'hevc':
      return ['-c:v', 'libx265', '-preset', 'medium', '-crf', String(crf + 2), '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1'];
    case 'hevc_hw':
      return ['-c:v', 'hevc_videotoolbox', '-b:v', `${s.bitrateMbps || 16}M`, '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1'];
    case 'prores':
      return ['-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le', '-vendor', 'apl0'];
    case 'vp9':
      return ['-c:v', 'libvpx-vp9', '-crf', String(crf + 10), '-b:v', '0', '-pix_fmt', 'yuv420p', '-row-mt', '1'];
    case 'h264':
    default:
      return ['-c:v', 'libx264', '-preset', s.preset || 'medium', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  }
}

const AUDIO_ONLY = { wav: ['-c:a', 'pcm_s24le'], m4a: ['-c:a', 'aac', '-b:a', '320k'], mp3: ['-c:a', 'libmp3lame', '-b:a', '320k'] };
const isAudioOnly = (s) => Object.prototype.hasOwnProperty.call(AUDIO_ONLY, s.codec);

function audioCodecArgs(s) {
  if (isAudioOnly(s)) return AUDIO_ONLY[s.codec];
  if (s.codec === 'prores') return ['-c:a', 'pcm_s16le'];
  if (s.codec === 'vp9') return ['-c:a', 'libopus', '-b:a', '192k'];
  return ['-c:a', 'aac', '-b:a', `${s.audioBitrate || 320}k`];
}

const compFilter = (amt) => `acompressor=threshold=${Math.pow(10, (-10 - 30 * amt) / 20).toFixed(4)}:ratio=${(1 + 7 * amt).toFixed(2)}:attack=5:release=120:knee=3:makeup=${(1 + amt * 2).toFixed(2)}`;

// Track channel-strip effects (Audio page mixer), applied after a track's clips
// are mixed together. Returns [] when the track has no audible effect.
function trackFxChain(fx) {
  if (!fx) return [];
  const chain = [];
  if (fx.hpf) chain.push('highpass=f=80');
  if (Math.abs(fx.eqLow || 0) > 0.05) chain.push(`bass=g=${fx.eqLow.toFixed(2)}:f=120`);
  if (Math.abs(fx.eqMid || 0) > 0.05) chain.push(`equalizer=f=1000:t=q:w=0.9:g=${fx.eqMid.toFixed(2)}`);
  if (Math.abs(fx.eqHigh || 0) > 0.05) chain.push(`treble=g=${fx.eqHigh.toFixed(2)}:f=6000`);
  if ((fx.comp || 0) > 0) chain.push(compFilter(fx.comp));
  return chain;
}

// Auto-duck: the ducked track's sum is compressed hard by the other tracks'
// sum (sidechain), then mixed with the dry signal (the filter's `mix`), so the
// result sits about `amount` dB lower while the sidechain is above the threshold
// (-54 dBFS) and is untouched otherwise. Output = dry·(1 - mix·(1 - w)) where w is
// the compressor's own gain, ≈ -24 dB for a dialogue-level key (measured with
// ffmpeg 7), so mix = (1 - 10^(-amount/20)) / (1 - w).
function duckSettings(d) {
  const amount = Number(d && d.amount);
  if (!(amount > 0)) return null;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  return {
    amount: clamp(amount, 0, 60),
    attack: clamp(Number(d.attack ?? 0.02) * 1000 || 20, 0.01, 2000),
    release: clamp(Number(d.release ?? 0.4) * 1000 || 400, 0.01, 9000),
  };
}
function duckFilter(d) {
  const w = Math.pow(10, -24 / 20);
  const mix = Math.min(1, (1 - Math.pow(10, -d.amount / 20)) / (1 - w));
  return `sidechaincompress=threshold=0.002:ratio=20:attack=${d.attack.toFixed(2)}:release=${d.release.toFixed(2)}:knee=2:link=maximum:detection=rms:mix=${mix.toFixed(4)}`;
}

function buildArgs(s) {
  const audioOnly = isAudioOnly(s);
  const args = ['-y', '-v', 'error', '-stats'];
  if (!audioOnly) args.push('-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${s.width}x${s.height}`, '-r', String(s.fps), '-i', 'pipe:0');
  const files = [];
  const clips = s.audioClips || [];
  for (const c of clips) if (!files.includes(c.file)) files.push(c.file);
  for (const f of files) args.push('-i', f);

  const filters = audioOnly ? [] : [`[0:v]vflip,format=${s.codec === 'prores' ? 'yuv422p10le' : 'yuv420p'}[vout]`];
  const clipLabels = [];
  clips.forEach((c, i) => {
    const idx = files.indexOf(c.file) + (audioOnly ? 0 : 1);
    const speed = c.speed || 1;
    const ramp = c.speedKeys && c.speedKeys.length ? c.speedKeys : null;
    const srcEnd = c.in + (ramp ? rampOffset(ramp, c.duration) : c.duration * speed);
    const head = [
      `atrim=start=${c.in.toFixed(4)}:end=${srcEnd.toFixed(4)}`,
      'asetpts=PTS-STARTPTS',
      'aformat=sample_rates=48000:channel_layouts=stereo',
    ];
    let input = `[${idx}:a]`;
    if (ramp) {
      // variable speed: cut the clip into short timeline segments, each played at its
      // average tempo (pitch kept by atempo) and padded/trimmed to its exact length
      const n = Math.max(1, Math.ceil(c.duration / Math.max(RAMP_SEG, c.duration / RAMP_MAX_SEGS) - 1e-9));
      const tl = Array.from({ length: n + 1 }, (_, j) => (c.duration * j) / n);
      const src = tl.map((t) => rampOffset(ramp, t));
      const samples = tl.map((t) => Math.round(t * 48000));
      const segs = [];
      // pad the source (silence) to its full span so a source shorter than expected can't starve later segments
      head.push(`apad=whole_len=${Math.ceil(src[n] * 48000)}`);
      if (n > 1) head.push(`asegment=timestamps=${src.slice(1, n).map((x) => x.toFixed(6)).join('|')}`);
      filters.push(`${input}${head.join(',')}${tl.slice(0, n).map((_, j) => `[r${i}s${j}]`).join('')}`);
      for (let j = 0; j < n; j++) {
        const len = samples[j + 1] - samples[j];
        const tempo = (src[j + 1] - src[j]) / Math.max(1e-9, tl[j + 1] - tl[j]);
        filters.push(`[r${i}s${j}]${['asetpts=PTS-STARTPTS', ...atempoChain(tempo), `apad=whole_len=${len}`, `atrim=end_sample=${len}`].join(',')}[r${i}t${j}]`);
        segs.push(`[r${i}t${j}]`);
      }
      input = `${segs.join('')}concat=n=${n}:v=0:a=1,`;
      head.length = 0;
    }
    const chain = [
      ...head,
      ...(ramp ? [] : atempoChain(speed)),
      `volume=${(c.volume ?? 1).toFixed(4)}`,
    ];
    const fx = c.fx;
    if (fx) {
      if (fx.denoise > 0) chain.push(`afftdn=nr=${(6 + fx.denoise * 24).toFixed(1)}`);
      if (Math.abs(fx.low) > 0.05) chain.push(`bass=g=${fx.low.toFixed(2)}:f=120`);
      if (Math.abs(fx.mid) > 0.05) chain.push(`equalizer=f=1000:t=q:w=0.9:g=${fx.mid.toFixed(2)}`);
      if (Math.abs(fx.high) > 0.05) chain.push(`treble=g=${fx.high.toFixed(2)}:f=6000`);
      if (fx.comp > 0) chain.push(compFilter(fx.comp));
    }
    if (c.volumeKeys && c.volumeKeys.length) chain.push(`volume='${keyExpr(c.volumeKeys)}':eval=frame`);
    if (c.pan && Math.abs(c.pan) > 0.01) {
      const l = Math.min(1, 1 - c.pan).toFixed(3);
      const r = Math.min(1, 1 + c.pan).toFixed(3);
      chain.push(`pan=stereo|c0=${l}*c0|c1=${r}*c1`);
    }
    if (c.fadeIn > 0) chain.push(`afade=t=in:st=0:d=${c.fadeIn.toFixed(4)}`);
    if (c.fadeOut > 0) chain.push(`afade=t=out:st=${Math.max(0, c.duration - c.fadeOut).toFixed(4)}:d=${c.fadeOut.toFixed(4)}`);
    const delay = Math.max(0, Math.round(c.start * 1000));
    chain.push(`adelay=${delay}:all=1`);
    filters.push(`${input}${chain.join(',')}[a${i}]`);
    clipLabels.push(`[a${i}]`);
  });
  // Clips on a track with channel-strip effects are summed per track first,
  // then run through that track's chain. Clips on tracks without effects go
  // straight to the master mix, so the graph is unchanged when no track has fx.
  let labels = [];
  const labelTracks = []; // track id of each entry of `labels`
  const groups = new Map(); // trackId -> { chain, labels }
  clips.forEach((c, i) => {
    const chain = c.trackId ? trackFxChain(s.trackFx && s.trackFx[c.trackId]) : [];
    if (!chain.length) { labels.push(clipLabels[i]); labelTracks.push(c.trackId); return; }
    let g = groups.get(c.trackId);
    if (!g) { g = { chain, labels: [] }; groups.set(c.trackId, g); }
    g.labels.push(clipLabels[i]);
  });
  let ti = 0;
  for (const [trackId, g] of groups) {
    const sum = g.labels.length > 1 ? `amix=inputs=${g.labels.length}:normalize=0:dropout_transition=0,` : '';
    filters.push(`${g.labels.join('')}${sum}${g.chain.join(',')}[t${ti}]`);
    labels.push(`[t${ti}]`);
    labelTracks.push(trackId);
    ti++;
  }
  const total = s.duration.toFixed(4);
  // Auto-duck: each ducked track (summed, after its fx) is compressed by the sum of
  // all non-ducked tracks (the "key"). Without any key there is nothing to duck
  // against and the graph stays as above. sidechaincompress stops at the first EOF
  // of either input and drops what it still buffers, so both inputs are padded
  // (finite apad) 2 s past the export length; the master atrim cuts that off.
  const duckOf = (id) => (id && s.trackDuck ? duckSettings(s.trackDuck[id]) : null);
  const ducked = new Map(); // trackId -> labels
  const keys = [];
  labels.forEach((l, k) => {
    const id = labelTracks[k];
    if (!duckOf(id)) { keys.push(l); return; }
    if (!ducked.has(id)) ducked.set(id, []);
    ducked.get(id).push(l);
  });
  if (ducked.size && keys.length) {
    const len = Math.ceil(Number(total) * 48000) + 2 * 48000;
    const n = ducked.size;
    const keySum = keys.length > 1 ? `amix=inputs=${keys.length}:normalize=0:dropout_transition=0,` : '';
    filters.push(`${keys.join('')}${keySum}asplit=${n + 1}[dkey]${Array.from({ length: n }, (_, k) => `[dks${k}]`).join('')}`);
    labels = ['[dkey]'];
    let k = 0;
    for (const [id, ls] of ducked) {
      const sum = ls.length > 1 ? `amix=inputs=${ls.length}:normalize=0:dropout_transition=0,` : '';
      filters.push(`${ls.join('')}${sum}apad=whole_len=${len}[dkin${k}]`);
      filters.push(`[dks${k}]apad=whole_len=${len}[dksc${k}]`);
      filters.push(`[dkin${k}][dksc${k}]${duckFilter(duckOf(id))}[dk${k}]`);
      labels.push(`[dk${k}]`);
      k++;
    }
  }
  if (labels.length) {
    // apad must be finite: an endless apad plus a slowly fed video pipe can make ffmpeg 7 spin forever at the end
    filters.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0:dropout_transition=0,volume=${(s.masterVolume ?? 1).toFixed(4)},${s.loudness ? `loudnorm=I=${Number(s.loudness)}:TP=-1.5:LRA=11,aresample=48000` : 'alimiter=limit=0.98'},apad=whole_len=${Math.ceil(Number(total) * 48000)},atrim=0:${total}[aout]`);
  } else {
    filters.push(`anullsrc=r=48000:cl=stereo,atrim=0:${total}[aout]`);
  }
  if (audioOnly) {
    args.push('-filter_complex', filters.join(';'), '-map', '[aout]', ...audioCodecArgs(s), '-ar', '48000', '-t', total, s.outPath);
    return args;
  }
  args.push('-filter_complex', filters.join(';'), '-map', '[vout]', '-map', '[aout]');
  args.push(...videoCodecArgs(s), ...audioCodecArgs(s), '-r', String(s.fps), '-t', total, s.outPath);
  return args;
}

function start(settings) {
  if (job) throw new Error('An export is already running');
  const args = buildArgs(settings);
  const proc = spawn(ffmpegPath, args, { windowsHide: true });
  let log = '';
  const done = new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', (code) => {
      // a cancelled/failed job closes late: never wipe a newer job
      if (job && job.proc === proc) job = null;
      if (code === 0) resolve({ ok: true, outPath: settings.outPath });
      else if (cancelled.has(proc)) reject(new Error('Export cancelled'));
      else reject(new Error(`ffmpeg failed (${code}): ${log.slice(-2000)}`));
    });
  });
  proc.stderr.on('data', (d) => { log += d.toString(); if (log.length > 100000) log = log.slice(-50000); });
  proc.stdin.on('error', () => { /* reported via close */ });
  job = { proc, done, settings };
  lastJob = job;
  done.catch(() => {});
  return { args };
}

async function frame(data) {
  if (!job) throw new Error('No export running');
  const j = job;
  const { proc } = j;
  // ffmpeg already exited (bad output path, missing input…): report its error
  if (proc.exitCode !== null || proc.signalCode !== null || proc.stdin.destroyed) {
    await j.done;
    throw new Error('ffmpeg exited before all frames were written');
  }
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (proc.stdin.write(buf)) return;
  // back-pressure: wait for ffmpeg to take the data, or for it to die / be cancelled
  await new Promise((resolve, reject) => {
    const onDrain = () => { proc.removeListener('close', onClose); resolve(); };
    const onClose = () => {
      proc.stdin.removeListener('drain', onDrain);
      j.done.then(() => reject(new Error('ffmpeg exited before all frames were written')), reject);
    };
    proc.stdin.once('drain', onDrain);
    proc.once('close', onClose);
  });
}

async function finish() {
  const j = job || lastJob;
  if (!j) throw new Error('No export running');
  lastJob = null;
  if (!j.proc.stdin.destroyed) j.proc.stdin.end();
  return j.done;
}

function cancel() {
  if (!job) return;
  const j = job;
  job = null;
  lastJob = null;
  cancelled.add(j.proc);
  try { j.proc.stdin.destroy(); } catch (_) {}
  try { j.proc.kill('SIGKILL'); } catch (_) {}
}

module.exports = { start, frame, finish, cancel, buildArgs, isAudioOnly, trackFxChain, rampOffset, duckSettings, duckFilter };
