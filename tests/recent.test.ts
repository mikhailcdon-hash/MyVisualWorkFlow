import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';

const require = createRequire(import.meta.url);
const recent = require('../electron/recent.cjs');

const e = (p: string, lastOpened: number, extra = {}) => ({ path: p, name: path.basename(p), lastOpened, ...extra });

describe('recent projects list (electron/recent.cjs)', () => {
  it('adds newest first, de-duplicates by path and keeps the old thumbnail', () => {
    let list = recent.addRecent([], { path: '/a/One.myvideo', thumb: 'data:image/jpeg;base64,AAA' }, 12, 1000);
    list = recent.addRecent(list, { path: '/b/Two.myvideo' }, 12, 2000);
    list = recent.addRecent(list, { path: '/a/One.myvideo' }, 12, 3000);
    expect(list.map((x: any) => x.path)).toEqual(['/a/One.myvideo', '/b/Two.myvideo']);
    expect(list[0]).toEqual({ path: '/a/One.myvideo', name: 'One', lastOpened: 3000, thumb: 'data:image/jpeg;base64,AAA' });
    // a new thumbnail replaces the old one
    list = recent.addRecent(list, { path: '/a/One.myvideo', thumb: 'data:image/jpeg;base64,BBB' }, 12, 4000);
    expect(list[0].thumb).toBe('data:image/jpeg;base64,BBB');
  });

  it('caps the list at 12 by default, dropping the oldest', () => {
    let list: any[] = [];
    for (let i = 0; i < 15; i++) list = recent.addRecent(list, { path: `/p/${i}.myvideo` }, undefined, 100 + i);
    expect(list.length).toBe(recent.MAX_RECENT);
    expect(recent.MAX_RECENT).toBe(12);
    expect(list[0].path).toBe('/p/14.myvideo');
    expect(list[list.length - 1].path).toBe('/p/3.myvideo');
  });

  it('sanitizes junk, rejects non-image or oversized thumbnails and sorts by date', () => {
    const big = 'data:image/jpeg;base64,' + 'A'.repeat(400 * 1024);
    const out = recent.sanitizeList([null, 5, { path: '' }, e('/x/Old.myvideo', 1), e('/x/New.myvideo', 9, { thumb: 'javascript:alert(1)' }), e('/x/Big.myvideo', 5, { thumb: big }), e('/x/Old.myvideo', 3)]);
    expect(out.map((x: any) => x.path)).toEqual(['/x/New.myvideo', '/x/Big.myvideo', '/x/Old.myvideo']);
    expect(out[0].thumb).toBeUndefined();
    expect(out[1].thumb).toBeUndefined();
    expect(out[2].lastOpened).toBe(3);
    expect(recent.sanitizeList({ not: 'a list' })).toEqual([]);
  });

  it('removes entries and derives names from Windows and POSIX paths', () => {
    const list = [e('/a/A.myvideo', 2), e('/a/B.myvideo', 1)];
    expect(recent.removeRecent(list, '/a/A.myvideo').map((x: any) => x.path)).toEqual(['/a/B.myvideo']);
    expect(recent.projectNameFromPath('C:\\Users\\me\\My Film.myvideo')).toBe('My Film');
    expect(recent.projectNameFromPath('/tmp/cut.json')).toBe('cut');
  });

  it('recognises project files', () => {
    expect(recent.looksLikeProject(JSON.stringify({ tracks: [], clips: [] }))).toBe(true);
    expect(recent.looksLikeProject('{"tracks":1}')).toBe(false);
    expect(recent.looksLikeProject('not json')).toBe(false);
  });

  it('persists to disk and reports missing files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myvideo-recent-'));
    try {
      const proj = path.join(dir, 'Real.myvideo');
      fs.writeFileSync(proj, '{}');
      const file = path.join(dir, 'sub', 'recent-projects.json');
      const store = recent.createRecentStore(file);
      expect(store.list()).toEqual([]);
      store.add({ path: path.join(dir, 'Gone.myvideo') });
      store.add({ path: proj, thumb: 'data:image/jpeg;base64,QQ' });
      const again = recent.createRecentStore(file); // fresh instance reads the file
      const rows = again.listWithStatus();
      expect(rows.map((r: any) => [r.name, r.exists])).toEqual([['Real', true], ['Gone', false]]);
      expect(rows[0].thumb).toBe('data:image/jpeg;base64,QQ');
      again.remove(proj);
      expect(recent.createRecentStore(file).list().map((r: any) => r.name)).toEqual(['Gone']);
      again.clear();
      expect(recent.createRecentStore(file).list()).toEqual([]);
      fs.writeFileSync(file, '{corrupt');
      expect(recent.createRecentStore(file).list()).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
