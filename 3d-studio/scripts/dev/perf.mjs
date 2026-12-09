import { chromium } from 'playwright-core';
import { serve } from '../serve.mjs';
const server = await serve('/home/user/facet/dist', 4177);
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 960 } });
page.on('pageerror', (e) => console.log('[pageerror]', String(e)));
await page.goto('http://localhost:4177/?empty');
await page.waitForTimeout(1500);
const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
const r = await page.evaluate(async () => {
  const { formats, store } = window.__facet;
  // build a binary STL of a dense sphere (~400k triangles)
  const N = 450, M = 450; const tris = [];
  const P = (i, j) => { const t = Math.PI * i / N, p = 2 * Math.PI * j / M; return [50 * Math.sin(t) * Math.cos(p), 50 * Math.sin(t) * Math.sin(p), 50 * Math.cos(t)]; };
  for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) { const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1); if (i > 0) tris.push([a, b, d]); if (i < N - 1) tris.push([b, c, d]); }
  const buf = new ArrayBuffer(84 + tris.length * 50); const dv = new DataView(buf); dv.setUint32(80, tris.length, true);
  let o = 84; for (const t of tris) { o += 12; for (const v of t) for (const x of v) { dv.setFloat32(o, x, true); o += 4; } o += 2; }
  const t0 = performance.now();
  const res = await formats.importFile('big.stl', buf);
  const t1 = performance.now();
  // go through the app's import path (adds + renders)
  const t2 = performance.now();
  await window.__facet.actions.importData('big2.stl', buf);
  const t3 = performance.now();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const t4 = performance.now();
  // drag-like transform update cost
  const st = store.getState(); const id = st.active;
  await new Promise((r) => setTimeout(r, 200));
  window.__startProfile = true;
  const t5 = performance.now();
  st.runOp(window.__facet.ops.setTransform, { ids: [id], t: [{ ...st.doc.objects[id].t, p: [10, 0, 50] }] });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const t6 = performance.now();
  return { tris: tris.length, parseMs: Math.round(t1 - t0), verts: res.objects[0].mesh.v.length / 3, faces: res.objects[0].mesh.f.length, appImportMs: Math.round(t3 - t2), firstFrameMs: Math.round(t4 - t3), moveMs: Math.round(t6 - t5) };
});
console.log(r);
// profile the move separately
await cdp.send('Profiler.start');
await page.evaluate(async () => { const { store, ops } = window.__facet; const st = store.getState(); const id = st.active; for (let i = 0; i < 3; i++) { st.runOp(ops.setTransform, { ids: [id], t: [{ ...store.getState().doc.objects[id].t, p: [10 + i, 0, 50] }] }); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); } });
const { profile } = await cdp.send('Profiler.stop');
const self = new Map(); const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const dt = profile.timeDeltas; const samples = profile.samples;
for (let i = 0; i < samples.length; i++) { const n = byId.get(samples[i]); const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber}`; self.set(k, (self.get(k) || 0) + (dt[i] || 0)); }
console.log([...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `${(v / 1000).toFixed(0)}ms ${k}`).join('\n'));
await browser.close(); server.close();
