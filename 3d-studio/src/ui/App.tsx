// Main window layout.
import * as Ops from '../core/ops';
import React, { useEffect, useRef } from 'react';
import { Engine } from '../viewport/engine';
import { useApp } from '../core/store';
import { TopBar } from './TopBar';
import { Timeline } from './Timeline';
import { Toolbar, Library, Outliner, AdjustPanel, NavWidget, StatusBar, SculptBar, SectionBar, HeatLegend } from './Panels';
import { Properties } from './Properties';
import { Dialogs } from './Dialogs';
import { handleKey } from './shortcuts';
import * as A from './actions';
import { desktop } from '../io/platform';
import { seedWelcomeScene } from './welcome';

export function App() {
  const vpRef = useRef<HTMLDivElement>(null);
  const libraryOpen = useApp((s) => s.libraryOpen);
  useEffect(() => {
    const engine = new Engine(vpRef.current!);
    A.setEngine(engine);
    import('../io/formats').then((formats) => { (window as any).__facet = { engine, store: useApp, formats, ops: Ops, actions: A }; });
    (window as any).__facet = { engine, store: useApp, ops: Ops, actions: A };
    seedWelcomeScene();
    window.addEventListener('keydown', handleKey);
    // files dropped onto the window are imported
    const onDragOver = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    const onDrop = async (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      for (const f of [...e.dataTransfer.files]) {
        if (f.name.toLowerCase().endsWith('.facet')) {
          const { parseProject } = await import('../io/formats');
          useApp.getState().loadDoc(parseProject(await f.text()), null);
        } else await A.importData(f.name, await f.arrayBuffer());
      }
    };
    // copy / cut / paste of objects (the Electron Edit menu sends these as clipboard events)
    const isField = (t: EventTarget | null) => !!t && ['INPUT', 'TEXTAREA', 'SELECT'].includes((t as HTMLElement).tagName);
    const onCopy = (e: ClipboardEvent) => { if (isField(e.target) || useApp.getState().mode !== 'object' || !useApp.getState().selected.length) return; e.preventDefault(); A.copySelection(e.type === 'cut'); };
    const onPaste = (e: ClipboardEvent) => { if (isField(e.target) || useApp.getState().mode !== 'object') return; e.preventDefault(); A.paste(); };
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('paste', onPaste);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    desktop?.onMenu((cmd) => {
      const s = useApp.getState();
      const map: Record<string, () => void> = {
        new: A.newProject, open: A.openProject, save: () => A.saveProject(false), saveAs: () => A.saveProject(true),
        import: A.importModels, export: () => s.set({ dialog: 'export' }), snapshot: A.saveSnapshot,
        undo: A.undo, redo: A.redo, duplicate: A.duplicate, selectAll: A.selectAll,
        quad: () => s.set({ layout: s.layout === 'quad' ? 'single' : 'quad' }), frame: () => engine.frameSelection(),
        shortcuts: () => s.set({ dialog: 'shortcuts' }), about: () => s.set({ dialog: 'about' }), settings: () => s.set({ rightTab: 'scene' }),
        requestClose: () => {
          if (!useApp.getState().dirty || confirm('You have unsaved changes. Quit anyway?')) (window as any).facet.confirmClose();
        },
      };
      map[cmd]?.();
    });
    const beforeUnload = (e: BeforeUnloadEvent) => { if (!desktop && useApp.getState().dirty) { e.preventDefault(); } };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
      document.removeEventListener('paste', onPaste);
      window.removeEventListener('beforeunload', beforeUnload);
      engine.dispose();
      A.setEngine(null);
    };
  }, []);
  return (
    <div className="app">
      <TopBar />
      <div className="main">
        <Toolbar />
        {libraryOpen && <Library />}
        <div className="viewport" ref={vpRef}>
          <NavWidget />
          <AdjustPanel />
          <SculptBar />
          <SectionBar />
          <HeatLegend />
        </div>
        <div className="right">
          <Outliner />
          <Properties />
        </div>
      </div>
      <Timeline />
      <StatusBar />
      <Dialogs />
    </div>
  );
}
