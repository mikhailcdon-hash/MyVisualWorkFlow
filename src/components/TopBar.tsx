// Top bar: project actions, undo/redo, project name, shortcuts + export.
import React from 'react';
import { useStore } from '../store';
import { newProjectCmd, openProject, saveProject } from '../projectIO';
import { importViaDialog } from './MediaPool';
import { platformKeys } from '../shortcutGroups';
import { openWelcome } from './Welcome';
import { Icon } from './ui';

export const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
/** Formats a Mac-style shortcut ("⌘S") for the current platform. */
export const keys = (k: string) => platformKeys(k, IS_MAC);

// A few glyphs the shared icon set doesn't have.
const extra: Record<string, string> = {
  projects: 'M3 5h7v6H3zM14 5h7v6h-7zM3 15h7v5H3zM14 15h7v5h-7z',
  newDoc: 'M6 3h8l4 4v14H6zM14 3v4h4M12 11v6M9 14h6',
  import: 'M12 3v11M7.5 9.5L12 14l4.5-4.5M4 15v5h16v-5',
  keyboard: 'M2 6h20v12H2zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10',
};

function Glyph({ name, size = 14 }: { name: string; size?: number }) {
  if (!extra[name]) return <Icon name={name} size={size} />;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className="icon" aria-hidden>
      <path d={extra[name]} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TbButton({ icon, label, tip, onClick, accent, disabled, iconOnly }: { icon: string; label: string; tip: string; onClick: () => void; accent?: boolean; disabled?: boolean; iconOnly?: boolean }) {
  return (
    <button className={`tb-btn${accent ? ' accent' : ''}${iconOnly ? ' icon-only' : ''}`} title={tip} aria-label={iconOnly ? label : undefined} onClick={onClick} disabled={disabled}>
      <Glyph name={icon} />
      {!iconOnly && <span>{label}</span>}
    </button>
  );
}

export default function TopBar() {
  const name = useStore((s) => s.project.name);
  const dirty = useStore((s) => s.dirty);
  const filePath = useStore((s) => s.filePath);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const s = useStore.getState;
  return (
    <div className={`topbar${IS_MAC ? '' : ' not-mac'}`}>
      <div className="brand"><span className="logo"><Icon name="play" size={13} /></span> MyVideo</div>
      <div className="topbar-actions">
        <TbButton icon="projects" label="Projects" tip={`Project Manager — new, open and recent projects (${keys('⇧⌘O')})`} onClick={openWelcome} />
        <span className="tb-sep" />
        <TbButton icon="newDoc" label="New" tip={`New Project (${keys('⌘N')})`} onClick={() => newProjectCmd()} />
        <TbButton icon="folder" label="Open" tip={`Open Project… (${keys('⌘O')})`} onClick={() => openProject()} />
        <TbButton icon="save" label="Save" tip={`Save Project (${keys('⌘S')}) · Save As: ${keys('⇧⌘S')}`} onClick={() => saveProject(false)} />
        <TbButton icon="import" label="Import" tip={`Import Media… (${keys('⌘I')}) — or drop files anywhere`} onClick={importViaDialog} />
        <span className="tb-sep" />
        <TbButton icon="undo" label="Undo" iconOnly tip={`Undo (${keys('⌘Z')})`} disabled={!canUndo} onClick={() => s().undo()} />
        <TbButton icon="redo" label="Redo" iconOnly tip={`Redo (${keys('⇧⌘Z')})`} disabled={!canRedo} onClick={() => s().redo()} />
      </div>
      <div className="project-name" title={filePath || 'Not saved yet'}>
        <span>{name}</span>
        {dirty && <span className="dirty-dot" title="Unsaved changes" />}
      </div>
      <div className="topbar-right">
        <TbButton icon="keyboard" label="Shortcuts" iconOnly tip="Keyboard Shortcuts (?)" onClick={() => s().set({ showShortcuts: true })} />
        <TbButton icon="export" label="Export" accent tip={`Deliver / Export (${keys('⌘E')})`} onClick={() => s().set({ page: 'deliver' })} />
      </div>
    </div>
  );
}
