// Global keyboard shortcuts (DaVinci Resolve / Premiere style where possible).
import { useStore } from './store';
import { jumpEdit, stepFrames } from './components/Viewer';
import { projectDuration } from './model';
import { matchFrame, sourceCtl, sourceEdit } from './components/SourceViewer';

export const SHORTCUTS: [string, string][] = [
  ['Space', 'Play / pause'],
  ['J / K / L', 'Shuttle reverse / stop / forward (press again to go faster)'],
  ['← / →', 'Step one frame (Shift: one second)'],
  ['↑ / ↓', 'Previous / next edit point'],
  ['Home / End', 'Go to start / end'],
  ['I / O', 'Set in / out point'],
  ['Alt+X', 'Clear in / out'],
  ['A / T / B / Y', 'Selection / ripple trim / blade / slip tool'],
  ['⌘B or S', 'Split clips at playhead (selected clips, or all)'],
  ['Delete', 'Delete selected (Shift+Delete = ripple delete)'],
  ['⌘D', 'Duplicate selected'],
  ['⌘T', 'Add cross dissolve to selected'],
  ['⌘L', 'Link / unlink clips'],
  [', / .', 'Nudge selected clips one frame left / right (Shift: five frames)'],
  ['[ / ]', 'Trim start / end of selected clips to the playhead (Alt: ripple trim)'],
  ['D', 'Enable / disable selected clips'],
  ['N', 'Toggle snapping'],
  ['M', 'Add marker'],
  ['⌘= / ⌘-', 'Zoom timeline in / out'],
  ['Shift+Z', 'Zoom timeline to fit'],
  ['⌘A', 'Select all clips'],
  ['⌘Z / ⇧⌘Z', 'Undo / redo'],
  ['Shift+4/5/6/8', 'Edit / Color / Audio / Deliver page'],
  ['⌘S / ⌘O / ⌘I / ⌘E', 'Save / open / import / export'],
  ['F9 / F10', 'Insert / overwrite the Source clip at the playhead'],
  ['F12 / Shift+F12', 'Place Source clip on top / append to end'],
  ['F11', 'Replace edit: replace the selected / playhead clip with the Source clip (source and timeline playheads line up)'],
  ['Shift+F11', 'Fit to fill: Source In–Out fills the timeline In–Out (changes speed)'],
  ['F', 'Match frame: open the clip under the playhead in the Source viewer on the same frame'],
  ['Q', 'Toggle Source / Timeline viewer'],
  ['Alt+drag clip', 'Duplicate while dragging'],
  ['Alt+drag edit point', 'Roll edit: move the cut between two touching clips (linked audio follows)'],
  ['Alt+drag in Slip mode', 'Slide: move a clip between its neighbours (they trim to fit)'],
  ['Drag audio volume line', 'Change clip volume in dB (moves all volume keyframes together)'],
  ['Alt+click volume line', 'Add a volume keyframe'],
  ['Alt+drag slider', 'Fine adjustment'],
  ['?', 'Show this list'],
];

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
}

export function installShortcuts(hasNativeMenu: boolean) {
  const handler = (e: KeyboardEvent) => {
    if (isTyping(e)) return;
    const s = useStore.getState();
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key;
    const sel = s.selection;
    const done = () => { e.preventDefault(); e.stopPropagation(); };

    // These are handled by the native menu inside the desktop app
    if (mod && !hasNativeMenu) {
      if (k.toLowerCase() === 'z' && !e.shiftKey) { s.undo(); return done(); }
      if ((k.toLowerCase() === 'z' && e.shiftKey) || k.toLowerCase() === 'y') { s.redo(); return done(); }
    }
    // 3-point editing from the source viewer
    if (k === 'F9') { sourceEdit('insert'); return done(); }
    if (k === 'F10') { sourceEdit('overwrite'); return done(); }
    if (k === 'F12') { sourceEdit(e.shiftKey ? 'append' : 'top'); return done(); }
    if (k === 'F11') { sourceEdit(e.shiftKey ? 'fit' : 'replace'); return done(); }
    // When the Source viewer is showing, transport keys drive it instead of the timeline
    if (s.viewerMode === 'source' && s.page === 'edit' && sourceCtl.el && !mod) {
      const el = sourceCtl.el, f = 1 / sourceCtl.fps;
      switch (k) {
        case ' ': case 'k': case 'K': if (k === ' ' && el.paused) el.play(); else el.pause(); el.playbackRate = 1; return done();
        case 'l': case 'L': el.playbackRate = !el.paused && el.playbackRate > 0 ? Math.min(8, el.playbackRate * 2) : 1; el.play(); return done();
        case 'j': case 'J': el.pause(); el.currentTime = Math.max(0, el.currentTime - 1); return done();
        case 'ArrowLeft': el.pause(); el.currentTime = Math.max(0, el.currentTime - (e.shiftKey ? 1 : f)); return done();
        case 'ArrowRight': el.pause(); el.currentTime = el.currentTime + (e.shiftKey ? 1 : f); return done();
        case 'i': case 'I': s.set({ sourceIn: Math.round(el.currentTime * sourceCtl.fps) / sourceCtl.fps }); return done();
        case 'o': case 'O': s.set({ sourceOut: Math.round(el.currentTime * sourceCtl.fps) / sourceCtl.fps }); return done();
      }
    }
    if (mod) {
      switch (k.toLowerCase()) {
        case 'b': s.splitAt(s.playhead, sel.length ? sel : undefined); return done();
        case 'd': s.duplicateClips(sel); return done();
        case 't': sel.forEach((id) => s.setTransition(id, { type: 'dissolve', duration: 1 })); return done();
        case 'l': s.linkToggle(sel); return done();
        case 'a': s.set({ selection: s.project.clips.map((c) => c.id) }); return done();
        case '=': case '+': s.set({ zoom: Math.min(800, s.zoom * 1.4) }); return done();
        case '-': s.set({ zoom: Math.max(2, s.zoom / 1.4) }); return done();
      }
      return;
    }
    // nudge / trim to playhead / match frame (e.code: Shift and Alt change e.key on some layouts)
    if (e.code === 'Comma' || e.code === 'Period' || [',', '.', '<', '>'].includes(k)) {
      const left = e.code === 'Comma' || k === ',' || k === '<';
      s.nudge((left ? -1 : 1) * (e.shiftKey ? 5 : 1));
      return done();
    }
    if (e.code === 'BracketLeft' || e.code === 'BracketRight' || k === '[' || k === ']') {
      s.trimToPlayhead(e.code === 'BracketLeft' || k === '[' ? 'start' : 'end', e.altKey);
      return done();
    }
    if ((k === 'f' || k === 'F') && !e.altKey) { matchFrame(); return done(); }
    if (e.shiftKey && ['$', '4', '%', '5', '^', '6', '*', '8'].includes(k)) {
      const map: Record<string, any> = { '$': 'edit', '4': 'edit', '%': 'color', '5': 'color', '^': 'audio', '6': 'audio', '*': 'deliver', '8': 'deliver' };
      s.set({ page: map[k] });
      return done();
    }
    switch (k) {
      case ' ': s.togglePlay(); return done();
      case 'k': case 'K': s.set({ playing: false, shuttle: 1 }); return done();
      case 'l': case 'L': {
        const sh = s.playing && s.shuttle > 0 ? Math.min(8, s.shuttle * 2) : 1;
        s.set({ playing: true, shuttle: sh });
        return done();
      }
      case 'j': case 'J': {
        const sh = s.playing && s.shuttle < 0 ? Math.max(-8, s.shuttle * 2) : -1;
        s.set({ playing: true, shuttle: sh });
        return done();
      }
      case 'ArrowLeft': stepFrames(e.shiftKey ? -Math.round(s.project.fps) : -1); return done();
      case 'ArrowRight': stepFrames(e.shiftKey ? Math.round(s.project.fps) : 1); return done();
      case 'ArrowUp': jumpEdit(-1); return done();
      case 'ArrowDown': jumpEdit(1); return done();
      case 'Home': s.set({ playhead: 0, playing: false }); return done();
      case 'End': s.set({ playhead: projectDuration(s.project), playing: false }); return done();
      case 'i': case 'I': s.set({ inPoint: s.playhead }); return done();
      case 'o': case 'O': s.set({ outPoint: s.playhead }); return done();
      case 'a': case 'A': s.set({ tool: 'select' }); return done();
      case 't': case 'T': s.set({ tool: 'trim' }); return done();
      case 'b': case 'B': s.set({ tool: 'blade' }); return done();
      case 'y': case 'Y': s.set({ tool: 'slip' }); return done();
      case 's': case 'S': s.splitAt(s.playhead, sel.length ? sel : undefined); return done();
      case 'n': case 'N': s.set({ snapping: !s.snapping }); return done();
      case 'm': case 'M': s.addMarker(s.playhead); return done();
      case 'd': case 'D': if (sel.length) s.updateClips(sel, (c) => ({ enabled: !c.enabled })); return done();
      case 'Z': if (e.shiftKey) { const vw = window.innerWidth - 300; s.set({ zoom: Math.max(2, vw / Math.max(10, projectDuration(s.project))), scrollX: 0 }); return done(); } break;
      case 'Delete': case 'Backspace': if (sel.length) s.deleteClips(sel, e.shiftKey || s.rippleDelete); return done();
      case 'Escape': s.set({ selection: [], showShortcuts: false }); return done();
      case '?': s.set({ showShortcuts: !s.showShortcuts }); return done();
      case 'q': case 'Q': s.set({ viewerMode: s.viewerMode === 'source' ? 'timeline' : 'source', playing: false }); return done();
    }
    if (e.altKey && (k === 'x' || k === 'X' || e.code === 'KeyX')) { s.set({ inPoint: null, outPoint: null }); return done(); }
  };
  window.addEventListener('keydown', handler);
  return () => window.removeEventListener('keydown', handler);
}
