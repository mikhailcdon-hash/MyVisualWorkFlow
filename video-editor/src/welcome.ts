// Pure helpers for the Welcome / Project Manager screen (no DOM, no window), unit tested.

export interface ProjectPreset {
  id: string;
  label: string;
  detail: string;
  width: number;
  height: number;
  fps: number;
}

export const PROJECT_PRESETS: ProjectPreset[] = [
  { id: '1080p30', label: 'HD 1080p', detail: '1920 × 1080 · 30 fps', width: 1920, height: 1080, fps: 30 },
  { id: '1080p25', label: 'HD 1080p', detail: '1920 × 1080 · 25 fps', width: 1920, height: 1080, fps: 25 },
  { id: '2160p30', label: '4K UHD', detail: '3840 × 2160 · 30 fps', width: 3840, height: 2160, fps: 30 },
  { id: 'vertical', label: 'Vertical (social)', detail: '1080 × 1920 · 30 fps', width: 1080, height: 1920, fps: 30 },
];

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", else a short date. */
export function relativeTime(ts: number, now = Date.now()): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const s = Math.max(0, (now - ts) / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  if (d === 1) return 'yesterday';
  if (d < 7) return `${d} days ago`;
  if (d < 28) { const w = Math.floor(d / 7); return w === 1 ? 'last week' : `${w} weeks ago`; }
  const date = new Date(ts);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return `${months[date.getMonth()]} ${date.getDate()}${sameYear ? '' : `, ${date.getFullYear()}`}`;
}

/** Parent folder of a file path (either separator), with the user's home shortened to ~. */
export function folderOf(p: string, home?: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  let dir = i > 0 ? p.slice(0, i) : i === 0 ? p.slice(0, 1) : '';
  if (home && (dir === home || dir.startsWith(home + '/') || dir.startsWith(home + '\\'))) dir = '~' + dir.slice(home.length);
  return dir;
}

/** Best guess of the home folder from Electron's userData path (…/Library/Application Support/X, ~/.config/X, …\AppData\Roaming\X). */
export function homeFromUserData(userData: string): string | undefined {
  const m = /^(.*?)[\\/](Library[\\/]Application Support|\.config|AppData[\\/]Roaming)[\\/]/.exec(userData);
  return m ? m[1] : undefined;
}
