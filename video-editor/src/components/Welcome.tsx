// Welcome / Project Manager overlay: start a new project from a preset, open a
// project file, or pick one of the recent projects (kept by the main process).
import React, { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { api, type RecentProject } from '../api';
import { useStore } from '../store';
import { newProjectCmd, openProject, openRecentProject } from '../projectIO';
import { PROJECT_PRESETS, folderOf, homeFromUserData, relativeTime, type ProjectPreset } from '../welcome';
import { Icon } from './ui';

export const useWelcome = create<{ open: boolean }>(() => ({ open: false }));
export const openWelcome = () => useWelcome.setState({ open: true });
export const closeWelcome = () => useWelcome.setState({ open: false });

/** Outline of the preset's frame shape, fitted in a 30px box. */
const frameBox = (p: ProjectPreset) => {
  const k = 30 / Math.max(p.width, p.height);
  return { width: Math.round(p.width * k), height: Math.round(p.height * k) };
};

export default function Welcome() {
  const open = useWelcome((s) => s.open);
  return open ? <WelcomeDialog /> : null;
}

function WelcomeDialog() {
  const [recent, setRecent] = useState<RecentProject[] | null>(null);
  const [home, setHome] = useState<string | undefined>();
  const [version, setVersion] = useState('');
  const [now, setNow] = useState(() => Date.now());
  // Close when the project changes underneath (opened from the menu, media dropped in…).
  const projectKey = useStore((s) => `${s.filePath ?? ''}|${s.project.media.length}|${s.project.clips.length}`);
  const [initialKey] = useState(projectKey);
  useEffect(() => { if (projectKey !== initialKey) closeWelcome(); }, [projectKey, initialKey]);

  useEffect(() => {
    let alive = true;
    api.recentList().then((r) => { if (alive) setRecent(r); }).catch(() => { if (alive) setRecent([]); });
    api.info().then((i) => { if (alive) { setHome(homeFromUserData(i.userData)); setVersion(i.version); } }).catch(() => {});
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  // Esc closes; other keys must not reach the editor's global shortcuts while the overlay is up.
  // Keys aimed inside the dialog (Enter on a card…) still reach it and are stopped by onKeyDown below.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeWelcome(); return; }
      if (!ref.current?.contains(e.target as Node)) e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const startNew = (p: ProjectPreset) => { if (newProjectCmd(p)) closeWelcome(); };
  const doOpen = async () => { if (await openProject()) closeWelcome(); };
  const openRecent = async (r: RecentProject) => {
    if (!r.exists) return;
    if (await openRecentProject(r.path)) closeWelcome();
    else api.recentList().then(setRecent).catch(() => {});
  };
  const remove = (e: React.MouseEvent, r: RecentProject) => {
    e.stopPropagation();
    api.recentRemove(r.path).then(setRecent).catch(() => {});
  };

  return (
    <div className="welcome-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) closeWelcome(); }}>
      <div className="welcome" role="dialog" aria-modal="true" aria-label="Project Manager" ref={ref} tabIndex={-1} onKeyDown={(e) => e.stopPropagation()}>
        <button className="welcome-close icon-btn" title="Close (Esc)" aria-label="Close" onClick={closeWelcome}>
          <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
        </button>
        <aside className="welcome-side">
          <div className="welcome-brand">
            <div className="welcome-logo"><Icon name="play" size={22} /></div>
            <div>
              <div className="welcome-title">MyVideo</div>
              <div className="welcome-sub">Edit · Color · Audio · Deliver{version ? ` — v${version}` : ''}</div>
            </div>
          </div>
          <div className="welcome-label">New Project</div>
          <div className="welcome-presets">
            {PROJECT_PRESETS.map((p) => (
              <button key={p.id} className="welcome-preset" onClick={() => startNew(p)} title={`New ${p.label} project (${p.detail})`}>
                <span className="preset-frame-box"><span className="preset-frame" style={frameBox(p)} /></span>
                <span className="preset-text"><span className="preset-name">{p.label}</span><span className="preset-detail">{p.detail}</span></span>
              </button>
            ))}
          </div>
          <button className="welcome-open" onClick={doOpen}><Icon name="folder" size={15} /> Open Project…</button>
        </aside>
        <section className="welcome-main">
          <div className="welcome-label">Recent Projects</div>
          {recent === null ? (
            <div className="welcome-empty">Loading…</div>
          ) : recent.length === 0 ? (
            <div className="welcome-empty">
              <Icon name="film" size={34} />
              <div>No recent projects yet.</div>
              <div className="dim">Projects you save or open will show up here.</div>
            </div>
          ) : (
            <div className="recent-grid">
              {recent.map((r) => (
                <div
                  key={r.path}
                  className={`recent-card${r.exists ? '' : ' missing'}`}
                  role="button"
                  tabIndex={r.exists ? 0 : -1}
                  title={r.exists ? r.path : `File not found: ${r.path}`}
                  onClick={() => openRecent(r)}
                  onKeyDown={(e) => { if (e.key === 'Enter') openRecent(r); }}
                >
                  <div className="recent-thumb">
                    {r.thumb ? <img src={r.thumb} alt="" draggable={false} /> : <Icon name="film" size={26} />}
                  </div>
                  {!r.exists && <span className="recent-missing">Missing</span>}
                  <div className="recent-info">
                    <div className="recent-name">{r.name}</div>
                    <div className="recent-folder">{/* LRM marks keep slashes in place in the right-aligned-overflow (rtl) box */}{`\u200E${folderOf(r.path, home)}\u200E`}</div>
                    <div className="recent-time">{relativeTime(r.lastOpened, now)}</div>
                  </div>
                  <button className="recent-remove" title="Remove from list" aria-label={`Remove ${r.name} from recent projects`} onClick={(e) => remove(e, r)}>×</button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
