// Clip tools that need the main process (e.g. grabbing a still frame).
import { useStore } from './store';
import { api } from './api';
import { sourceTime } from './model';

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
