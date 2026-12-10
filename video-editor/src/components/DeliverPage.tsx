// Deliver page: render settings, presets and the export progress.
import React, { useState } from 'react';
import { useStore } from '../store';
import { api } from '../api';
import { useQueue, runQueue, cancelCurrent, type RenderJob } from '../renderQueue';
import { formatTC, projectDuration } from '../model';
import Viewer from './Viewer';
import Timeline from './Timeline';
import { Section, Select } from './ui';
import { createSocialVersion } from '../socialVersion';
import { socialPreset, type SocialPresetId } from '../reframe';

type Codec = 'h264' | 'h264_hw' | 'hevc' | 'hevc_hw' | 'prores' | 'vp9' | 'wav' | 'm4a' | 'mp3';
const isAudio = (c: Codec) => c === 'wav' || c === 'm4a' || c === 'mp3';

const PRESETS: { name: string; desc: string; codec: Codec; quality: 'high' | 'medium' | 'low'; height?: number; social?: SocialPresetId }[] = [
  { name: 'YouTube 1080p', desc: 'H.264, high quality', codec: 'h264', quality: 'high', height: 1080 },
  { name: 'YouTube 4K', desc: 'H.265, 2160p', codec: 'hevc', quality: 'high', height: 2160 },
  { name: 'Social / Small', desc: 'H.264, 720p, smaller file', codec: 'h264', quality: 'medium', height: 720 },
  { name: 'Vertical 9:16', desc: 'Reels, TikTok, Shorts · 1080×1920', codec: 'h264', quality: 'high', social: '9:16' },
  { name: 'Square 1:1', desc: 'Instagram feed · 1080×1080', codec: 'h264', quality: 'high', social: '1:1' },
  { name: 'Portrait 4:5', desc: 'Instagram / Facebook feed · 1080×1350', codec: 'h264', quality: 'high', social: '4:5' },
  { name: 'Fast (Apple hardware)', desc: 'H.264 VideoToolbox, very quick', codec: 'h264_hw', quality: 'high' },
  { name: 'ProRes 422 HQ master', desc: 'Edit-friendly master file (.mov)', codec: 'prores', quality: 'high' },
  { name: 'Web (WebM VP9)', desc: 'Open format for websites', codec: 'vp9', quality: 'medium' },
  { name: 'Audio only (WAV)', desc: '48 kHz 24-bit, for music or VO mixes', codec: 'wav', quality: 'high' },
  { name: 'Audio only (MP3)', desc: '320 kbps, small and universal', codec: 'mp3', quality: 'high' },
];

const CODEC_EXT: Record<Codec, string> = { h264: 'mp4', h264_hw: 'mp4', hevc: 'mp4', hevc_hw: 'mp4', prores: 'mov', vp9: 'webm', wav: 'wav', m4a: 'm4a', mp3: 'mp3' };

export default function DeliverPage() {
  const p = useStore((s) => s.project);
  const inP = useStore((s) => s.inPoint), outP = useStore((s) => s.outPoint);
  const [codec, setCodec] = useState<Codec>('h264');
  const [quality, setQuality] = useState<'high' | 'medium' | 'low'>('high');
  const [height, setHeight] = useState(p.height);
  const [range, setRange] = useState<'all' | 'inout'>('all');
  const [loudness, setLoudness] = useState<number | null>(null);
  const [pendingSocial, setPendingSocial] = useState<SocialPresetId | null>(null);
  const [socialBusy, setSocialBusy] = useState(false);
  const isShape = (id: SocialPresetId) => { const sp = socialPreset(id); return Math.abs(p.width / p.height - sp.width / sp.height) < 0.01; };
  const makeSocial = async (id: SocialPresetId) => {
    setSocialBusy(true);
    try { if (await createSocialVersion(id)) { setHeight(useStore.getState().project.height); setPendingSocial(null); } } finally { setSocialBusy(false); }
  };
  const jobs = useQueue((q) => q.jobs);
  const running = useQueue((q) => q.running);
  const dur = projectDuration(p);
  const hasInOut = inP != null || outP != null;
  const rs = range === 'inout' ? inP ?? 0 : 0;
  const re = range === 'inout' ? outP ?? dur : dur;
  const outW = Math.round((height * p.width) / p.height / 2) * 2;

  const CODEC_NAMES: Record<Codec, string> = { h264: 'H.264', h264_hw: 'H.264 HW', hevc: 'H.265', hevc_hw: 'H.265 HW', prores: 'ProRes 422 HQ', vp9: 'VP9', wav: 'WAV audio', m4a: 'AAC audio', mp3: 'MP3 audio' };

  /** Ask where to save, then add a job with the current settings. Returns false if the user cancelled. */
  const addJob = async () => {
    if (dur <= 0) { useStore.getState().toast('The timeline is empty', 'error'); return false; }
    const ext = CODEC_EXT[codec];
    const n = useQueue.getState().jobs.length;
    const base = p.name.replace(/[^\w\- ]+/g, '') || 'Export';
    const outPath = await api.saveExportDialog(`${base}${n ? `_${n + 1}` : ''}.${ext}`, ext);
    if (!outPath) return false;
    useQueue.getState().add({
      name: outPath.split(/[\\/]/).pop() || outPath,
      summary: `${CODEC_NAMES[codec]}${isAudio(codec) ? '' : ` · ${outW}×${height} · ${quality}`}${loudness != null ? ` · ${loudness} LUFS` : ''} · ${formatTC(rs, p.fps)}–${formatTC(re, p.fps)}`,
      opts: { outPath, height, codec, quality, rangeStart: rs, rangeEnd: re, loudness },
      project: p,
    });
    return true;
  };
  const renderNow = async () => { if (await addJob()) runQueue(); };
  const current = jobs.find((j) => j.status === 'rendering');
  const queued = jobs.filter((j) => j.status === 'queued').length;

  return (
    <div className="page deliver-page">
      <div className="deliver-top">
        <div className="panel deliver-settings">
          <div className="panel-tabs"><button className="active">Render Settings</button></div>
          <div className="inspector-body">
            <Section title="Presets">
              <div className="preset-grid">
                {PRESETS.map((pr) => (
                  <div key={pr.name} className={`preset${pr.social ? ` social ${pr.social === '1:1' ? 'square' : pr.social === '4:5' ? 'portrait' : ''}` : ''} ${codec === pr.codec && quality === pr.quality && (pr.social ? isShape(pr.social) && height === p.height : !pr.height || pr.height === height) ? 'active' : ''}`}
                    onClick={() => {
                      setCodec(pr.codec); setQuality(pr.quality); if (pr.height) setHeight(pr.height);
                      if (pr.social) { if (isShape(pr.social)) { setHeight(p.height); setPendingSocial(null); } else setPendingSocial(pr.social); } else setPendingSocial(null);
                    }}>
                    <b>{pr.name}</b><span>{pr.desc}</span>
                  </div>
                ))}
              </div>
              {pendingSocial && !isShape(pendingSocial) && (
                <div className="social-notice">
                  <span>This timeline is {p.width}×{p.height}. Make a {pendingSocial} copy first? Every shot is zoomed to fill the frame and follows its subject; your original timeline stays as it is.</span>
                  <div className="row">
                    <button className="small-btn active" disabled={socialBusy} onClick={() => makeSocial(pendingSocial)}>{socialBusy ? 'Reframing…' : `Make ${pendingSocial} version`}</button>
                    <button className="small-btn" disabled={socialBusy} onClick={() => setPendingSocial(null)}>Not now</button>
                  </div>
                </div>
              )}
            </Section>
            <Section title="Video">
              <Select label="Codec" value={codec} onChange={setCodec} options={[
                { value: 'h264', label: 'H.264 (MP4) – most compatible' },
                { value: 'h264_hw', label: 'H.264 hardware (Apple VideoToolbox)' },
                { value: 'hevc', label: 'H.265 / HEVC (MP4)' },
                { value: 'hevc_hw', label: 'H.265 hardware (Apple VideoToolbox)' },
                { value: 'prores', label: 'Apple ProRes 422 HQ (MOV)' },
                { value: 'vp9', label: 'VP9 (WebM)' },
                { value: 'wav', label: 'Audio only: WAV 24-bit' },
                { value: 'm4a', label: 'Audio only: AAC (.m4a)' },
                { value: 'mp3', label: 'Audio only: MP3 320 kbps' },
              ]} />
              <Select label="Quality" value={quality} onChange={setQuality} options={[{ value: 'high', label: 'High' }, { value: 'medium', label: 'Medium' }, { value: 'low', label: 'Small file' }]} />
              <Select label="Resolution" value={height} onChange={setHeight}
                options={[...new Set([p.height, 2160, 1440, 1080, 720, 480])].sort((a, b) => b - a).map((h) => ({ value: h, label: `${Math.round((h * p.width) / p.height / 2) * 2}×${h}${h === p.height ? ' (timeline)' : ''}` }))} />
              <div className="dim small">Frame rate: {p.fps} fps (timeline). Audio: 48 kHz stereo{codec === 'prores' ? ' PCM' : codec === 'vp9' ? ' Opus' : codec === 'wav' ? ' 24-bit PCM (no video)' : codec === 'mp3' ? ' MP3 (no video)' : ' AAC 320 kbps'}.</div>
            </Section>
            <Section title="Range">
              <Select label="Render" value={range} onChange={setRange} options={[{ value: 'all', label: 'Entire timeline' }, ...(hasInOut ? [{ value: 'inout' as const, label: 'In/Out range' }] : [])]} />
              <div className="dim small">{formatTC(rs, p.fps)} → {formatTC(re, p.fps)} ({(re - rs).toFixed(2)}s) · output {outW}×{height}</div>
            </Section>
            <Section title="Audio">
              <Select label="Loudness" value={loudness == null ? 'off' : String(loudness)} onChange={(v: string) => setLoudness(v === 'off' ? null : +v)} options={[
                { value: 'off', label: 'As mixed (peak limiter only)' },
                { value: '-14', label: 'Normalize to −14 LUFS (YouTube, Spotify)' },
                { value: '-16', label: 'Normalize to −16 LUFS (Apple, podcasts)' },
                { value: '-23', label: 'Normalize to −23 LUFS (EBU R128 broadcast)' },
              ]} />
              <div className="dim small">Normalizing evens out the overall loudness so your video plays at the volume each platform expects.</div>
            </Section>
            <div className="render-box">
              <div className="render-btns">
                <button className="render-btn" onClick={renderNow} disabled={!api.available || running}>Render</button>
                <button className="small-btn" onClick={addJob} disabled={!api.available} title="Add a job with these settings and render it later together with others">Add to Render Queue</button>
              </div>
              {current?.progress && (
                <>
                  <div className="progress"><div className="progress-bar" style={{ width: `${(current.progress.frame / current.progress.total) * 100}%` }} /></div>
                  <div className="small">{current.name}: frame {current.progress.frame} / {current.progress.total} · {current.progress.fps.toFixed(1)} fps · {Math.ceil(current.progress.eta)}s left</div>
                  <button className="small-btn" onClick={cancelCurrent}>Cancel</button>
                </>
              )}
              {!api.available && <div className="dim small">Rendering needs the desktop app.</div>}
            </div>
          </div>
        </div>
        <Viewer />
        <QueuePanel jobs={jobs} running={running} queued={queued} />
      </div>
      <div className="deliver-timeline"><Timeline compact /></div>
    </div>
  );
}

function QueuePanel({ jobs, running, queued }: { jobs: RenderJob[]; running: boolean; queued: number }) {
  const q = useQueue.getState();
  return (
    <div className="panel render-queue">
      <div className="panel-tabs"><button className="active">Render Queue</button></div>
      <div className="rq-list">
        {jobs.length === 0 && <div className="dim small" style={{ padding: 10 }}>No jobs yet. Choose settings and press “Add to Render Queue” to line up several exports.</div>}
        {jobs.map((j, i) => (
          <div key={j.id} className={`rq-job ${j.status}`}>
            <div className="rq-head">
              <b>Job {i + 1}</b><span className={`rq-status ${j.status}`}>{j.status}</span>
              {j.status !== 'rendering' && <button className="rq-x" title="Remove job" onClick={() => q.remove(j.id)}>×</button>}
            </div>
            <div className="rq-name" title={j.opts.outPath}>{j.name}</div>
            <div className="dim small">{j.summary}</div>
            {j.status === 'rendering' && j.progress && <div className="progress thin"><div className="progress-bar" style={{ width: `${(j.progress.frame / j.progress.total) * 100}%` }} /></div>}
            {j.message && <div className={`small ${j.status === 'failed' ? 'err-text' : 'dim'}`}>{j.message}</div>}
            {j.status === 'done' && <button className="small-btn" onClick={() => api.reveal(j.opts.outPath)}>Show in Finder</button>}
          </div>
        ))}
      </div>
      <div className="rq-foot">
        <button className="render-btn" disabled={running || !queued} onClick={() => runQueue()}>{running ? 'Rendering…' : `Render All (${queued})`}</button>
        <button className="small-btn" onClick={() => q.clearFinished()} disabled={!jobs.some((j) => j.status !== 'queued' && j.status !== 'rendering')}>Clear finished</button>
      </div>
    </div>
  );
}
