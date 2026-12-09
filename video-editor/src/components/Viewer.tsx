// The program viewer: shows the WebGL canvas from the playback engine plus
// transport controls. The single engine canvas is moved between pages.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { getEngine } from '../engine/preview';
import { formatTC, projectDuration } from '../model';
import { Icon, IconButton } from './ui';
import SourceViewer from './SourceViewer';
import TransformOverlay from './TransformOverlay';
import WindowOverlay from './WindowOverlay';
import { exportStill } from '../tools';

export function stepFrames(n: number) {
  const s = useStore.getState();
  useStore.setState({ playing: false, playhead: Math.max(0, Math.round(s.playhead * s.project.fps + n) / s.project.fps) });
}

export function editPoints() {
  const p = useStore.getState().project;
  const pts = new Set<number>([0]);
  for (const c of p.clips) { pts.add(+c.start.toFixed(5)); pts.add(+(c.start + c.duration).toFixed(5)); }
  return [...pts].sort((a, b) => a - b);
}

export function jumpEdit(dir: 1 | -1) {
  const s = useStore.getState();
  const pts = editPoints();
  const t = s.playhead;
  const target = dir > 0 ? pts.find((x) => x > t + 1e-4) : [...pts].reverse().find((x) => x < t - 1e-4);
  if (target != null) useStore.setState({ playhead: target, playing: false });
}

export default function Viewer({ showTransport = true, title, allowSource = false, windowHandles = false }: { showTransport?: boolean; title?: string; allowSource?: boolean; windowHandles?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const p = useStore((s) => s.project);
  const playing = useStore((s) => s.playing);
  const loop = useStore((s) => s.loop);
  const previewScale = useStore((s) => s.previewScale);
  const useProxies = useStore((s) => s.useProxies);
  const [guides, setGuides] = useState(false);
  const [showHandles, setShowHandles] = useState(true);
  const [size, setSize] = useState({ w: 640, h: 360 });
  const mode = useStore((s) => (allowSource ? s.viewerMode : 'timeline'));
  const srcMedia = useStore((s) => s.project.media.find((m) => m.id === s.sourceMediaId));
  const split = useStore((s) => s.compareSplit);

  useLayoutEffect(() => {
    const engine = getEngine();
    if (!engine || !host.current) return;
    host.current.appendChild(engine.canvas);
    engine.requestDraw();
  }, [mode]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      const aw = el.clientWidth - 16, ah = el.clientHeight - 16 - (mode === 'source' ? 92 : 0);
      const ar = mode === 'source' && srcMedia?.width ? srcMedia.width / srcMedia.height : p.width / p.height;
      let w = aw, h = aw / ar;
      if (h > ah) { h = ah; w = ah * ar; }
      setSize({ w: Math.max(10, Math.floor(w)), h: Math.max(10, Math.floor(h)) });
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();
    return () => ro.disconnect();
  }, [p.width, p.height, mode, srcMedia?.width, srcMedia?.height]);

  return (
    <div className="viewer">
      <div className="viewer-head">
        {allowSource && (
          <div className="viewer-mode">
            <button className={mode === 'source' ? 'active' : ''} onClick={() => useStore.setState({ viewerMode: 'source', playing: false })} title="Source viewer: preview and mark media before editing it in">Source</button>
            <button className={mode === 'timeline' ? 'active' : ''} onClick={() => useStore.setState({ viewerMode: 'timeline' })} title="Timeline viewer">Timeline</button>
          </div>
        )}
        <span className="viewer-title">{mode === 'source' ? srcMedia?.name ?? 'Source' : title ?? `${p.name} – ${p.activeTimelineName || 'Timeline 1'}`}</span>
        <span className="viewer-info">{mode === 'source' ? (srcMedia?.width ? `${srcMedia.width}×${srcMedia.height}` : '') : `${p.width}×${p.height} · ${p.fps} fps`}</span>
        <div className="viewer-opts">
          <select value={previewScale} onChange={(e) => useStore.setState({ previewScale: +e.target.value })} title="Preview quality">
            <option value={1}>Full res</option>
            <option value={0.5}>Half res</option>
            <option value={0.25}>Quarter res</option>
          </select>
          <button className={`small-btn ${useProxies ? 'active' : ''}`} onClick={() => useStore.setState({ useProxies: !useProxies })}
            title={`Use optimized media / proxies for playback: ${useProxies ? 'ON' : 'OFF'}\nOn: plays the lighter H.264 copies (smoother on 4K, HEVC, ProRes).\nOff: plays the original files (formats the preview can't decode still use their proxy).\nExport always renders from the original files.`}>Proxy</button>
          {allowSource && <IconButton icon="fit" title="On-screen transform handles" active={showHandles} onClick={() => setShowHandles(!showHandles)} />}
          {windowHandles && <button className={`small-btn ${split != null ? 'active' : ''}`} title="Before / after split: left of the line is ungraded (drag the line to move it)" onClick={() => useStore.setState({ compareSplit: split == null ? 0.5 : null })}>Split</button>}
          {mode === 'timeline' && <button className="small-btn" title="Export the current frame as a PNG image (full resolution)" onClick={() => exportStill()}>Export still</button>}
          <IconButton icon="grid" title="Safe area guides" active={guides} onClick={() => setGuides(!guides)} />
        </div>
      </div>
      <div className="viewer-box" ref={box}>
        {mode === 'source' ? (
          <SourceViewer width={size.w} height={size.h} />
        ) : (
          <div className="viewer-canvas" ref={host} style={{ width: size.w, height: size.h }}>
            {allowSource && showHandles && <TransformOverlay width={size.w} height={size.h} />}
            {windowHandles && <WindowOverlay width={size.w} height={size.h} />}
            {windowHandles && split != null && <SplitLine width={size.w} split={split} />}
            {guides && <div className="safe-guides"><div className="safe-action" /><div className="safe-title" /><div className="thirds" /></div>}
          </div>
        )}
      </div>
      {showTransport && mode === 'timeline' && <Transport playing={playing} loop={loop} />}
    </div>
  );
}

function Transport({ playing, loop }: { playing: boolean; loop: boolean }) {
  const t = useStore((s) => s.playhead);
  const fps = useStore((s) => s.project.fps);
  const dur = useStore((s) => projectDuration(s.project));
  const shuttle = useStore((s) => s.shuttle);
  const [fpsShown, setFpsShown] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setFpsShown(getEngine()?.fpsCounter.fps ?? 0), 500);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="transport">
      <div className="tc-small">{formatTC(t, fps)}</div>
      <div className="transport-buttons">
        <IconButton icon="prev" title="Go to start (Home)" onClick={() => useStore.setState({ playhead: 0, playing: false })} />
        <IconButton icon="stepBack" title="Previous edit (Up)" onClick={() => jumpEdit(-1)} />
        <IconButton icon="stepBack" title="Back one frame (Left)" size={12} onClick={() => stepFrames(-1)} />
        <button className="play-btn" title="Play / Pause (Space)" onClick={() => useStore.getState().togglePlay()}>
          <Icon name={playing ? 'pause' : 'play'} size={20} />
        </button>
        <IconButton icon="stepFwd" title="Forward one frame (Right)" size={12} onClick={() => stepFrames(1)} />
        <IconButton icon="stepFwd" title="Next edit (Down)" onClick={() => jumpEdit(1)} />
        <IconButton icon="next" title="Go to end (End)" onClick={() => useStore.setState({ playhead: dur, playing: false })} />
        <IconButton icon="loop" title="Loop playback" active={loop} onClick={() => useStore.setState({ loop: !loop })} />
      </div>
      <div className="tc-small dim">
        {playing && shuttle !== 1 ? `${shuttle}× · ` : ''}{playing ? `${fpsShown.toFixed(0)} fps · ` : ''}{formatTC(dur, fps)}
      </div>
    </div>
  );
}

/** Draggable before/after divider for the Color page viewer. */
function SplitLine({ width, split }: { width: number; split: number }) {
  const onDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const left = el.parentElement!.getBoundingClientRect().left;
    const move = (ev: PointerEvent) => useStore.setState({ compareSplit: Math.max(0, Math.min(1, (ev.clientX - left) / width)) });
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };
  return (
    <div className="split-line" style={{ left: split * width }} onPointerDown={onDown}>
      <span className="split-tag l">Before</span><span className="split-tag r">After</span>
    </div>
  );
}
