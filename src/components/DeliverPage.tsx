// Deliver page: render settings, presets and the export progress.
import React, { useRef, useState } from 'react';
import { useStore } from '../store';
import { api } from '../api';
import { exportProject, type ExportProgress } from '../engine/exporter';
import { formatTC, projectDuration } from '../model';
import Viewer from './Viewer';
import Timeline from './Timeline';
import { Section, Select } from './ui';

type Codec = 'h264' | 'h264_hw' | 'hevc' | 'hevc_hw' | 'prores' | 'vp9';

const PRESETS: { name: string; desc: string; codec: Codec; quality: 'high' | 'medium' | 'low'; height?: number }[] = [
  { name: 'YouTube 1080p', desc: 'H.264, high quality', codec: 'h264', quality: 'high', height: 1080 },
  { name: 'YouTube 4K', desc: 'H.265, 2160p', codec: 'hevc', quality: 'high', height: 2160 },
  { name: 'Social / Small', desc: 'H.264, 720p, smaller file', codec: 'h264', quality: 'medium', height: 720 },
  { name: 'Fast (Apple hardware)', desc: 'H.264 VideoToolbox, very quick', codec: 'h264_hw', quality: 'high' },
  { name: 'ProRes 422 HQ master', desc: 'Edit-friendly master file (.mov)', codec: 'prores', quality: 'high' },
  { name: 'Web (WebM VP9)', desc: 'Open format for websites', codec: 'vp9', quality: 'medium' },
];

const CODEC_EXT: Record<Codec, string> = { h264: 'mp4', h264_hw: 'mp4', hevc: 'mp4', hevc_hw: 'mp4', prores: 'mov', vp9: 'webm' };

export default function DeliverPage() {
  const p = useStore((s) => s.project);
  const inP = useStore((s) => s.inPoint), outP = useStore((s) => s.outPoint);
  const [codec, setCodec] = useState<Codec>('h264');
  const [quality, setQuality] = useState<'high' | 'medium' | 'low'>('high');
  const [height, setHeight] = useState(p.height);
  const [range, setRange] = useState<'all' | 'inout'>('all');
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string; path?: string } | null>(null);
  const cancelRef = useRef<{ cancelled: boolean } | null>(null);
  const dur = projectDuration(p);
  const hasInOut = inP != null || outP != null;
  const rs = range === 'inout' ? inP ?? 0 : 0;
  const re = range === 'inout' ? outP ?? dur : dur;
  const outW = Math.round((height * p.width) / p.height / 2) * 2;

  const start = async () => {
    if (dur <= 0) { useStore.getState().toast('The timeline is empty', 'error'); return; }
    const ext = CODEC_EXT[codec];
    const outPath = await api.saveExportDialog(`${p.name.replace(/[^\w\- ]+/g, '') || 'Export'}.${ext}`, ext);
    if (!outPath) return;
    useStore.setState({ playing: false });
    const signal = { cancelled: false };
    cancelRef.current = signal;
    setResult(null);
    setProgress({ frame: 0, total: 1, fps: 0, eta: 0 });
    const t0 = performance.now();
    try {
      await exportProject(p, { outPath, height, codec, quality, rangeStart: rs, rangeEnd: re }, setProgress, signal);
      const secs = (performance.now() - t0) / 1000;
      setResult({ ok: true, text: `Done in ${secs.toFixed(1)}s`, path: outPath });
      useStore.getState().toast('Export finished', 'success');
    } catch (e: any) {
      setResult({ ok: false, text: String(e?.message || e) });
    } finally {
      setProgress(null);
      cancelRef.current = null;
    }
  };

  return (
    <div className="page deliver-page">
      <div className="deliver-top">
        <div className="panel deliver-settings">
          <div className="panel-tabs"><button className="active">Render Settings</button></div>
          <div className="inspector-body">
            <Section title="Presets">
              <div className="preset-grid">
                {PRESETS.map((pr) => (
                  <div key={pr.name} className={`preset ${codec === pr.codec && quality === pr.quality && (!pr.height || pr.height === height) ? 'active' : ''}`}
                    onClick={() => { setCodec(pr.codec); setQuality(pr.quality); if (pr.height) setHeight(pr.height); }}>
                    <b>{pr.name}</b><span>{pr.desc}</span>
                  </div>
                ))}
              </div>
            </Section>
            <Section title="Video">
              <Select label="Codec" value={codec} onChange={setCodec} options={[
                { value: 'h264', label: 'H.264 (MP4) – most compatible' },
                { value: 'h264_hw', label: 'H.264 hardware (Apple VideoToolbox)' },
                { value: 'hevc', label: 'H.265 / HEVC (MP4)' },
                { value: 'hevc_hw', label: 'H.265 hardware (Apple VideoToolbox)' },
                { value: 'prores', label: 'Apple ProRes 422 HQ (MOV)' },
                { value: 'vp9', label: 'VP9 (WebM)' },
              ]} />
              <Select label="Quality" value={quality} onChange={setQuality} options={[{ value: 'high', label: 'High' }, { value: 'medium', label: 'Medium' }, { value: 'low', label: 'Small file' }]} />
              <Select label="Resolution" value={height} onChange={setHeight}
                options={[...new Set([p.height, 2160, 1440, 1080, 720, 480])].sort((a, b) => b - a).map((h) => ({ value: h, label: `${Math.round((h * p.width) / p.height / 2) * 2}×${h}${h === p.height ? ' (timeline)' : ''}` }))} />
              <div className="dim small">Frame rate: {p.fps} fps (timeline). Audio: 48 kHz stereo{codec === 'prores' ? ' PCM' : codec === 'vp9' ? ' Opus' : ' AAC 320 kbps'}.</div>
            </Section>
            <Section title="Range">
              <Select label="Render" value={range} onChange={setRange} options={[{ value: 'all', label: 'Entire timeline' }, ...(hasInOut ? [{ value: 'inout' as const, label: 'In/Out range' }] : [])]} />
              <div className="dim small">{formatTC(rs, p.fps)} → {formatTC(re, p.fps)} ({(re - rs).toFixed(2)}s) · output {outW}×{height}</div>
            </Section>
            <div className="render-box">
              {!progress ? (
                <button className="render-btn" onClick={start} disabled={!api.available}>Render</button>
              ) : (
                <>
                  <div className="progress"><div className="progress-bar" style={{ width: `${(progress.frame / progress.total) * 100}%` }} /></div>
                  <div className="small">Frame {progress.frame} / {progress.total} · {progress.fps.toFixed(1)} fps · {Math.ceil(progress.eta)}s left</div>
                  <button className="small-btn" onClick={() => { if (cancelRef.current) cancelRef.current.cancelled = true; }}>Cancel</button>
                </>
              )}
              {result && (
                <div className={`render-result ${result.ok ? 'ok' : 'err'}`}>
                  {result.text}
                  {result.path && <button className="small-btn" onClick={() => api.reveal(result.path!)}>Show in Finder</button>}
                </div>
              )}
              {!api.available && <div className="dim small">Rendering needs the desktop app.</div>}
            </div>
          </div>
        </div>
        <Viewer />
      </div>
      <div className="deliver-timeline"><Timeline compact /></div>
    </div>
  );
}
