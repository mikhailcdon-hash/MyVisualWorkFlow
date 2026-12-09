// Saving / opening projects and autosave.
import { useStore } from './store';
import { api } from './api';
import type { Project } from './types';
import { parseCube, registerLut } from './engine/lut';
import { newProject } from './model';

export function serialize(p: Project) {
  const clean: Project = {
    ...p,
    media: p.media.map((m) => ({ ...m, status: m.status === 'loading' || m.status === 'proxy' ? 'ready' : m.status, progress: undefined })),
  };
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
  delete (p as any).app;
  return p;
}

async function loadLuts(p: Project) {
  for (const l of p.luts) {
    if (!l.path) continue;
    try { registerLut(l.id, parseCube(await api.readText(l.path))); } catch { /* LUT file moved */ }
  }
}

export async function saveProject(saveAs = false) {
  const s = useStore.getState();
  try {
    const path = await api.saveProject(serialize(s.project), saveAs ? null : s.filePath);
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

export async function openProject() {
  const s = useStore.getState();
  if (s.dirty && !window.confirm('Discard unsaved changes to the current project?')) return;
  try {
    const r = await api.openProject();
    if (!r) return;
    const p = deserialize(r.json);
    await loadLuts(p);
    s.loadProject(p, r.path);
    s.toast(`Opened ${r.path.split(/[\\/]/).pop()}`);
  } catch (e: any) {
    s.toast(`Could not open project: ${e.message || e}`, 'error');
  }
}

export function newProjectCmd() {
  const s = useStore.getState();
  if (s.dirty && !window.confirm('Discard unsaved changes to the current project?')) return;
  s.newProject();
}

export async function restoreAutosave() {
  try {
    const json = await api.loadAutosave();
    if (!json) return;
    const p = deserialize(json);
    if (!p.clips.length && !p.media.length) return;
    await loadLuts(p);
    useStore.getState().loadProject(p, null);
    useStore.setState({ dirty: true });
    useStore.getState().toast('Restored your last session (autosave). Save it with ⌘S.');
  } catch { /* ignore broken autosave */ }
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
