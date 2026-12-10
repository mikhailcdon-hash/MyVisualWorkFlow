// End-to-end smoke test: launches the real Electron app, imports media,
// builds a small edit, grades it, plays it and exports it.
// Usage: npm run build && node scripts/e2e.mjs <media-dir> [out-dir]
import { _electron as electron } from 'playwright-core';
import path from 'path';
import fs from 'fs';

const mediaDir = path.resolve(process.argv[2] || 'test-media');
const outDir = path.resolve(process.argv[3] || 'test-output');
fs.mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const app = await electron.launch({ args: ['--no-sandbox', ...(process.env.E2E_USERDATA ? [`--user-data-dir=${process.env.E2E_USERDATA}`] : []), '.'], cwd: process.cwd(), env: { ...process.env, MYVIDEO_TEST: '1' } });
const page = await app.firstWindow();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.text().includes('[MyVideo]')) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
// print new console errors right after the step that caused them
{ const log0 = console.log; let seen = 0; console.log = (...a) => { log0(...a); if (errors.length > seen) { log0('  !! console errors during this step:', errors.slice(seen).join(' | ').slice(0, 400)); seen = errors.length; } }; }
await page.setViewportSize?.({ width: 1600, height: 980 });
await page.waitForFunction(() => !!window.__myvideo);
const shot = (n) => page.screenshot({ path: path.join(outDir, n + '.png') });

await sleep(1500); // let autosave-restore finish, then start clean
await page.evaluate(() => window.__myvideo.useStore.getState().newProject());
const files = fs.readdirSync(mediaDir).map((f) => path.join(mediaDir, f));
await page.evaluate((fs_) => window.__myvideo.useStore.getState().importPaths(fs_), files);
await page.waitForFunction(() => window.__myvideo.useStore.getState().project.media.every((m) => m.status === 'ready' || m.status === 'error'), null, { timeout: 120000 });
const media = await page.evaluate(() => window.__myvideo.useStore.getState().project.media.map((m) => ({ name: m.name, kind: m.kind, status: m.status, proxy: !!m.proxyPath, error: m.error })));
console.log('media', JSON.stringify(media));

// Build an edit: A, B, C on V1 (with linked audio), title on V2, music on A2
await page.evaluate(() => {
  const s = window.__myvideo.useStore.getState();
  const byName = (n) => s.project.media.find((m) => m.name === n).id;
  s.addMediaToTimeline(byName('clipA.mp4'));
  s.addMediaToTimeline(byName('clipB.mp4'));
  s.addMediaToTimeline(byName('clipC.mov'));
  s.addMediaToTimeline(byName('photo.png'));
  const st = window.__myvideo.useStore.getState();
  const a2 = st.project.tracks.filter((t) => t.kind === 'audio')[1];
  st.addMediaToTimeline(byName('music.wav'), { trackId: a2.id, time: 0 });
  st.addTitle(1, undefined, { text: 'MyVideo Test', animation: 'pop' });
  const p = window.__myvideo.useStore.getState().project;
  const vclips = p.clips.filter((c) => p.tracks.find((t) => t.id === c.trackId).name === 'V1').sort((a, b) => a.start - b.start);
  st.setTransition(vclips[1].id, { type: 'dissolve', duration: 1 });
  st.setTransition(vclips[2].id, { type: 'wipeLeft', duration: 1 });
  st.updateGrade(vclips[0].id, { saturation: 1.6, lift: [0, 0, 0.05, 0], lutId: 'builtin:teal-orange' });
  st.updateGrade(vclips[1].id, { curves: { y: [[0, 0], [0.25, 0.15], [0.75, 0.85], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [0.5, 0.6], [1, 1]] }, grain: 0.4, sharpen: 0.5 });
  st.updateGrade(vclips[3].id, { blur: 8 });
  st.splitAt(3, [vclips[0].id]);
  st.set({ playhead: 2, zoom: 40 });
});
await sleep(1500);
await shot('01-edit');
const summary = await page.evaluate(() => {
  const p = window.__myvideo.useStore.getState().project;
  return p.clips.map((c) => `${p.tracks.find((t) => t.id === c.trackId).name} ${c.kind} ${c.name} @${c.start.toFixed(2)} +${c.duration.toFixed(2)}`);
});
console.log(summary.join('\n'));

// playback
await page.evaluate(() => window.__myvideo.useStore.setState({ playhead: 7.2, playing: true }));
await sleep(1200);
await shot('02-playing-transition');
await page.evaluate(() => window.__myvideo.useStore.setState({ playing: false }));
const ph = await page.evaluate(() => window.__myvideo.useStore.getState().playhead);
console.log('playhead after play', ph.toFixed(2));

// live loudness meter while playing (music + clip audio)
await page.evaluate(() => window.__myvideo.useStore.setState({ page: 'audio', playhead: 0, playing: true }));
await sleep(3500);
const lu = await page.evaluate(() => { const r = window.__myvideo.getEngine().loudness?.read(); window.__myvideo.useStore.setState({ playing: false }); return r; });
console.log('loudness meter', JSON.stringify(lu));
await shot('11-loudness');
for (const pg of ['color', 'audio', 'deliver']) {
  await page.evaluate((x) => window.__myvideo.useStore.setState({ page: x, playhead: 1.5 }), pg);
  await sleep(800);
  await shot('03-' + pg);
}

// power window with on-viewer handles
await page.evaluate(() => {
  const s = window.__myvideo.useStore.getState();
  const a = s.project.clips.filter((c) => c.name === 'clipA.mp4' && s.project.tracks.find((t) => t.id === c.trackId).kind === 'video').sort((x, y) => x.start - y.start)[0];
  s.updateGrade(a.id, { exposure: 1.2, window: { enabled: true, shape: 'circle', cx: 0.4, cy: 0.5, w: 0.5, h: 0.6, angle: 15, soft: 0.4, invert: false } });
  s.set({ page: 'color', selection: [a.id], playhead: 1 });
});
await sleep(900);
await shot('06-window');

// before/after split + gallery still (real clicks)
await page.getByRole('button', { name: 'Split', exact: true }).click();
await page.getByRole('button', { name: 'Gallery', exact: true }).click();
await page.getByRole('button', { name: 'Grab Still' }).click();
await sleep(700);
await shot('09-split-gallery');
const gal = await page.evaluate(() => {
  const s = window.__myvideo.useStore.getState();
  const e = window.__myvideo.getEngine();
  const p = s.project;
  const b = p.clips.find((c) => c.name === 'clipB.mp4' && p.tracks.find((t) => t.id === c.trackId).kind === 'video');
  s.set({ selection: [b.id] });
  return { stills: (p.gallery || []).length, thumb: (p.gallery || [])[0]?.thumb.length, split: e.renderer.compareSplit, bId: b.id };
});
await page.locator('.still').first().click();
const galB = await page.evaluate((id) => window.__myvideo.useStore.getState().project.clips.find((c) => c.id === id).color.exposure, gal.bId);
console.log('gallery', JSON.stringify(gal), 'clipB exposure after apply', galB);
await page.evaluate(() => { const s = window.__myvideo.useStore.getState(); s.undo(); window.__myvideo.useStore.setState({ compareSplit: null }); });
// auto color + shot match (real clicks)
await page.getByRole('button', { name: 'Auto', exact: true }).click();
await page.waitForFunction(() => { const s = window.__myvideo.useStore.getState(); const c = s.project.clips.find((x) => x.id === s.selection[0]); return c && c.color.lift.some((v) => v !== 0); }, null, { timeout: 20000 }).catch(() => {});
const auto = await page.evaluate(() => { const s = window.__myvideo.useStore.getState(); const c = s.project.clips.find((x) => x.id === s.selection[0]); return { name: c.name, lift: c.color.lift.map((v) => +v.toFixed(3)), gain: c.color.gain.map((v) => +v.toFixed(3)) }; });
console.log('auto color', JSON.stringify(auto));
await page.evaluate(() => window.__myvideo.useStore.getState().undo());
await page.evaluate(() => window.__myvideo.useStore.getState().set({ page: 'edit' }));
await sleep(500);
await shot('07-edit-handles');

// undo/redo sanity
const undoOk = await page.evaluate(() => {
  const s = window.__myvideo.useStore.getState();
  const n = s.project.clips.length;
  s.deleteClips([s.project.clips[0].id]);
  const after = window.__myvideo.useStore.getState().project.clips.length;
  window.__myvideo.useStore.getState().undo();
  return [n, after, window.__myvideo.useStore.getState().project.clips.length];
});
console.log('undo check (before, afterDelete, afterUndo)', undoOk);

// slip tool (real mouse): drag the second clipA piece right by ~1s -> its source in moves back by 1s
{
  const info = await page.evaluate(() => {
    const s = window.__myvideo.useStore.getState();
    s.set({ page: 'edit', tool: 'slip', selection: [] });
    const p = s.project;
    const v1 = p.tracks.find((t) => t.name === 'V1').id;
    const c = p.clips.filter((x) => x.trackId === v1 && x.name === 'clipA.mp4').sort((a, b) => a.start - b.start)[1];
    return { id: c.id, in: c.in, zoom: s.zoom };
  });
  await sleep(300);
  const box = await page.locator(`[data-clip="${info.id}"]`).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + info.zoom * 0.5, box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(box.x + box.width / 2 + info.zoom, box.y + box.height / 2, { steps: 4 });
  await shot('08-slip');
  await page.mouse.up();
  const after = await page.evaluate((id) => { const s = window.__myvideo.useStore.getState(); s.set({ tool: 'select' }); const c = s.project.clips.find((x) => x.id === id); const linked = s.project.clips.find((x) => x.linkId && x.linkId === c.linkId && x.id !== id); return [c.in, c.start, linked && linked.in]; }, info.id);
  console.log('slip in before', info.in, 'after [in,start,linkedIn]', after);
  // transition length drag: the dissolve on clipB (1s) -> drag its handle +0.5s
  const tr = await page.evaluate(() => { const p = window.__myvideo.useStore.getState().project; const c = p.clips.find((x) => x.transitionIn && x.transitionIn.type === 'dissolve'); return { id: c.id, d: c.transitionIn.duration }; });
  const h = await page.locator(`[data-clip="${tr.id}"] [data-trans]`).boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + info.zoom * 0.5, h.y + h.height / 2, { steps: 5 });
  await page.mouse.up();
  const d2 = await page.evaluate((id) => window.__myvideo.useStore.getState().project.clips.find((x) => x.id === id).transitionIn.duration, tr.id);
  console.log('transition length', tr.d, '->', d2);
  await page.evaluate(() => { const s = window.__myvideo.useStore.getState(); s.undo(); s.undo(); });
}

// source viewer + 3-point insert (F9)
await page.evaluate(() => {
  const s = window.__myvideo.useStore.getState();
  s.set({ page: 'edit', selection: [] });
  s.openInSource(s.project.media.find((m) => m.name === 'clipB.mp4').id);
  window.__myvideo.useStore.setState({ sourceIn: 1, sourceOut: 3, playhead: 2 });
});
await sleep(1000);
await shot('04-source');
const before = await page.evaluate(() => window.__myvideo.useStore.getState().project.clips.length);
await page.keyboard.press('F9');
await sleep(300);
const ins = await page.evaluate(() => {
  const p = window.__myvideo.useStore.getState().project;
  const v1 = p.tracks.find((t) => t.name === 'V1').id;
  return p.clips.filter((c) => c.trackId === v1).sort((a, b) => a.start - b.start).map((c) => `${c.name}@${c.start.toFixed(2)}+${c.duration.toFixed(2)} in${c.in.toFixed(2)}`);
});
console.log('after F9 insert (clips', before, '->', ins.length, '):', ins.join(' | '));
// audio fx + freeze frame
await page.evaluate(async () => {
  const s = window.__myvideo.useStore.getState();
  const music = s.project.clips.find((c) => c.name === 'music.wav');
  s.updateClip(music.id, { audioFx: { low: 3, mid: -2, high: 4, comp: 0.6, denoise: 0.3 } });
  const b = s.project.clips.find((c) => c.name === 'clipB.mp4' && c.start > 5 && s.project.tracks.find((t) => t.id === c.trackId).kind === 'video');
  await window.__myvideo.freezeFrame(b.id, b.start + 1);
});
console.log('after freeze:', await page.evaluate(() => {
  const p = window.__myvideo.useStore.getState().project;
  const v1 = p.tracks.find((t) => t.name === 'V1').id;
  return p.clips.filter((c) => c.trackId === v1).sort((a, b) => a.start - b.start).map((c) => `${c.name}@${c.start.toFixed(1)}`).join(' | ');
}));
// reverse clip (render-in-place), then show the History tab and skim a media thumbnail
const rev = await page.evaluate(async () => {
  const M = window.__myvideo;
  const p = M.useStore.getState().project;
  const v1 = p.tracks.find((t) => t.name === 'V1').id;
  const c = p.clips.filter((x) => x.trackId === v1 && x.name === 'clipC.mov')[0];
  await M.reverseClip(c.id);
  const q = M.useStore.getState().project;
  const r = q.clips.find((x) => x.id === c.id);
  const m = q.media.find((x) => x.id === r.mediaId);
  return { name: r.name, in: r.in, dur: r.duration, media: m.name, mdur: m.duration, status: m.status };
});
console.log('reverse', JSON.stringify(rev));
await page.evaluate(() => window.__myvideo.useStore.setState({ page: 'edit' }));
await page.getByRole('button', { name: 'History', exact: true }).click();
await sleep(300);
const card = page.locator('.media-card').first();
await page.getByRole('button', { name: 'Media Pool', exact: true }).click().catch(() => {});
await page.getByRole('button', { name: 'History', exact: true }).click();
await shot('12-history');
await page.getByRole('button', { name: 'Media Pool', exact: true }).click();
const tb = await page.locator('.media-card .media-thumb').first().boundingBox();
await page.mouse.move(tb.x + tb.width * 0.7, tb.y + tb.height / 2);
await sleep(300);
console.log('skim', await page.locator('.media-skim-tc').first().textContent());
await shot('13-skim');
void card;
// keyframe: fade the title's opacity and zoom
await page.evaluate(() => {
  const s = window.__myvideo.useStore.getState();
  const t = s.project.clips.find((c) => c.kind === 'title');
  s.updateClip(t.id, { keyframes: { scale: [{ t: 0, v: 0.5, ease: 'linear' }, { t: 3, v: 1.5, ease: 'linear' }] } });
  s.set({ viewerMode: 'timeline', playhead: 3.5, selection: [t.id] });
});
await sleep(800);
await shot('05-keyframes');

// export
const outFile = path.join(outDir, 'export.mp4');
const t0 = Date.now();
const res = await page.evaluate(async (o) => {
  const s = window.__myvideo.useStore.getState();
  const p = s.project;
  const dur = p.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
  try {
    await window.__myvideo.exportProject(p, { outPath: o, height: 540, codec: 'h264', quality: 'medium', rangeStart: 0, rangeEnd: dur }, () => {}, { cancelled: false });
    return 'ok';
  } catch (e) { return 'ERR ' + e.message; }
}, outFile);
console.log('export', res, ((Date.now() - t0) / 1000).toFixed(1) + 's');
// render queue: two short jobs, second one loudness-normalized to -14 LUFS
const q1 = path.join(outDir, 'queue1.mp4'), q2 = path.join(outDir, 'queue2.mp4');
const qres = await page.evaluate(async ([a, b]) => {
  const M = window.__myvideo;
  const p = M.useStore.getState().project;
  const q = M.useQueue.getState();
  q.add({ name: 'q1', summary: '', project: p, opts: { outPath: a, height: 360, codec: 'h264', quality: 'low', rangeStart: 0, rangeEnd: 3 } });
  q.add({ name: 'q2', summary: '', project: p, opts: { outPath: b, height: 360, codec: 'h264', quality: 'low', rangeStart: 0, rangeEnd: 8, loudness: -14 } });
  M.useStore.setState({ page: 'deliver' });
  await M.runQueue();
  return M.useQueue.getState().jobs.map((j) => j.status + (j.message ? ':' + j.message : ''));
}, [q1, q2]);
console.log('render queue', JSON.stringify(qres));
await shot('10-render-queue');
// M18: stabilize, export still, audio-only export through the queue
const m18 = await page.evaluate(async ([still, wav]) => {
  const M = window.__myvideo;
  const s = M.useStore.getState();
  const p = s.project;
  const v1 = p.tracks.find((t) => t.name === 'V1').id;
  const c = p.clips.filter((x) => x.trackId === v1 && x.name.startsWith('clipB')).sort((a, b) => a.start - b.start)[0];
  await M.stabilizeClip(c.id);
  const after = M.useStore.getState().project.clips.find((x) => x.id === c.id);
  M.useStore.setState({ page: 'edit', playhead: 1.5 });
  const stillPath = await M.exportStill(still);
  const q = M.useQueue.getState();
  q.add({ name: 'wav', summary: '', project: M.useStore.getState().project, opts: { outPath: wav, height: 360, codec: 'wav', quality: 'high', rangeStart: 0, rangeEnd: 6, loudness: -16 } });
  await M.runQueue();
  return { stabilized: after.name, still: stillPath, wav: M.useQueue.getState().jobs.at(-1).status + ':' + (M.useQueue.getState().jobs.at(-1).message || '') };
}, [path.join(outDir, 'still.png'), path.join(outDir, 'mix.wav')]);
console.log('m18', JSON.stringify(m18));
// M19: hue curves (real clicks) and multiple timelines
await page.evaluate(() => { const s = window.__myvideo.useStore.getState(); const p = s.project; const c = p.clips.find((x) => x.name.startsWith('clipA') && p.tracks.find((t) => t.id === x.trackId).kind === 'video'); s.set({ page: 'color', selection: [c.id], playhead: c.start + 0.5 }); });
await sleep(500);
await page.getByRole('button', { name: 'Curves', exact: true }).click();
await page.getByRole('button', { name: /^Hue vs Sat/ }).first().click();
await page.evaluate(() => { const s = window.__myvideo.useStore.getState(); const id = s.selection[0]; const flat = [[0, 0.5], [1, 0.5]]; s.updateGrade(id, { hueCurves: { hueHue: flat, hueSat: [[0, 0.5], [0.33, 0.0], [0.66, 0.5], [1, 0.5]], hueLum: flat } }); });
await sleep(700);
await shot('14-hue-curves');
const tl = await page.evaluate(() => {
  const s = window.__myvideo.useStore.getState();
  const before = s.project.clips.length;
  s.newTimeline('Short version');
  const mid = window.__myvideo.useStore.getState().project.clips.length;
  const list = (window.__myvideo.useStore.getState().project.timelines || []).map((t) => t.name);
  const first = window.__myvideo.useStore.getState().project.timelines[0].id;
  window.__myvideo.useStore.getState().switchTimeline(first);
  return { before, emptyNew: mid, inactive: list, back: window.__myvideo.useStore.getState().project.clips.length, active: window.__myvideo.useStore.getState().project.activeTimelineName };
});
console.log('timelines', JSON.stringify(tl));
await page.evaluate(() => window.__myvideo.useStore.setState({ page: 'edit' }));
await page.locator('.tl-switcher').click();
await sleep(300);
await shot('15-timelines');
await page.keyboard.press('Escape');
// M20: animated exposure on a clip + track fx, then export a short range
const m20 = await page.evaluate(async (o) => {
  const M = window.__myvideo;
  const s = M.useStore.getState();
  const p = s.project;
  const c = p.clips.find((x) => x.mediaId && p.tracks.find((t) => t.id === x.trackId).kind === 'video');
  s.updateClip(c.id, { keyframes: { ...(c.keyframes || {}), 'c.exposure': [{ t: 0, v: -2, ease: 'linear' }, { t: Math.min(1.5, c.duration), v: 1, ease: 'linear' }] } });
  const a1 = p.tracks.find((t) => t.kind === 'audio');
  s.updateTrack(a1.id, { fx: { eqLow: 4, eqMid: 0, eqHigh: -3, comp: 0.4, hpf: true } });
  M.useStore.setState({ page: 'audio' });
  const proj = M.useStore.getState().project;
  try { await M.exportProject(proj, { outPath: o, height: 360, codec: 'h264', quality: 'low', rangeStart: c.start, rangeEnd: c.start + 2 }, () => {}, { cancelled: false }); return 'ok'; } catch (e) { return 'ERR ' + e.message; }
}, path.join(outDir, 'm20.mp4'));
console.log('m20 export', m20);
await sleep(500);
await shot('16-track-fx');
// M21: proxy toggle and on-demand optimized media (real right-click menu)
await page.evaluate(() => window.__myvideo.useStore.setState({ page: 'edit' }));
await page.getByRole('button', { name: 'Media Pool', exact: true }).click().catch(() => {});
await page.locator('.media-card', { hasText: 'clipA.mp4' }).first().click({ button: 'right' });
await page.getByText(/^Generate Optimized Media/).first().click();
await page.waitForFunction(() => { const m = window.__myvideo.useStore.getState().project.media.find((x) => x.name === 'clipA.mp4'); return m && m.proxyPath && m.status === 'ready'; }, null, { timeout: 60000 }).catch(() => {});
const opt = await page.evaluate(() => { const m = window.__myvideo.useStore.getState().project.media.find((x) => x.name === 'clipA.mp4'); return { proxy: (m.proxyPath || '').split('/').pop(), optional: m.proxyOptional, status: m.status }; });
await page.getByRole('button', { name: 'Proxy', exact: true }).click();
const useP = await page.evaluate(() => window.__myvideo.useStore.getState().useProxies);
console.log('optimized', JSON.stringify(opt), 'useProxies after toggle', useP);
await shot('17-optimized');
// M22: keyboard power tools (real key presses): nudge, trim to playhead, match frame
await page.evaluate(() => { const s = window.__myvideo.useStore.getState(); const p = s.project; const v1 = p.tracks.find((t) => t.name === 'V1').id; const c = p.clips.filter((x) => x.trackId === v1).sort((a, b) => a.start - b.start)[1]; s.set({ page: 'edit', viewerMode: 'timeline', selection: [c.id], playhead: c.start + 0.5 }); window.__m22 = c.id; });
await page.locator('.tl-lanes').hover();
const getC = () => page.evaluate(() => { const c = window.__myvideo.useStore.getState().project.clips.find((x) => x.id === window.__m22); return c ? `${c.start.toFixed(3)}+${c.duration.toFixed(3)} in${c.in.toFixed(3)}` : 'gone'; });
const k0 = await getC();
await page.keyboard.press('.');
const k1 = await getC();
await page.keyboard.press('f');
await sleep(800);
const mf0 = await page.evaluate(() => { const s = window.__myvideo.useStore.getState(); const c = s.project.clips.find((x) => x.id === window.__m22); return { mode: s.viewerMode, src: s.project.media.find((m) => m.id === s.sourceMediaId)?.name, in: s.sourceIn, out: s.sourceOut, clipIn: c.in, clipName: c.name }; });
await shot('18-match-frame');
const mf = mf0;
await page.evaluate(() => window.__myvideo.useStore.setState({ viewerMode: 'timeline' }));
await page.locator('.tl-lanes').hover();
await page.keyboard.press(']');
const k2 = await getC();
console.log('m22', k0, '| nudge', k1, '| trim end', k2, '| match frame', JSON.stringify(mf));
await page.evaluate(() => { const s = window.__myvideo.useStore.getState(); s.undo(); s.undo(); window.__myvideo.useStore.setState({ viewerMode: 'timeline' }); });
// M23: speed ramp via the Inspector (real select), then export the ramped clip
await page.evaluate(() => { const s = window.__myvideo.useStore.getState(); const p = s.project; const v1 = p.tracks.find((t) => t.name === 'V1').id; const c = p.clips.filter((x) => x.trackId === v1 && x.name.startsWith('clipA')).sort((a, b) => b.duration - a.duration)[0]; s.set({ page: 'edit', viewerMode: 'timeline', selection: [c.id], playhead: c.start + 0.2 }); window.__m23 = c.id; });
await sleep(500);
const before23 = await page.evaluate(() => { const c = window.__myvideo.useStore.getState().project.clips.find((x) => x.id === window.__m23); return c.duration; });
const rampSel = page.locator('.select-row').filter({ hasText: 'Speed ramp' }).locator('select').first();
await rampSel.selectOption({ label: 'Slow-mo in the middle (100→25→100%)' });
await sleep(500);
await shot('19-speed-ramp');
const m23 = await Promise.race([page.evaluate(async (o) => {
  const M = window.__myvideo;
  const c = M.useStore.getState().project.clips.find((x) => x.id === window.__m23);
  const p = M.useStore.getState().project;
  const inRange = p.clips.filter((x) => x.start < c.start + c.duration && x.start + x.duration > c.start).map((x) => ({ n: x.name, k: x.kind, s: x.start, d: x.duration, in: x.in, sp: x.speed, keys: x.speedKeys, tr: x.transition, kf: Object.keys(x.keyframes || {}) }));
  window.__m23prog = null; window.__m23info = inRange;
  const sig = { cancelled: false }; window.__m23sig = sig;
  try { await M.exportProject(p, { outPath: o, height: 360, codec: 'h264', quality: 'low', rangeStart: c.start, rangeEnd: c.start + c.duration }, (pr) => { window.__m23prog = pr; }, sig); } catch (e) { return { err: e.message }; }
  return { keys: (c.speedKeys || []).length, dur: c.duration };
}, path.join(outDir, 'ramp.mp4')), sleep(90000).then(() => null)]);
if (!m23) { console.log('m23 TIMEOUT', JSON.stringify(await page.evaluate(() => ({ prog: window.__m23prog, info: window.__m23info })))); await page.evaluate(() => { window.__m23sig.cancelled = true; }); }
console.log('m23 ramp before', before23, 'after', JSON.stringify(m23));

// ---- M24 / M25: generated extra media (green screen, scene cuts + silence) ----
{
  const { execFileSync } = await import('child_process');
  const ff = path.join(process.cwd(), 'node_modules/ffmpeg-static/ffmpeg');
  const extra = path.join(outDir, 'extra'); fs.mkdirSync(extra, { recursive: true });
  const gs = path.join(extra, 'greenscreen.mp4'), sc = path.join(extra, 'scenes.mp4');
  execFileSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x00ff00:s=640x360:d=3:r=30', '-vf', 'drawbox=x=220:y=110:w=200:h=140:color=white:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', gs]);
  execFileSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=1.5:r=30', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=1.5:r=30', '-f', 'lavfi', '-i', 'testsrc=s=320x180:d=1.5:r=30',
    '-f', 'lavfi', '-i', 'aevalsrc=if(between(t\\,1.6\\,2.9)\\,0\\,0.5*sin(2*PI*440*t)):s=48000:d=4.5', '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]', '-map', '[v]', '-map', '3:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', sc]);
  const px = (png, x, y) => [...execFileSync(ff, ['-v', 'error', '-i', png, '-vf', `crop=1:1:${x}:${y},format=rgb24`, '-f', 'rawvideo', '-'])];
  await page.evaluate((f) => { const s = window.__myvideo.useStore.getState(); s.newProject(); window.__myvideo.useStore.getState().importPaths(f); }, [path.join(mediaDir, 'clipA.mp4'), path.join(mediaDir, 'music.wav'), gs, sc]);
  await page.waitForFunction(() => { const m = window.__myvideo.useStore.getState().project.media; return m.length === 4 && m.every((x) => x.status === 'ready' || x.status === 'error'); }, null, { timeout: 120000 });
  // M24 keyer: clipA on V1, green screen on V2 above it, key it with the Inspector's Green preset
  await page.evaluate(() => {
    const s = window.__myvideo.useStore.getState(); const p = s.project; const by = (n) => p.media.find((m) => m.name === n).id;
    const v1 = p.tracks.find((t) => t.name === 'V1').id, v2 = p.tracks.find((t) => t.name === 'V2').id;
    s.addMediaToTimeline(by('clipA.mp4'), { trackId: v1, time: 0 });
    window.__myvideo.useStore.getState().addMediaToTimeline(by('greenscreen.mp4'), { trackId: v2, time: 0 });
    const g = window.__myvideo.useStore.getState().project.clips.find((c) => c.name === 'greenscreen.mp4' && c.trackId === v2);
    window.__myvideo.useStore.getState().set({ page: 'edit', viewerMode: 'timeline', selection: [g.id], playhead: 1 }); window.__gs = g.id;
  });
  await sleep(800);
  const k0 = path.join(outDir, 'key-before.png'), k1 = path.join(outDir, 'key-after.png'), k2 = path.join(outDir, 'fx.png');
  await page.evaluate((o) => window.__myvideo.exportStill(o), k0);
  await page.locator('.section-head').filter({ hasText: 'Keyer' }).click();
  await page.locator('.section-body button', { hasText: /^Green$/ }).first().click();
  await sleep(800);
  await shot('20-keyer');
  await page.evaluate((o) => window.__myvideo.exportStill(o), k1);
  const keyed = await page.evaluate(() => window.__myvideo.useStore.getState().project.clips.find((c) => c.id === window.__gs).keyer);
  const before = px(k0, 100, 100), after = px(k1, 100, 100), box = px(k1, 960, 540);
  console.log('m24 keyer', JSON.stringify(keyed), 'corner before', before, 'after', after, 'box', box, (before[1] > 200 && before[0] < 60 && after[0] > 230 && after[1] < 40 && box[0] > 200) ? 'KEY OK' : 'KEY FAIL');
  await page.evaluate(() => window.__myvideo.useStore.getState().updateClip(window.__gs, { vfx: { glow: 0.6, pixelate: 24, aberration: 0.5, mirror: 'h' } }));
  await sleep(500);
  await page.evaluate((o) => window.__myvideo.exportStill(o), k2);
  console.log('m24 fx still', fs.existsSync(k2) ? fs.statSync(k2).size : 'missing');
  // M25 scene cuts via the real context menu, then remove silences
  await page.evaluate(() => {
    const s = window.__myvideo.useStore.getState(); const p = s.project; const v1 = p.tracks.find((t) => t.name === 'V1').id;
    s.addMediaToTimeline(p.media.find((m) => m.name === 'scenes.mp4').id, { trackId: v1, time: 12 });
    const c = window.__myvideo.useStore.getState().project.clips.find((x) => x.name === 'scenes.mp4' && x.trackId === v1);
    window.__sc = c.id; window.__myvideo.useStore.getState().set({ selection: [c.id], playhead: 12.5 });
  });
  await sleep(500);
  const scId = await page.evaluate(() => window.__sc);
  await page.locator(`[data-clip="${scId}"]`).click({ button: 'right' });
  await page.locator('.ctx-menu .menu-item', { hasText: 'Detect Scene Cuts' }).click();
  await page.waitForFunction(() => window.__myvideo.useStore.getState().project.clips.filter((x) => x.name.startsWith('scenes') && x.kind === 'media').length > 2, null, { timeout: 60000 }).catch(() => {});
  const cuts = await page.evaluate(() => window.__myvideo.useStore.getState().project.clips.filter((x) => x.name.startsWith('scenes')).map((x) => `${x.kind === 'media' ? '' : x.kind}${x.start.toFixed(2)}+${x.duration.toFixed(2)}`).sort().join(' '));
  console.log('m25 scene cuts', cuts);
  await page.evaluate(() => window.__myvideo.useStore.getState().undo());
  const dur0 = await page.evaluate(() => { const p = window.__myvideo.useStore.getState().project; return Math.max(...p.clips.map((c) => c.start + c.duration)); });
  await page.evaluate(() => window.__myvideo.removeSilences(window.__sc));
  await sleep(500);
  const dur1 = await page.evaluate(() => { const p = window.__myvideo.useStore.getState().project; return Math.max(...p.clips.map((c) => c.start + c.duration)); });
  console.log('m25 remove silences: end', dur0.toFixed(2), '->', dur1.toFixed(2));
  // Close all gaps on V1 (gap between clipA and scenes) via the track header menu
  await page.evaluate(() => window.__myvideo.useStore.getState().closeAllGaps(window.__myvideo.useStore.getState().project.tracks.find((t) => t.name === 'V1').id));
  const v1after = await page.evaluate(() => { const p = window.__myvideo.useStore.getState().project; const v1 = p.tracks.find((t) => t.name === 'V1').id; return p.clips.filter((c) => c.trackId === v1).sort((a, b) => a.start - b.start).map((c) => `${c.name}@${c.start.toFixed(2)}+${c.duration.toFixed(2)}`).join(' | '); });
  console.log('m25 close gaps V1:', v1after);
  // Auto-duck: music on A2 ducks under the clips' own audio on A1; audio-only export must finish
  await page.evaluate(() => {
    const s = window.__myvideo.useStore.getState(); const p = s.project; const a2 = p.tracks.find((t) => t.name === 'A2').id;
    s.addMediaToTimeline(p.media.find((m) => m.name === 'music.wav').id, { trackId: a2, time: 0 });
    s.commit((q) => ({ ...q, tracks: q.tracks.map((t) => (t.id === a2 ? { ...t, duck: { amount: 12 } } : t)) }));
  });
  const duck = await Promise.race([page.evaluate(async (o) => {
    const M = window.__myvideo; const p = M.useStore.getState().project;
    try { await M.exportProject(p, { outPath: o, height: 360, codec: 'wav', quality: 'low', rangeStart: 0, rangeEnd: 8 }, () => {}, { cancelled: false }); } catch (e) { return 'err ' + e.message; }
    return 'ok';
  }, path.join(outDir, 'duck.wav')), sleep(90000).then(() => 'TIMEOUT')]);
  console.log('m25 duck export', duck, fs.existsSync(path.join(outDir, 'duck.wav')) ? fs.statSync(path.join(outDir, 'duck.wav')).size : 'missing');
  await page.evaluate(() => window.__myvideo.useStore.getState().set({ page: 'audio' }));
  await sleep(800);
  await shot('21-audio-duck');
  await page.evaluate(() => window.__myvideo.useStore.getState().set({ page: 'edit' }));
}

// ---- M26: social version (9:16) with smart reframe, then back to the original timeline ----
{
  const tl0 = await page.evaluate(() => window.__myvideo.useStore.getState().project.activeTimelineId);
  await page.evaluate(() => window.__myvideo.useStore.getState().set({ playhead: 2 }));
  const stats = await Promise.race([page.evaluate(() => window.__myvideo.createSocialVersion('9:16')), sleep(90000).then(() => 'TIMEOUT')]);
  await sleep(800);
  const sv = await page.evaluate(() => { const p = window.__myvideo.useStore.getState().project; const v = p.clips.filter((c) => c.kind === 'media' && p.tracks.find((t) => t.id === c.trackId).kind === 'video'); return { size: `${p.width}x${p.height}`, name: p.activeTimelineName, scales: v.map((c) => +c.transform.scale.toFixed(2)), xs: v.map((c) => Math.round(c.transform.x)), keys: v.map((c) => (c.keyframes?.x || []).length) }; });
  console.log('m26 social', JSON.stringify(stats), JSON.stringify(sv));
  await shot('22-social-9x16');
  await page.evaluate((id) => { const s = window.__myvideo.useStore.getState(); s.switchTimeline(id || s.project.timelines.find((t) => t.name === 'Timeline 1').id); }, tl0);
  await sleep(500);
  console.log('m26 back to original size', await page.evaluate(() => { const p = window.__myvideo.useStore.getState().project; return `${p.width}x${p.height}`; }));
}

// ---- M27: Deliver social preset offers to make a vertical version; narrow-window layout ----
{
  await page.evaluate(() => window.__myvideo.useStore.getState().set({ page: 'deliver' }));
  await sleep(600);
  await page.locator('.preset', { hasText: 'Vertical 9:16' }).click();
  await sleep(300);
  const notice = await page.locator('.social-notice').count();
  await shot('23-deliver-social');
  await page.locator('.social-notice button', { hasText: 'Not now' }).click();
  console.log('m27 social preset notice', notice, 'after dismiss', await page.locator('.social-notice').count());
  await page.setViewportSize?.({ width: 1280, height: 800 });
  await page.evaluate(() => window.__myvideo.useStore.getState().set({ page: 'audio' }));
  await sleep(800);
  await shot('24-audio-1280');
  const wrapped = await page.evaluate(() => [...document.querySelectorAll('.viewer-head')].map((h) => h.scrollHeight > h.clientHeight + 2));
  console.log('m27 viewer header wraps', JSON.stringify(wrapped));
  await page.evaluate(() => window.__myvideo.useStore.getState().set({ page: 'edit' }));
}
console.log('console errors:', errors.length ? errors.slice(0, 10).join('\n') : 'none');
await app.close();
