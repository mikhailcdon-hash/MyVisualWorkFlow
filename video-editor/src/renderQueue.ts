// Render queue: add several exports (different formats, ranges or versions of
// the edit) and render them one after another. Each job keeps a snapshot of
// the project from the moment it was added, like a "render job" in Resolve.
import { create } from 'zustand';
import type { Project } from './types';
import { exportProject, type ExportOptions, type ExportProgress } from './engine/exporter';
import { useStore } from './store';
import { api } from './api';

export type JobStatus = 'queued' | 'rendering' | 'done' | 'failed' | 'cancelled';
export interface RenderJob {
  id: string;
  name: string;
  summary: string;
  opts: ExportOptions;
  project: Project;
  status: JobStatus;
  progress?: ExportProgress;
  message?: string;
}

interface QueueState {
  jobs: RenderJob[];
  running: boolean;
  add: (job: Omit<RenderJob, 'id' | 'status'>) => void;
  remove: (id: string) => void;
  clearFinished: () => void;
  update: (id: string, patch: Partial<RenderJob>) => void;
}

export const useQueue = create<QueueState>((set) => ({
  jobs: [],
  running: false,
  add: (job) => set((s) => ({ jobs: [...s.jobs, { ...job, id: Math.random().toString(36).slice(2, 10), status: 'queued' }] })),
  remove: (id) => set((s) => ({ jobs: s.jobs.filter((j) => j.id !== id || j.status === 'rendering') })),
  clearFinished: () => set((s) => ({ jobs: s.jobs.filter((j) => j.status === 'queued' || j.status === 'rendering') })),
  update: (id, patch) => set((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)) })),
}));

let signal: { cancelled: boolean } | null = null;

export function cancelCurrent() {
  if (!signal) return;
  signal.cancelled = true;
  // kill the encoder right away, so a frame write waiting on ffmpeg (or an audio-only mix) stops too
  api.exportCancel().catch(() => {});
}

/** Render every queued job in order. Returns when the queue is empty or stopped. */
export async function runQueue() {
  const q = useQueue.getState();
  if (q.running) return;
  useQueue.setState({ running: true });
  useStore.setState({ playing: false });
  let done = 0, failed = 0;
  try {
    for (;;) {
      const job = useQueue.getState().jobs.find((j) => j.status === 'queued');
      if (!job) break;
      signal = { cancelled: false };
      const t0 = performance.now();
      useQueue.getState().update(job.id, { status: 'rendering', progress: { frame: 0, total: 1, fps: 0, eta: 0 }, message: undefined });
      try {
        await exportProject(job.project, job.opts, (pr) => useQueue.getState().update(job.id, { progress: pr }), signal);
        useQueue.getState().update(job.id, { status: 'done', message: `Done in ${((performance.now() - t0) / 1000).toFixed(1)}s` });
        done++;
      } catch (e: any) {
        const cancelled = signal.cancelled;
        useQueue.getState().update(job.id, { status: cancelled ? 'cancelled' : 'failed', message: cancelled ? 'Cancelled' : String(e?.message || e) });
        if (!cancelled) failed++;
        if (cancelled) break; // cancel stops the whole queue
      }
    }
  } finally {
    signal = null;
    useQueue.setState({ running: false });
  }
  if (done || failed) useStore.getState().toast(failed ? `Render queue: ${done} done, ${failed} failed` : `Render queue finished (${done} job${done === 1 ? '' : 's'})`, failed ? 'error' : 'success');
}
