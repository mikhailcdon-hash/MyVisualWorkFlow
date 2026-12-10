// "Make social version": analyse the active timeline's visual clips for smart
// reframe (FFmpeg in the main process, progress in the timeline toolbar), then
// create the resized, reframed copy in one undo step (store.makeSocialVersion).
import { useStore } from './store';
import { useJobs } from './jobs';
import { api } from './api';
import { activeTimeline, uid } from './model';
import { reframeJobs, reframeKey, isReframeTarget, socialPreset } from './reframe';
import type { ReframeAnalysis, SocialPresetId, SocialStats } from './reframe';

/** Analyses by source range (media id + used range), kept for the session so 9:16 then 1:1 doesn't decode twice. */
const cache = new Map<string, ReframeAnalysis>();
let running = false;

/**
 * Create a social version (9:16, 1:1 or 4:5) of the active timeline with smart
 * reframe. Resolves to the stats of the new timeline, or null when nothing was
 * made (already running, or the timeline changed while analysing).
 */
export async function createSocialVersion(presetId: SocialPresetId): Promise<SocialStats | null> {
  const s = useStore.getState();
  const preset = socialPreset(presetId);
  if (running) { s.toast('A social version is already being made'); return null; }
  running = true;
  const startTimeline = activeTimeline(s.project).id;
  const jobs = reframeJobs(s.project).filter((j) => j.media.status !== 'missing' && j.media.status !== 'error');
  const todo = jobs.filter((j) => !cache.has(j.key));
  let failed = 0;
  try {
    if (api.available && todo.length) {
      const id = uid();
      let index = 0;
      const label = () => `Smart reframe ${preset.id}: ${todo[index]?.name ?? ''} (${Math.min(index + 1, todo.length)}/${todo.length})`;
      useJobs.setState({ job: { id, label: label(), progress: 0 } });
      const off = api.on('media:analyze-progress', (jobId: string, f: number) => {
        if (jobId === id) useJobs.setState((st) => (st.job?.id === id ? { job: { ...st.job, progress: (index + Math.min(1, f)) / todo.length } } : st));
      });
      try {
        for (; index < todo.length; index++) {
          const j = todo[index];
          useJobs.setState((st) => (st.job?.id === id ? { job: { id, label: label(), progress: index / todo.length } } : st));
          try {
            const r = await api.analyzeReframe(id, j.media.proxyPath || j.media.path, j.start, j.dur, { width: j.media.width, height: j.media.height, image: j.image });
            cache.set(j.key, r);
          } catch (e) {
            failed++;
            console.warn('smart reframe analysis failed', j.media.path, e);
          }
        }
      } finally {
        off();
        useJobs.setState((st) => (st.job?.id === id ? { job: null } : st));
      }
    }
    const st = useStore.getState();
    if (activeTimeline(st.project).id !== startTimeline) { st.toast('The timeline changed while analysing: social version not created', 'error'); return null; }
    // clips may have been edited meanwhile: look each current clip's range up again
    const p = st.project;
    const kind = new Map(p.tracks.map((t) => [t.id, t.kind]));
    const analyses = new Map<string, ReframeAnalysis>();
    for (const c of p.clips) {
      const m = p.media.find((x) => x.id === c.mediaId);
      if (!isReframeTarget(c, m, kind.get(c.trackId))) continue;
      const a = cache.get(reframeKey(c, m));
      if (a) analyses.set(c.id, a);
    }
    const stats = st.makeSocialVersion(presetId, analyses);
    if (!stats) return null;
    let msg = `Created “${stats.name}” (${stats.width}×${stats.height})`;
    if (stats.reframed) msg += `: ${stats.reframed} clip${stats.reframed === 1 ? '' : 's'} reframed${stats.tracking ? `, ${stats.tracking} following the subject` : ''}`;
    if (failed) msg += `; ${failed} could not be analysed and were centred`;
    else if (!api.available && jobs.length) msg += ' (centred: smart reframe needs the desktop app)';
    st.toast(msg, failed ? 'info' : 'success');
    return stats;
  } finally {
    running = false;
  }
}
