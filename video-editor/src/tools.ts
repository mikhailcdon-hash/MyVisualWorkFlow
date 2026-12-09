// Clip tools that need the main process (e.g. grabbing a still frame).
import { useStore } from './store';
import { api } from './api';
import { formatTC, sourceTime, srcDurationOf } from './model';
import { renderStill } from './engine/exporter';
import { withLinked } from './store';

/** Insert a 2-second freeze frame of `clipId` at timeline time t (pushes later clips right). */
export async function freezeFrame(clipId: string, t: number) {
  const s = useStore.getState();
  const c = s.project.clips.find((x) => x.id === clipId);
  const m = c && s.project.media.find((x) => x.id === c.mediaId);
  if (!c || !m || m.kind !== 'video') { s.toast('Select a video clip and put the playhead over it'); return; }
  if (t < c.start || t >= c.start + c.duration) t = c.start;
  try {
    const png = await api.grabFrame(m.path, sourceTime(c, t));
    await s.importPaths([png]);
    const still = useStore.getState().project.media.find((x) => x.path === png);
    if (!still) return;
    useStore.getState().addMediaToTimeline(still.id, { trackId: c.trackId, time: t, srcIn: 0, srcOut: 2, insert: true });
    s.toast('Freeze frame added (2s)', 'success');
  } catch (e: any) {
    s.toast(`Freeze frame failed: ${e.message || e}`, 'error');
  }
}

/** Reverse a clip (and its linked audio): renders the used source range backwards
 *  into a new file, then points the clip(s) at it. Works in preview and export. */
export async function reverseClip(clipId: string) {
  const s = useStore.getState();
  const c = s.project.clips.find((x) => x.id === clipId);
  const m = c && s.project.media.find((x) => x.id === c.mediaId);
  if (!c || !m || m.kind !== 'video') { s.toast('Reverse works on video clips'); return; }
  const srcDur = srcDurationOf(c);
  s.toast(`Reversing ${c.name}…`);
  try {
    const out = await api.reverseRange(m.path, c.in, srcDur, !!m.audioCodec);
    await useStore.getState().importPaths([out]);
    const rev = useStore.getState().project.media.find((x) => x.path === out);
    if (!rev) throw new Error('could not import the reversed file');
    const ids = new Set(withLinked(useStore.getState().project, [clipId]));
    useStore.getState().commit((p) => ({
      ...p,
      clips: p.clips.map((x) => (ids.has(x.id) && x.mediaId === m.id ? { ...x, mediaId: rev.id, in: 0, name: x.name.endsWith(' (reversed)') ? x.name.replace(/ \(reversed\)$/, '') : `${x.name} (reversed)` } : x)),
    }));
    useStore.getState().toast('Clip reversed', 'success');
  } catch (e: any) {
    useStore.getState().toast(`Reverse failed: ${e.message || e}`, 'error');
  }
}

/** Stabilize a shaky clip (and its linked audio): two-pass vid.stab render of the used range. */
export async function stabilizeClip(clipId: string, strength = 0.5) {
  const s = useStore.getState();
  const c = s.project.clips.find((x) => x.id === clipId);
  const m = c && s.project.media.find((x) => x.id === c.mediaId);
  if (!c || !m || m.kind !== 'video') { s.toast('Stabilize works on video clips'); return; }
  s.toast(`Stabilizing ${c.name}… (this analyses every frame, so it can take a while)`);
  try {
    const out = await api.stabilizeRange(m.path, c.in, srcDurationOf(c), !!m.audioCodec, strength);
    await useStore.getState().importPaths([out]);
    const st = useStore.getState().project.media.find((x) => x.path === out);
    if (!st) throw new Error('could not import the stabilized file');
    const ids = new Set(withLinked(useStore.getState().project, [clipId]));
    useStore.getState().commit((p) => ({
      ...p,
      clips: p.clips.map((x) => (ids.has(x.id) && x.mediaId === m.id ? { ...x, mediaId: st.id, in: 0, name: /\(stabilized\)$/.test(x.name) ? x.name : `${x.name} (stabilized)` } : x)),
    }));
    useStore.getState().toast('Clip stabilized', 'success');
  } catch (e: any) {
    useStore.getState().toast(`Stabilize failed: ${e.message || e}`, 'error');
  }
}

/** Save the current program frame as a PNG at full project resolution.
 *  `outPath` skips the save dialog (used by tests). Returns the written path. */
export async function exportStill(outPath?: string): Promise<string | null> {
  const s = useStore.getState();
  const path = outPath ?? (await api.saveExportDialog(`${s.project.name.replace(/[^\w\- ]+/g, '') || 'Still'}_${formatTC(s.playhead, s.project.fps).replace(/:/g, '-')}.png`, 'png'));
  if (!path) return null;
  try {
    const blob = await renderStill(s.project, s.playhead);
    await api.writeBytes(path, new Uint8Array(await blob.arrayBuffer()));
    if (!outPath) s.toast('Still exported', 'success');
    return path;
  } catch (e: any) {
    s.toast(`Export still failed: ${e.message || e}`, 'error');
    return null;
  }
}
