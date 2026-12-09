// Keyboard shortcuts reference: grouped, two columns, with a quick filter.
import React, { useMemo, useState } from 'react';
import { useStore } from '../store';
import { SHORTCUTS } from '../shortcuts';
import { groupShortcuts, keyChips } from '../shortcutGroups';
import { keys } from './TopBar';

const close = () => useStore.setState({ showShortcuts: false });

export default function ShortcutsDialog() {
  const [q, setQ] = useState('');
  const groups = useMemo(() => groupShortcuts(SHORTCUTS.map(([k, d]) => [keys(k), d] as [string, string]), q), [q]);
  return (
    <div className="modal-backdrop" onClick={close}>
      <div className="modal shortcuts-modal" role="dialog" aria-label="Keyboard Shortcuts" onClick={(e) => e.stopPropagation()}>
        <div className="shortcuts-head">
          <h2>Keyboard Shortcuts</h2>
          <input
            className="shortcuts-filter"
            placeholder="Filter…"
            value={q}
            autoFocus
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); if (q) setQ(''); else close(); } }}
          />
          <button className="icon-btn shortcuts-x" title="Close (Esc)" aria-label="Close" onClick={close}>
            <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          </button>
        </div>
        <div className="shortcuts-cols">
          {groups.map((g) => (
            <section key={g.title} className="shortcut-group">
              <h3>{g.title}</h3>
              {g.items.map(([k, d]) => (
                <div key={k + d} className="shortcut-row">
                  <span className="shortcut-desc">{d}</span>
                  <span className="shortcut-keys">
                    {keyChips(k).map((c, i) => (c.sep ? <span key={i} className="kbd-sep">{c.text}</span> : <kbd key={i}>{c.text}</kbd>))}
                  </span>
                </div>
              ))}
            </section>
          ))}
          {!groups.length && <div className="dim">No shortcut matches “{q}”.</div>}
        </div>
      </div>
    </div>
  );
}
