// SRT subtitle import/export. Imported subtitles become title clips on their own track.
import { useStore } from './store';
import { api } from './api';
import { baseClip, clipEnd, defaultTitle, newTrack } from './model';
import type { Clip } from './types';

import { fmt, parseSrt } from './srt';
export { parseSrt };

export async function importSrt() {
  const s = useStore.getState();
  const r = await api.openTextDialog('Import Subtitles', ['srt']);
  if (!r) return;
  const subs = parseSrt(r.text);
  if (!subs.length) { s.toast('No subtitles found in that file', 'error'); return; }
  const track = { ...newTrack('video', s.project.tracks.filter((t) => t.kind === 'video').length + 1), name: 'Subtitles' };
  const clips: Clip[] = subs.map((sub) =>
    baseClip({
      trackId: track.id, kind: 'title', name: sub.text.split('\n')[0], start: sub.start, duration: Math.max(0.2, sub.end - sub.start),
      title: { ...defaultTitle(sub.text), size: 46, bold: false, posY: 0.88, outline: 4, shadow: 0.8, animation: 'none' },
    }),
  );
  s.commit((p) => ({ ...p, tracks: [track, ...p.tracks], clips: [...p.clips, ...clips] }));
  s.toast(`Imported ${clips.length} subtitles onto a new "Subtitles" track`, 'success');
}

export async function exportSrt() {
  const s = useStore.getState();
  const p = s.project;
  const titles = p.clips.filter((c) => c.kind === 'title' && c.title && c.enabled).sort((a, b) => a.start - b.start);
  if (!titles.length) { s.toast('There are no titles on the timeline to export', 'error'); return; }
  const text = titles.map((c, i) => `${i + 1}\n${fmt(c.start)} --> ${fmt(clipEnd(c))}\n${c.title!.text}\n`).join('\n');
  const path = await api.saveTextDialog('Export Subtitles', `${p.name}.srt`, 'srt', text);
  if (path) s.toast('Subtitles exported', 'success');
}
