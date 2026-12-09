// Saving / opening projects and autosave.
import { useStore } from './store';
import { api } from './api';
import type { Project } from './types';
import { parseCube, registerLut } from './engine/lut';
import { newProject, sanitizeTimelines } from './model';
import { getEngine } from './engine/preview';

export function serialize(p: Project) {
  const clean: Project = {
    ...p,
    media: p.media.map((m) => ({ ...m, status: m.status === 'loading' || m.status === 'proxy' ? 'ready' : m.status, progress: undefined })),
  };
  delete clean.removedMedia; // undo bookkeeping only
  return JSON.stringify({ app: 'MyVideo', ...clean }, null, 1);
}

export function deserialize(json: string): Project {
  const raw = JSON.parse(json);
  if (!raw || !Array.isArray(raw.tracks) || !Array.isArray(raw.clips)) throw new Error('Not a MyVideo project file');
  const base = newProject();
  const p: Project = {
    ...base,
    ...raw,
    media: (raw.media || []).map((m: any) => ({ ...m, status: m.status === 'missing' || m.status === 'error' ? m.status : 'ready' })),
    luts: raw.luts || [],
    markers: raw.markers || [],
  };
  const timelines = sanitizeTimelines(raw.timelines);
  if (timelines) p.timelines = timelines; else delete p.timelines;
  delete (p as any).app;
  delete p.removedMedia;
  return p;
}

async function loadLuts(p: Project) {
  for (const l of p.luts) {
    if (!l.path) continue;
    try { registerLut(l.id, parseCube(await api.readText(l.path))); } catch { /* LUT file moved */ }
  }
}

/** ~240px JPEG of the current viewer frame for the recent-projects list (null when there's nothing to show). */
export function captureThumbnail(maxW = 240): string | null {
  try {
    const src = getEngine()?.canvas;
    if (!src || !src.width || !src.height || !useStore.getState().project.clips.length) return null;
    const w = Math.min(maxW, src.width);
    const h = Math.max(1, Math.round((w * src.height) / src.width));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(src, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.72);
  } catch {
    return null;
  }
}

export async function saveProject(saveAs = false) {
  const s = useStore.getState();
  try {
    const path = await api.saveProject(serialize(s.project), saveAs ? null : s.filePath, captureThumbnail());
    if (!path) return false;
    const name = path.split(/[\\/]/).pop()!.replace(/\.myvideo$/, '');
    useStore.setState((st) => ({ filePath: path, dirty: false, project: st.project.name === 'Untitled Project' ? { ...st.project, name } : st.project }));
    s.toast(`Saved ${path.split(/[\\/]/).pop()}`, 'success');
    return true;
  } catch (e: any) {
    s.toast(`Save failed: ${e.message || e}`, 'error');
    return false;
  }
}

const confirmDiscard = () => !useStore.getState().dirty || window.confirm('Discard unsaved changes to the current project?');

async function loadOpened(r: { path: string; json: string }) {
  const s = useStore.getState();
  const p = deserialize(r.json);
  await loadLuts(p);
  s.loadProject(p, r.path);
  s.toast(`Opened ${r.path.split(/[\\/]/).pop()}`, 'success');
}

/** Shows the Open dialog. Resolves true when a project was opened. */
export async function openProject(): Promise<boolean> {
  const s = useStore.getState();
  if (!confirmDiscard()) return false;
  try {
    const r = await api.openProject();
    if (!r) return false;
    await loadOpened(r);
    return true;
  } catch (e: any) {
    s.toast(`Could not open project: ${e.message || e}`, 'error');
    return false;
  }
}

/** Opens a project from the recent list. Resolves true when it was opened. */
export async function openRecentProject(path: string): Promise<boolean> {
  const s = useStore.getState();
  if (s.filePath === path && !s.dirty) return true; // already open
  if (!confirmDiscard()) return false;
  try {
    await loadOpened(await api.recentOpen(path));
    return true;
  } catch (e: any) {
    const msg = String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    s.toast(`Could not open project: ${msg}`, 'error');
    return false;
  }
}

/** Resolves true when a new project was started (false if the user kept the current one). */
export function newProjectCmd(settings?: { width: number; height: number; fps: number }): boolean {
  const s = useStore.getState();
  if (!confirmDiscard()) return false;
  if (settings) s.loadProject({ ...newProject(), width: settings.width, height: settings.height, fps: settings.fps }, null);
  else s.newProject();
  return true;
}

/** Resolves true when an autosaved session was restored. */
export async function restoreAutosave(): Promise<boolean> {
  try {
    const json = await api.loadAutosave();
    if (!json) return false;
    const p = deserialize(json);
    if (!p.clips.length && !p.media.length) return false;
    await loadLuts(p);
    useStore.getState().loadProject(p, null);
    useStore.setState({ dirty: true });
    const mod = /Mac/i.test(navigator.platform) ? '⌘S' : 'Ctrl+S';
    useStore.getState().toast(`Restored your last session (autosave). Save it with ${mod}.`);
    return true;
  } catch { /* ignore broken autosave */ }
  return false;
}

export function startAutosave() {
  let last: Project | null = null;
  const id = setInterval(() => {
    const p = useStore.getState().project;
    if (p === last) return;
    last = p;
    api.autosave(serialize(p)).catch(() => {});
  }, 20000);
  return () => clearInterval(id);
}
