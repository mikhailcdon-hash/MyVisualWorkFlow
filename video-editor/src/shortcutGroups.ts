// Groups the flat SHORTCUTS list (src/shortcuts.ts) for the shortcuts dialog. Pure, unit tested.

export interface ShortcutGroup { title: string; items: [string, string][] }

const RULES: { title: string; test: (key: string, desc: string) => boolean }[] = [
  { title: 'Mouse', test: (k) => /drag|click|scroll/i.test(k) },
  { title: 'Source Viewer', test: (_k, d) => /source/i.test(d) },
  { title: 'Marking', test: (_k, d) => /\b(set|clear) in\b|\bin \/ out point|marker/i.test(d) },
  { title: 'Tools', test: (_k, d) => /\btool\b/i.test(d) },
  { title: 'Playback & Navigation', test: (_k, d) => /\bplay\b|shuttle|step|edit point|go to/i.test(d) },
  { title: 'Timeline', test: (_k, d) => /zoom|snapping|select all/i.test(d) },
  { title: 'Editing', test: (_k, d) => /split|delete|duplicate|dissolve|transition|link|enable|ripple|trim|nudge|paste|copy|cut/i.test(d) },
  { title: 'Project & Pages', test: (_k, d) => /page|save|open|import|export|undo|redo|project|this list|shortcut/i.test(d) },
];

/** Display order (rules above are in matching order). */
export const GROUP_ORDER = ['Playback & Navigation', 'Marking', 'Editing', 'Tools', 'Timeline', 'Source Viewer', 'Project & Pages', 'Mouse', 'Other'];

/** Splits shortcuts into titled groups (in GROUP_ORDER), keeping the original order inside each group. */
export function groupShortcuts(list: [string, string][], filter = ''): ShortcutGroup[] {
  const q = filter.trim().toLowerCase();
  const groups = new Map<string, [string, string][]>();
  for (const item of list) {
    const [k, d] = item;
    if (q && !k.toLowerCase().includes(q) && !d.toLowerCase().includes(q)) continue;
    const title = RULES.find((r) => r.test(k, d))?.title ?? 'Other';
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title)!.push(item);
  }
  return GROUP_ORDER.filter((t) => groups.has(t)).map((title) => ({ title, items: groups.get(title)! }));
}

/** Shows Mac-style key symbols as Ctrl/Shift/Alt on Windows and Linux. */
export function platformKeys(keys: string, isMac: boolean): string {
  if (isMac) return keys;
  return keys.replace(/⇧⌘/g, 'Ctrl+Shift+').replace(/⌘/g, 'Ctrl+').replace(/⇧/g, 'Shift+').replace(/⌥/g, 'Alt+');
}

/** Splits "⌘B or S" / "I / O" into key chips and separators for display. */
export function keyChips(keys: string): { text: string; sep: boolean }[] {
  return keys.split(/(\s+\/\s+|\s+or\s+)/).filter(Boolean).map((t) => (/^\s+(\/|or)\s+$/.test(t) ? { text: t.trim(), sep: true } : { text: t, sep: false }));
}
