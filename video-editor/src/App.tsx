// App shell: top bar, the four pages (Edit, Color, Audio, Deliver) and global wiring.
import React, { useEffect, useState } from 'react';
import { useStore } from './store';
import { api } from './api';
import { PreviewEngine, setEngine, getEngine } from './engine/preview';
import { installShortcuts } from './shortcuts';
import { newProjectCmd, openProject, openRecentProject, restoreAutosave, saveProject, serialize, startAutosave } from './projectIO';
import LeftPanel, { importViaDialog } from './components/MediaPool';
import Viewer from './components/Viewer';
import Inspector from './components/Inspector';
import Timeline from './components/Timeline';
import ColorPage from './components/ColorPage';
import AudioPage from './components/AudioPage';
import DeliverPage from './components/DeliverPage';
import { Icon } from './components/ui';
import TopBar from './components/TopBar';
import Toasts from './components/Toasts';
import ShortcutsDialog from './components/ShortcutsDialog';
import Welcome, { openWelcome } from './components/Welcome';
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
  const tlName = useStore((s) => s.project.activeTimelineName);
  useEffect(() => { document.title = `${projName} – ${tlName || 'Timeline 1'}${dirty ? ' •' : ''} – MyVideo`; }, [projName, tlName, dirty]);
  const showShortcuts = useStore((s) => s.showShortcuts);
  const [dropping, setDropping] = useState(false);

  useEffect(() => installShortcuts(api.available), []);
  useEffect(() => {
    restoreAutosave().then((restored) => {
      // Like Resolve's Project Manager: offer new/open/recent on a fresh launch.
      // Never in the automated UI test, which drives the app right away.
      const s = useStore.getState();
      if (!restored && !api.testMode && !s.filePath && !s.project.clips.length && !s.project.media.length) openWelcome();
    });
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
          case 'projects': openWelcome(); break;
          default:
            if (cmd.startsWith('page:')) s.set({ page: cmd.slice(5) as Page });
            else if (cmd.startsWith('openRecent:')) openRecentProject(cmd.slice('openRecent:'.length));
        }
      }),
      api.on('media:proxy-progress', (id: string, f: number) => {
        useStore.setState((st) => ({ project: { ...st.project, media: st.project.media.map((m) => (m.id === id ? { ...m, progress: f } : m)) } }));
      }),
      api.on('app:close-requested', async () => {
        const s = useStore.getState();
        // keep the latest state in autosave first ("Close without saving" promises it is kept there)
        await api.autosave(serialize(s.project)).catch(() => {});
        if (s.dirty) {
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
      <Welcome />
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

function PageTabs() {
  const page = useStore((s) => s.page);
  const tabs: { id: Page; label: string; icon: string; key: string }[] = [
    { id: 'edit', label: 'Edit', icon: 'film', key: 'Shift+4' },
    { id: 'color', label: 'Color', icon: 'sparkle', key: 'Shift+5' },
    { id: 'audio', label: 'Audio', icon: 'music', key: 'Shift+6' },
    { id: 'deliver', label: 'Deliver', icon: 'export', key: 'Shift+8' },
  ];
  return (
    <div className="page-tabs">
      {tabs.map((t) => (
        <button key={t.id} className={page === t.id ? 'active' : ''} title={`${t.label} page (${t.key})`} onClick={() => useStore.setState({ page: t.id })}>
          <Icon name={t.icon} size={18} />
          <span>{t.label}</span>
        </button>
      ))}
    </div>
  );
}
