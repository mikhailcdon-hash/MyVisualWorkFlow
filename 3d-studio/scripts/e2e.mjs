// End-to-end smoke test: serves the built app, drives it in headless
// Chromium and saves screenshots. Usage: npm run build && node scripts/e2e.mjs [outDir]
import { chromium } from 'playwright-core';
import { serve } from './serve.mjs';
import path from 'path';
import fs from 'fs';
const PORT = 4175;

const out = path.resolve(process.argv[2] || 'e2e-out');
fs.mkdirSync(out, { recursive: true });
const server = await serve(path.resolve('dist'), PORT);
const exe = process.env.CHROMIUM_PATH || (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch({ executablePath: exe, channel: exe ? undefined : 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 960 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) failures++; };
const shot = async (name) => { await page.waitForTimeout(400); await page.screenshot({ path: path.join(out, name + '.png') }); };
const S = (fn, arg) => page.evaluate(fn, arg);

try {
  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForSelector('.viewport-canvas');
  await page.waitForTimeout(1200);
  await shot('01-start');
  check(await S(() => Object.keys(window.__facet.store.getState().doc.objects).length === 1), 'starter scene has one object');

  // add shapes via the library
  await page.click('.shape:has-text("Cylinder")');
  await page.click('.shape:has-text("Sphere")');
  const n = await S(() => Object.keys(window.__facet.store.getState().doc.objects).length);
  check(n === 3, 'library adds shapes');

  // move the sphere with the properties panel (type a value)
  await S(() => {
    const s = window.__facet.store.getState();
    const id = s.active;
    const o = s.doc.objects[id];
    s.runOp({ label: 'move', apply: (doc) => ({ doc: { ...doc, objects: { ...doc.objects, [id]: { ...o, t: { ...o.t, p: [25, 0, 10] } } } } }) }, {});
  });
  await shot('02-shapes');

  // undo / redo
  await page.keyboard.press('Control+z');
  let p = await S(() => { const s = window.__facet.store.getState(); return s.doc.objects[s.active].t.p[0]; });
  check(p !== 25, 'undo restores position');
  await page.keyboard.press('Control+Shift+z');
  p = await S(() => { const s = window.__facet.store.getState(); return s.doc.objects[s.active].t.p[0]; });
  check(p === 25, 'redo re-applies');

  // make the sphere a hole and combine with the box
  await S(() => {
    const s = window.__facet.store.getState();
    const ids = s.doc.order;
    s.select([ids[0], ids[2]]);
  });
  await page.keyboard.press('Shift+H');
  await S(() => { const s = window.__facet.store.getState(); s.select([s.doc.order[0], s.doc.order[2]]); s.set({ active: s.doc.order[0] }); });
  // the first is the box: un-hole it
  await S(() => { const s = window.__facet.store.getState(); const id = s.doc.order[0]; const o = s.doc.objects[id]; s.runOp({ label: 'x', apply: (d) => ({ doc: { ...d, objects: { ...d.objects, [id]: { ...o, hole: false } } } }) }, {}); });
  await shot('03-hole');
  await page.keyboard.press('Control+g');
  const after = await S(() => Object.keys(window.__facet.store.getState().doc.objects).length);
  check(after === 2, 'combine merges box and hole');
  await shot('04-combined');

  // edit mode on the cylinder: select top face, extrude
  await S(() => { const s = window.__facet.store.getState(); const id = s.doc.order.find((i) => s.doc.objects[i].prim?.kind === 'cylinder'); s.select([id]); });
  await page.keyboard.press('Tab');
  check(await S(() => window.__facet.store.getState().mode === 'edit'), 'Tab enters edit mode');
  await page.keyboard.press('3');
  await S(() => {
    const s = window.__facet.store.getState();
    const m = s.doc.objects[s.active].mesh;
    const top = m.f.findIndex((f) => f.length > 4 && f.every((v) => m.v[v * 3 + 2] > 0));
    s.setEditSel({ verts: [], edges: [], faces: [top] });
  });
  await page.keyboard.press('Shift+E');
  const facesAfter = await S(() => { const s = window.__facet.store.getState(); return s.doc.objects[s.active].mesh.f.length; });
  check(facesAfter === 48 + 2 + 48, 'extrude adds side faces');
  await shot('05-edit-extrude');
  check(await page.isVisible('.adjust'), 'adjust-last-operation panel shows');
  await page.keyboard.press('i');
  await shot('06-inset');
  await page.keyboard.press('Tab');

  // modifiers: subdivision on a new box
  await page.click('.shape:has-text("Box")');
  await S(() => window.__facet.store.getState().set({ rightTab: 'modifiers' }));
  await page.selectOption('.add-mod select', 'subdivision');
  await shot('07-modifier');
  check(await S(() => { const s = window.__facet.store.getState(); return s.doc.objects[s.active].modifiers.length === 1; }), 'modifier added');

  // shading modes + quad view
  await S(() => window.__facet.store.getState().set({ shading: 'material' }));
  await shot('08-material');
  await S(() => window.__facet.store.getState().set({ layout: 'quad' }));
  await shot('09-quad');
  await S(() => window.__facet.store.getState().set({ layout: 'single', shading: 'solid' }));

  // export / print check dialogs
  await S(() => window.__facet.store.getState().set({ dialog: 'printCheck' }));
  await shot('10-printcheck');
  await S(() => window.__facet.store.getState().set({ dialog: 'shortcuts' }));
  await shot('11-shortcuts');
  await page.keyboard.press('Escape');

  // rendered mode (path tracer) – just make sure it doesn't crash
  await S(() => window.__facet.store.getState().set({ shading: 'render' }));
  await page.waitForTimeout(1500);
  check(await S(() => window.__facet.engine.renderSamples) >= 1, 'rendered mode draws');
  await shot('12-render');
  await S(() => window.__facet.store.getState().set({ shading: 'solid' }));
} catch (e) {
  console.log('FAIL exception', e);
  failures++;
}
const relevant = errors.filter((e) => !/GPU stall|swiftshader|WebGL: INVALID|favicon/i.test(e));
check(relevant.length === 0, `no console errors${relevant.length ? ': ' + relevant.slice(0, 5).join(' | ') : ''}`);
await browser.close();
server.close();
console.log(failures ? `${failures} check(s) failed` : 'All checks passed');
process.exit(failures ? 1 : 0);
