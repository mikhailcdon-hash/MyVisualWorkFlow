import { describe, it, expect } from 'vitest';
import { PROJECT_PRESETS, folderOf, homeFromUserData, relativeTime } from '../src/welcome';
import { groupShortcuts, keyChips, platformKeys } from '../src/shortcutGroups';

describe('welcome helpers', () => {
  it('has the requested project presets', () => {
    expect(PROJECT_PRESETS.map((p) => [p.width, p.height, p.fps])).toEqual([[1920, 1080, 30], [1920, 1080, 25], [3840, 2160, 30], [1080, 1920, 30]]);
  });

  it('formats relative times', () => {
    const now = new Date(2026, 11, 9, 12, 0, 0).getTime();
    const ago = (s: number) => relativeTime(now - s * 1000, now);
    expect(ago(10)).toBe('just now');
    expect(ago(5 * 60)).toBe('5 min ago');
    expect(ago(3 * 3600)).toBe('3 h ago');
    expect(ago(26 * 3600)).toBe('yesterday');
    expect(ago(4 * 86400)).toBe('4 days ago');
    expect(ago(8 * 86400)).toBe('last week');
    expect(ago(15 * 86400)).toBe('2 weeks ago');
    expect(relativeTime(new Date(2026, 2, 3).getTime(), now)).toBe('Mar 3');
    expect(relativeTime(new Date(2024, 0, 20).getTime(), now)).toBe('Jan 20, 2024');
    expect(relativeTime(0, now)).toBe('');
    expect(relativeTime(now + 5000, now)).toBe('just now');
  });

  it('shows the parent folder with ~ for home', () => {
    expect(folderOf('/Users/me/Movies/Trip.myvideo', '/Users/me')).toBe('~/Movies');
    expect(folderOf('/Users/meg/Trip.myvideo', '/Users/me')).toBe('/Users/meg');
    expect(folderOf('C:\\Users\\me\\Videos\\a.myvideo', 'C:\\Users\\me')).toBe('~\\Videos');
    expect(folderOf('/a.myvideo')).toBe('/');
    expect(folderOf('a.myvideo')).toBe('');
  });

  it('guesses the home folder from the userData path', () => {
    expect(homeFromUserData('/Users/me/Library/Application Support/MyVideo')).toBe('/Users/me');
    expect(homeFromUserData('/home/me/.config/myvideo-editor')).toBe('/home/me');
    expect(homeFromUserData('C:\\Users\\me\\AppData\\Roaming\\MyVideo')).toBe('C:\\Users\\me');
    expect(homeFromUserData('/tmp/e2e')).toBeUndefined();
  });
});

describe('shortcut groups', () => {
  const list: [string, string][] = [
    ['Space', 'Play / pause'],
    ['I / O', 'Set in / out point'],
    ['A / T / B / Y', 'Selection / ripple trim / blade / slip tool'],
    ['⌘B or S', 'Split clips at playhead (selected clips, or all)'],
    ['Delete', 'Delete selected (Shift+Delete = ripple delete)'],
    ['N', 'Toggle snapping'],
    ['⌘A', 'Select all clips'],
    ['⌘Z / ⇧⌘Z', 'Undo / redo'],
    ['F9 / F10', 'Insert / overwrite the Source clip at the playhead'],
    ['Alt+drag clip', 'Duplicate while dragging'],
    ['?', 'Show this list'],
    ['Ctrl+Q', 'Something brand new'],
  ];

  it('groups shortcuts in a fixed order, keeping item order', () => {
    const g = groupShortcuts(list);
    const byTitle = Object.fromEntries(g.map((x) => [x.title, x.items.map((i) => i[0])]));
    expect(byTitle['Playback & Navigation']).toEqual(['Space']);
    expect(byTitle['Marking']).toEqual(['I / O']);
    expect(byTitle['Tools']).toEqual(['A / T / B / Y']);
    expect(byTitle['Editing']).toEqual(['⌘B or S', 'Delete']);
    expect(byTitle['Timeline']).toEqual(['N', '⌘A']);
    expect(byTitle['Project & Pages']).toEqual(['⌘Z / ⇧⌘Z', '?']);
    expect(byTitle['Source Viewer']).toEqual(['F9 / F10']);
    expect(byTitle['Mouse']).toEqual(['Alt+drag clip']);
    expect(g[g.length - 1]).toEqual({ title: 'Other', items: [['Ctrl+Q', 'Something brand new']] });
    expect(g.reduce((n, x) => n + x.items.length, 0)).toBe(list.length);
  });

  it('filters by key or description', () => {
    expect(groupShortcuts(list, 'SNAP').flatMap((g) => g.items)).toEqual([['N', 'Toggle snapping']]);
    expect(groupShortcuts(list, 'f9').flatMap((g) => g.items.map((i) => i[0]))).toEqual(['F9 / F10']);
    expect(groupShortcuts(list, 'zzz')).toEqual([]);
  });

  it('formats keys for the platform and splits them into chips', () => {
    expect(platformKeys('⇧⌘Z', false)).toBe('Ctrl+Shift+Z');
    expect(platformKeys('⌘S / ⌘O', false)).toBe('Ctrl+S / Ctrl+O');
    expect(platformKeys('⇧⌘Z', true)).toBe('⇧⌘Z');
    expect(keyChips('⌘B or S')).toEqual([{ text: '⌘B', sep: false }, { text: 'or', sep: true }, { text: 'S', sep: false }]);
    expect(keyChips('J / K / L').map((c) => c.text)).toEqual(['J', '/', 'K', '/', 'L']);
    expect(keyChips('Space')).toEqual([{ text: 'Space', sep: false }]);
  });
});
