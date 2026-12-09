// App shell: top bar, the four pages (Edit, Color, Audio, Deliver) and global wiring.
import React, { useEffect, useState } from 'react';
import { useStore } from './store';
import { api } from './api';
import { PreviewEngine, setEngine, getEngine } from './engine/preview';
import { installShortcuts, SHORTCUTS } from './shortcuts';
import { newProjectCmd, openProject, restoreAutosave, saveProject, startAutosave } from './projectIO';
import LeftPanel, { importViaDialog } from './components/MediaPool';
import Viewer from './components/Viewer';
import Inspector from './components/Inspector';
import Timeline from './components/Timeline';
import ColorPage from './components/ColorPage';
import AudioPage from './components/AudioPage';
import DeliverPage from './components/DeliverPage';
import { Icon, IconButton } from './components/ui';
import type { Page } from './types';

// One engine (and canvas) for the whole app; pages move the canvas around.
if (!getEngine()) {
  const canvas = document.createElement('canvas');
  canvas.className = 'engine-canvas';
  try { setEngine(new PreviewEngine(canvas)); } catch (e) { console.error(e); }
}

export default function App() {
  const page = useStore((s) => s.page);
  const projName = useStore((s) => s.project.name);
  const dirty = useStore((s) => s.dirty);
  useEffect(() => { document.title = `${projName}${dirty ? ' •' : ''} – MyVideo`; }, [projName, dirty]);
  const showShortcuts = useStore((s) => s.showShortcuts);
  const [dropping, setDropping] = useState(false);

  useEffect(() => installShortcuts(api.available), []);
  useEffect(() => {
    restoreAutosave();
    const stop = startAutosave();
    const offs = [
      api.on('menu', (cmd: string) => {
        const s = useStore.getState();
        switch (cmd) {
          case 'new': newProjectCmd(); break;
          case 'open': openProject(); break;
          case 'save': saveProject(false); break;
          case 'saveAs': saveProject(true); break;
          case 'import': importViaDialog(); break;
          case 'deliver': s.set({ page: 'deliver' }); break;
          case 'undo': s.undo(); break;
          case 'redo': s.redo(); break;
          case 'shortcuts': s.set({ showShortcuts: true }); break;
          default: if (cmd.startsWith('page:')) s.set({ page: cmd.slice(5) as Page });
        }
      }),
      api.on('media:proxy-progress', (id: string, f: number) => {
        useStore.setState((st) => ({ project: { ...st.project, media: st.project.media.map((m) => (m.id === id ? { ...m, progress: f } : m)) } }));
      }),
      api.on('app:close-requested', async () => {
        const s = useStore.getState();
        if (s.dirty && s.project.clips.length) {
          const save = window.confirm('Save changes to your project before closing?\n\nOK = Save, Cancel = Close without saving (your work is also kept in autosave).');
          if (save && !(await saveProject(false))) return;
        }
        api.confirmClose();
      }),
    ];
    return () => { stop(); offs.forEach((o) => o()); };
  }, []);

  // Drop files from Finder anywhere on the window
  const onDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); }
  };
  const onDrop = (e: React.DragEvent) => {
    setDropping(false);
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
    if (paths.length) useStore.getState().importPaths(paths);
  };

  return (
    <div className="app" onDragOver={onDragOver} onDragLeave={(e) => { if (e.currentTarget === e.target) setDropping(false); }} onDrop={onDrop}>
      <TopBar />
      <div className="pages">
        {page === 'edit' && <EditPage />}
        {page === 'color' && <ColorPage />}
        {page === 'audio' && <AudioPage />}
        {page === 'deliver' && <DeliverPage />}
      </div>
      <PageTabs />
      {showShortcuts && <ShortcutsDialog />}
      <Toasts />
      {dropping && <div className="drop-overlay"><div>Drop to import media</div></div>}
    </div>
  );
}

function EditPage() {
  return (
    <div className="page edit-page">
      <div className="edit-top">
        <LeftPanel />
        <Viewer allowSource />
        <Inspector />
      </div>
      <div className="edit-timeline"><Timeline /></div>
    </div>
  );
}

function TopBar() {
  const name = useStore((s) => s.project.name);
  const dirty = useStore((s) => s.dirty);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const s = useStore.getState;
  return (
    <div className="topbar">
      <div className="brand"><span className="logo">▶</span> MyVideo</div>
      <div className="topbar-actions">
        <button className="tb-btn" onClick={newProjectCmd}>New</button>
        <button className="tb-btn" onClick={openProject}>Open</button>
        <button className="tb-btn" onClick={() => saveProject(false)}><Icon name="save" size={13} /> Save</button>
        <button className="tb-btn" onClick={importViaDialog}><Icon name="plus" size={13} /> Import</button>
        <IconButton icon="undo" title="Undo (⌘Z)" disabled={!canUndo} onClick={() => s().undo()} />
        <IconButton icon="redo" title="Redo (⇧⌘Z)" disabled={!canRedo} onClick={() => s().redo()} />
      </div>
      <div className="project-name">{name}{dirty ? ' •' : ''}</div>
      <div className="topbar-right">
        <button className="tb-btn" onClick={() => s().set({ showShortcuts: true })}>Shortcuts</button>
        <button className="tb-btn accent" onClick={() => s().set({ page: 'deliver' })}><Icon name="export" size={13} /> Export</button>
      </div>
    </div>
  );
}

function PageTabs() {
  const page = useStore((s) => s.page);
  const tabs: { id: Page; label: string; icon: string }[] = [
    { id: 'edit', label: 'Edit', icon: 'film' },
    { id: 'color', label: 'Color', icon: 'sparkle' },
    { id: 'audio', label: 'Audio', icon: 'music' },
    { id: 'deliver', label: 'Deliver', icon: 'export' },
  ];
  return (
    <div className="page-tabs">
      {tabs.map((t) => (
        <button key={t.id} className={page === t.id ? 'active' : ''} onClick={() => useStore.setState({ page: t.id })}>
          <Icon name={t.icon} size={18} />
          <span>{t.label}</span>
        </button>
      ))}
    </div>
  );
}

function ShortcutsDialog() {
  return (
    <div className="modal-backdrop" onClick={() => useStore.setState({ showShortcuts: false })}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Keyboard Shortcuts</h2>
        <table>
          <tbody>{SHORTCUTS.map(([k, d]) => <tr key={k}><td className="kbd">{k}</td><td>{d}</td></tr>)}</tbody>
        </table>
        <button className="small-btn" onClick={() => useStore.setState({ showShortcuts: false })}>Close</button>
      </div>
    </div>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts">
      {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}
    </div>
  );
}
