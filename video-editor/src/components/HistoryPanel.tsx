// Undo history: every edit as a readable step. Click a step to jump back (or
// forward) to it; later steps stay available until you make a new edit.
import React, { useMemo } from 'react';
import { useStore } from '../store';
import { describeChange } from '../model';

export default function HistoryPanel() {
  const past = useStore((s) => s.past);
  const future = useStore((s) => s.future);
  const project = useStore((s) => s.project);
  const rows = useMemo(() => {
    // states in order: past[0] ... past[n-1], current, future[0] ...
    const states = [...past, project, ...future];
    const out: { label: string; offset: number }[] = [{ label: 'Opened / start', offset: -past.length }];
    for (let i = 1; i < states.length; i++) out.push({ label: describeChange(states[i - 1], states[i]), offset: i - past.length });
    return out;
  }, [past, project, future]);
  const jump = (offset: number) => {
    if (offset < 0) for (let i = 0; i < -offset; i++) useStore.getState().undo();
    else for (let i = 0; i < offset; i++) useStore.getState().redo();
  };
  return (
    <div className="history-panel">
      <div className="dim small" style={{ padding: '6px 10px' }}>Click a step to go back to it. ⌘Z / ⇧⌘Z step one at a time.</div>
      <div className="history-list">
        {rows.map((r, i) => (
          <div key={i} className={`history-row ${r.offset === 0 ? 'current' : r.offset > 0 ? 'undone' : ''}`} onClick={() => r.offset !== 0 && jump(r.offset)}>
            <span className="history-n">{i}</span>{r.label}
          </div>
        )).reverse()}
      </div>
    </div>
  );
}
