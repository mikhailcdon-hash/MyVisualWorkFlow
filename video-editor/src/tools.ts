// Clip tools that need the main process (e.g. grabbing a still frame).
import { useStore } from './store';
import { api } from './api';
import { formatTC, hasSpeedRamp, removeTimeRanges, sceneCutTimes, silenceRanges, sourceTime, splitClipsAt, srcDurationOf, uid } from './model';
import { renderStill } from './engine/exporter';
import { withLinked } from './store';
import { useJobs } from './jobs';
import type { Clip, Project } from './types';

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

// ---------- smart edit tools ----------

/** Runs an FFmpeg analysis in the main process, showing its progress in the timeline toolbar. */
async function analyse<T>(label: string, run: (jobId: string) => Promise<T>): Promise<T> {
  const id = uid();
  useJobs.setState({ job: { id, label, progress: 0 } });
  const off = api.on('media:analyze-progress', (jobId: string, f: number) => {
    if (jobId === id) useJobs.setState((s) => (s.job?.id === id ? { job: { ...s.job, progress: f } } : s));
  });
  try {
    return await run(id);
  } finally {
    off();
    useJobs.setState((s) => (s.job?.id === id ? { job: null } : s));
  }
}

const lockedTracks = (p: Project) => new Set(p.tracks.filter((t) => t.locked).map((t) => t.id));

/** Scene cut detection works on (constant-speed) video clips. */
export function canDetectScenes(p: Project, c: Clip): boolean {
  const m = c.kind === 'media' ? p.media.find((x) => x.id === c.mediaId) : undefined;
  return !!m && m.kind === 'video' && !hasSpeedRamp(c);
}

/**
 * Split a video clip (and its linked audio) at every shot change inside its range.
 * `threshold` is FFmpeg's scene score (0..1, higher = only hard cuts).
 */
export async function detectSceneCuts(clipId: string, threshold = 0.3) {
  const s = useStore.getState();
  const c = s.project.clips.find((x) => x.id === clipId);
  const m = c && s.project.media.find((x) => x.id === c.mediaId);
  if (!c || !m || c.kind !== 'media' || m.kind !== 'video') { s.toast('Scene cut detection works on video clips'); return; }
  if (hasSpeedRamp(c)) { s.toast('Scene cut detection doesn\'t work on speed-ramped clips'); return; }
  if (m.status === 'missing') { s.toast(`${m.name} is missing`, 'error'); return; }
  if (lockedTracks(s.project).has(c.trackId)) { s.toast('The clip is on a locked track'); return; }
  const srcIn = c.in;
  try {
    const offsets = await analyse(`Detecting scene cuts in ${c.name}`, (id) => api.detectScenes(id, m.path, srcIn, srcDurationOf(c), threshold));
    const st = useStore.getState();
    const cur = st.project.clips.find((x) => x.id === clipId);
    if (!cur) return; // deleted while analysing
    const times = sceneCutTimes(cur, offsets.map((o) => srcIn + o), st.project.fps);
    if (!times.length) { st.toast(`No scene cuts found in ${cur.name}`); return; }
    const locked = lockedTracks(st.project);
    const ids = withLinked(st.project, [clipId]).filter((id) => !locked.has(st.project.clips.find((x) => x.id === id)!.trackId));
    st.commit((p) => ({ ...p, clips: splitClipsAt(p.clips, ids, times) }));
    st.toast(`Found ${times.length} scene cut${times.length === 1 ? '' : 's'}: ${cur.name} split into ${times.length + 1} clips`, 'success');
  } catch (e: any) {
    useStore.getState().toast(`Scene cut detection failed: ${e.message || e}`, 'error');
  }
}

/** The audio clip whose silences "Remove silences" analyses for `c`: itself on an audio track, else its linked audio. */
export function silenceSource(p: Project, c: Clip): Clip | null {
  const isAudioTrack = (x: Clip) => p.tracks.find((t) => t.id === x.trackId)?.kind === 'audio';
  const a = isAudioTrack(c) ? c : p.clips.find((x) => x.id !== c.id && !!c.linkId && x.linkId === c.linkId && isAudioTrack(x));
  if (!a || a.kind !== 'media' || hasSpeedRamp(a)) return null;
  const m = p.media.find((x) => x.id === a.mediaId);
  return m && (m.kind === 'audio' || m.hasAudio) ? a : null;
}

/**
 * Remove silences: find the quiet parts of a clip's audio (below `noiseDb` for at
 * least `minDur` s) and ripple-delete them from every unlocked track, keeping
 * `pad` s of air around the sound. One undo step.
 */
export async function removeSilences(clipId: string, opts: { noiseDb?: number; minDur?: number; pad?: number } = {}) {
  const { noiseDb = -40, minDur = 0.5, pad = 0.1 } = opts;
  const s = useStore.getState();
  const c = s.project.clips.find((x) => x.id === clipId);
  const a = c && silenceSource(s.project, c);
  const m = a && s.project.media.find((x) => x.id === a.mediaId);
  if (!a || !m) { s.toast('Remove silences works on audio clips and video clips with linked audio (not on speed ramps)'); return; }
  if (m.status === 'missing') { s.toast(`${m.name} is missing`, 'error'); return; }
  const srcIn = a.in;
  try {
    const silences = await analyse(`Finding silences in ${a.name}`, (id) => api.detectSilence(id, m.path, srcIn, srcDurationOf(a), noiseDb, minDur));
    const st = useStore.getState();
    const cur = st.project.clips.find((x) => x.id === a.id);
    if (!cur) return;
    const ranges = silenceRanges(cur, silences, srcIn, st.project.fps, pad, minDur - 2 * pad);
    if (!ranges.length) { st.toast(`No silences found in ${cur.name}`); return; }
    const locked = lockedTracks(st.project);
    st.commit((p) => ({ ...p, clips: removeTimeRanges(p.clips, p.tracks.map((t) => t.id), ranges, locked) }));
    useStore.setState({ selection: [] });
    const total = ranges.reduce((n, r) => n + r.end - r.start, 0);
    st.toast(`Removed ${ranges.length} silence${ranges.length === 1 ? '' : 's'} (${total.toFixed(1)}s)${locked.size ? ' · locked tracks were not changed' : ''}`, 'success');
  } catch (e: any) {
    useStore.getState().toast(`Remove silences failed: ${e.message || e}`, 'error');
  }
}

