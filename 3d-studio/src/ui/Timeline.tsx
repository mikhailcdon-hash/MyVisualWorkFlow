// Timeline: frame scrubber, play/pause, keyframes for the selected objects,
// auto-keying, and video recording (animation or turntable) to WebM.
import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { useApp, commitHooks, setDocSilently, live } from '../core/store';
import * as Ops from '../core/ops';
import { insertKey, deleteKey, clearKeys, moveKey, poseAt, autoKeyDoc, isAnimated } from '../core/anim';
import { Icon } from './icons';
import { NumberField } from './widgets';
import { engine } from './actions';
import { saveFile } from '../io/platform';

/** Jump to a frame and pose animated objects. */
export function goToFrame(f: number) {
  const s = useApp.getState();
  const frame = Math.max(0, Math.min(s.doc.settings.frameEnd, Math.round(f)));
  useApp.setState({ frame });
  setDocSilently(poseAt(useApp.getState().doc, frame));
}

// auto-key: transform edits on animated objects become keys at the current frame
const AUTO_LABELS = new Set(['Move', 'Rotate', 'Scale', 'Transform', 'Nudge', 'Drop to workplane', 'Align']);
commitHooks.push((label) => {
  const s = useApp.getState();
  if (!s.autoKey || !AUTO_LABELS.has(label)) return;
  const d = autoKeyDoc(s.doc, s.selected, s.frame);
  if (d) s.replaceTop(d);
});

// after undo/redo, re-pose animated objects at the current frame
let lastH = -1, lastLen = 0;
useApp.subscribe((s) => {
  if (s.hIndex === lastH && s.history.length === lastLen) return;
  const undoRedo = s.hIndex < lastH || (s.hIndex > lastH && s.history.length === lastLen);
  lastH = s.hIndex; lastLen = s.history.length;
  if (!undoRedo) return;
  if (s.frame === 0 && !Object.values(s.doc.objects).some(isAnimated)) return;
  const posed = poseAt(s.doc, s.frame);
  if (posed !== s.doc) queueMicrotask(() => setDocSilently(poseAt(useApp.getState().doc, useApp.getState().frame)));
});

export function Timeline() {
  const open = useApp((s) => s.timelineOpen);
  const frame = useApp((s) => s.frame);
  const playing = useApp((s) => s.playing);
  const autoKey = useApp((s) => s.autoKey);
  const settings = useApp((s) => s.doc.settings);
  const doc = useApp((s) => s.doc);
  const selected = useApp((s) => s.selected);
  const set = useApp((s) => s.set);
  const track = useRef<HTMLDivElement>(null);
  const [dragKey, setDragKey] = useState<{ from: number; to: number } | null>(null);

  // playback loop
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    let acc = useApp.getState().frame;
    const tick = (now: number) => {
      const s = useApp.getState();
      acc += ((now - last) / 1000) * s.doc.settings.fps;
      last = now;
      if (acc > s.doc.settings.frameEnd) acc = 0;
      if (Math.floor(acc) !== s.frame) goToFrame(Math.floor(acc));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const end = settings.frameEnd;
  const keyFrames = new Map<number, number>();
  for (const id of selected) for (const k of doc.objects[id]?.keys ?? []) keyFrames.set(k.frame, (keyFrames.get(k.frame) ?? 0) + 1);
  const anyAnimated = Object.values(doc.objects).some(isAnimated);
  const frameAt = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    return Math.round(((clientX - r.left) / r.width) * end);
  };
  const onTrackDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    goToFrame(frameAt(e.clientX));
  };
  const onTrackMove = (e: React.PointerEvent) => {
    if (dragKey) { setDragKey({ ...dragKey, to: Math.max(0, Math.min(end, frameAt(e.clientX))) }); return; }
    if (e.buttons & 1) goToFrame(frameAt(e.clientX));
  };
  const onTrackUp = () => {
    if (dragKey) {
      useApp.getState().runOp(moveKey, { ids: selected, from: dragKey.from, to: dragKey.to });
      setDragKey(null);
      goToFrame(dragKey.to);
    }
  };
  if (!open) return null;
  const ticks: number[] = [];
  const step = end <= 60 ? 5 : end <= 240 ? 10 : end <= 600 ? 50 : 100;
  for (let f = 0; f <= end; f += step) ticks.push(f);
  const hasKeyHere = keyFrames.has(frame);
  return (
    <div className="timeline">
      <div className="tl-controls">
        <button title="Go to start" onClick={() => goToFrame(0)}>⏮</button>
        <button className="play" title="Play / pause (Space)" onClick={() => set({ playing: !playing })}>{playing ? <Icon.pause /> : <Icon.play />}</button>
        <button title="Go to end" onClick={() => goToFrame(end)}>⏭</button>
        <div className="tl-frame"><NumberField value={frame} integer min={0} max={end} onChange={(v) => goToFrame(v)} /></div>
        <button className={`key-btn ${hasKeyHere ? 'on' : ''}`} disabled={!selected.length}
          title="Insert keyframe for the selected objects (K)"
          onClick={() => useApp.getState().runOp(insertKey, { ids: selected, frame })}><Icon.key /> Key</button>
        <button disabled={!hasKeyHere} title="Delete keyframe at this frame (Alt+K)" onClick={() => useApp.getState().runOp(deleteKey, { ids: selected, frame })}>✕</button>
        <label className="check-line small" title="Moving an animated object records a key automatically"><input type="checkbox" checked={autoKey} onChange={(e) => set({ autoKey: e.target.checked })} /> Auto-key</label>
      </div>
      <div className="tl-track" ref={track} onPointerDown={onTrackDown} onPointerMove={onTrackMove} onPointerUp={onTrackUp}>
        {ticks.map((f) => <div key={f} className="tl-tick" style={{ left: `${(f / end) * 100}%` }}>{f < end * 0.96 && <span>{f}</span>}</div>)}
        {[...keyFrames.keys()].map((f) => (
          <div key={f} className={`tl-key ${f === frame ? 'cur' : ''}`} style={{ left: `${((dragKey?.from === f ? dragKey.to : f) / end) * 100}%` }}
            title={`Keyframe ${f} (drag to move)`}
            onPointerDown={(e) => { e.stopPropagation(); (e.currentTarget.parentElement as HTMLElement).setPointerCapture(e.pointerId); setDragKey({ from: f, to: f }); }} />
        ))}
        <div className="tl-head" style={{ left: `${(frame / end) * 100}%` }} />
      </div>
      <div className="tl-right">
        <span className="muted">End</span>
        <div className="tl-num"><NumberField value={end} integer min={1} max={100000} onChange={(v, ph) => live(ph, Ops.patchSettings, { patch: { frameEnd: v } })} /></div>
        <span className="muted">FPS</span>
        <div className="tl-num"><NumberField value={settings.fps} integer min={1} max={120} onChange={(v, ph) => live(ph, Ops.patchSettings, { patch: { fps: v } })} /></div>
        {anyAnimated && selected.length > 0 && <button title="Remove all keys of the selected objects" onClick={() => useApp.getState().runOp(clearKeys, { ids: selected })}>Clear</button>}
        <button title="Record a video of the animation or a turntable" onClick={() => set({ dialog: 'video' })}>● Video</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ video

export async function recordVideo(kind: 'animation' | 'turntable', seconds: number, width: number) {
  if (!engine) return;
  const s = useApp.getState();
  const fps = s.doc.settings.fps;
  const canvas = engine.canvas;
  const stream = (canvas as any).captureStream(fps) as MediaStream;
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => (window as any).MediaRecorder?.isTypeSupported(m));
  if (!mime) { alert('Video recording is not supported here.'); return; }
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: Math.round(width * 9000) });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const prevSel = s.selected, prevTool = s.tool, prevFrame = s.frame;
  s.set({ selected: [], tool: 'select', playing: false });
  const rig = engine.mainRig;
  const startPos = rig.persp.position.clone();
  rec.start();
  const frames = kind === 'animation' ? s.doc.settings.frameEnd + 1 : Math.max(1, Math.round(seconds * fps));
  for (let i = 0; i < frames; i++) {
    if (kind === 'animation') goToFrame(i);
    else {
      const a = (i / frames) * Math.PI * 2;
      const off = startPos.clone().sub(rig.target);
      off.applyAxisAngle(new THREE.Vector3(0, 0, 1), a);
      rig.persp.position.copy(rig.target).add(off);
      rig.sync();
    }
    engine.invalidate();
    await new Promise((r) => setTimeout(r, 1000 / fps));
  }
  rec.stop();
  await new Promise((r) => (rec.onstop = r));
  rig.persp.position.copy(startPos); rig.sync(); engine.invalidate();
  s.set({ selected: prevSel, tool: prevTool });
  goToFrame(prevFrame);
  const blob = new Blob(chunks, { type: 'video/webm' });
  const data = new Uint8Array(await blob.arrayBuffer());
  const p = await saveFile(kind === 'animation' ? 'animation.webm' : 'turntable.webm', data, [{ name: 'WebM video', extensions: ['webm'] }]);
  if (p) useApp.getState().toast('Video saved');
}
