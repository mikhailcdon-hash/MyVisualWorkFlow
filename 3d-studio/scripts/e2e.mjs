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

  // real mouse: drag the gizmo's X arrow
  await S(() => { const s = window.__facet.store.getState(); s.set({ tool: 'move', shading: 'solid' }); });
  await page.waitForTimeout(300);
  const g = await S(() => {
    const e = window.__facet.engine;
    const r = e.canvas.getBoundingClientRect();
    const p0 = e.projectToScreen(e.pivot.position.clone());
    // find a point along +X that is ~60px away on screen
    let k = 1, p1 = p0;
    for (; k < 1000; k *= 1.2) { p1 = e.projectToScreen(e.pivot.position.clone().add({ x: k, y: 0, z: 0, isVector3: true })); if (Math.hypot(p1.x - p0.x, p1.y - p0.y) > 60) break; }
    return { x0: r.left + p0.x, y0: r.top + p0.y, x1: r.left + p1.x, y1: r.top + p1.y, before: window.__facet.store.getState().doc.objects[window.__facet.store.getState().active].t.p[0] };
  });
  await page.mouse.move(g.x1, g.y1);
  await page.waitForTimeout(100);
  await page.mouse.down();
  await page.mouse.move(g.x1 + (g.x1 - g.x0), g.y1 + (g.y1 - g.y0), { steps: 8 });
  await page.mouse.up();
  const afterX = await S(() => { const s = window.__facet.store.getState(); return s.doc.objects[s.active].t.p[0]; });
  check(afterX > g.before + 1 && Math.abs(afterX - Math.round(afterX)) < 1e-6, `gizmo drag moves along X with snapping (${g.before} -> ${afterX})`);
  check(await S(() => window.__facet.store.getState().history.at(-1).label === 'Move'), 'gizmo drag is one undo step');

  // real mouse: click empty space deselects, click the object selects it again
  const obj = await S(() => { const e = window.__facet.engine; const r = e.canvas.getBoundingClientRect(); const p = e.projectToScreen(e.pivot.position.clone()); return { x: r.left + p.x, y: r.top + p.y, id: window.__facet.store.getState().active }; });
  await page.mouse.click(300, 850);
  check(await S(() => window.__facet.store.getState().selected.length === 0), 'click on empty space deselects');
  await page.mouse.click(obj.x, obj.y);
  check(await S((id) => window.__facet.store.getState().selected[0] === id, obj.id), 'click on object selects it');
  // drag the object itself along the workplane
  const beforeDrag = await S(() => { const s = window.__facet.store.getState(); return [...s.doc.objects[s.active].t.p]; });
  await page.mouse.move(obj.x, obj.y); await page.mouse.down(); await page.mouse.move(obj.x + 120, obj.y + 10, { steps: 6 }); await page.mouse.up();
  const afterDrag = await S(() => { const s = window.__facet.store.getState(); return [...s.doc.objects[s.active].t.p]; });
  check(Math.hypot(afterDrag[0] - beforeDrag[0], afterDrag[1] - beforeDrag[1]) > 5 && Math.abs(afterDrag[2] - beforeDrag[2]) < 1e-6, `dragging an object slides it on the workplane (${beforeDrag.map(Math.round)} -> ${afterDrag.map(Math.round)})`);
  // box select everything
  await page.mouse.move(250, 70); await page.mouse.down(); await page.mouse.move(1270, 920, { steps: 5 }); await page.mouse.up();
  check(await S(() => window.__facet.store.getState().selected.length >= 3), 'box select picks several objects');
  // snap to surface: drag a cylinder onto a box, it sits on top; drag it off, it lands on the workplane
  const ss = await S(() => {
    const { store, engine: e } = window.__facet;
    const st = store.getState();
    const ops = window.__facet.ops;
    st.runOp(ops.addPrimitive, { kind: 'box', at: [300, 300, 0] });
    const boxId = store.getState().active;
    st.runOp(ops.addPrimitive, { kind: 'cylinder', at: [360, 300, 0], params: { r: 5, h: 10 } });
    const cylId = store.getState().active;
    store.getState().select([boxId, cylId]);
    e.frameSelection();
    store.getState().select([cylId]);
    store.getState().set({ tool: 'select' });
    return { boxId, cylId };
  });
  await page.waitForTimeout(400);
  const sp = await S(({ boxId, cylId }) => {
    const { store, engine: e } = window.__facet;
    const d = store.getState().doc;
    const r = e.canvas.getBoundingClientRect();
    const P = (o, dz) => { const v = e.pivot.position.clone().set(o.t.p[0], o.t.p[1], o.t.p[2] + dz); const q = e.projectToScreen(v); return { x: r.left + q.x, y: r.top + q.y }; };
    return { cyl: P(d.objects[cylId], 0), box: P(d.objects[boxId], 10), empty: P(d.objects[cylId], -5) };
  }, ss);
  await page.mouse.move(sp.cyl.x, sp.cyl.y); await page.mouse.down(); await page.mouse.move(sp.box.x, sp.box.y, { steps: 8 }); await page.mouse.up();
  const climb = await S(({ boxId, cylId }) => {
    const d = window.__facet.store.getState().doc;
    const zs = (o, f) => f(...o.mesh.v.filter((_, i) => i % 3 === 2)) + o.t.p[2];
    return { bottom: zs(d.objects[cylId], Math.min), top: zs(d.objects[boxId], Math.max) };
  }, ss);
  check(Math.abs(climb.bottom - climb.top) < 0.2, `shape dragged onto another sits on its top (${climb.bottom.toFixed(2)} vs ${climb.top})`);
  const cyl2 = await S(({ cylId }) => { const { store, engine: e } = window.__facet; const o = store.getState().doc.objects[cylId]; const r = e.canvas.getBoundingClientRect(); const q = e.projectToScreen(e.pivot.position.clone().set(...o.t.p)); return { x: r.left + q.x, y: r.top + q.y }; }, ss);
  await page.mouse.move(cyl2.x, cyl2.y); await page.mouse.down(); await page.mouse.move(sp.empty.x, sp.empty.y, { steps: 8 }); await page.mouse.up();
  const off = await S(({ cylId }) => { const o = window.__facet.store.getState().doc.objects[cylId]; return Math.min(...o.mesh.v.filter((_, i) => i % 3 === 2)) + o.t.p[2]; }, ss);
  check(Math.abs(off) < 0.01, `dragging it off lands it back on the workplane (bottom z ${off.toFixed(2)})`);
  await shot('06b-snap-surface');


  // file formats round trip inside the page (3MF needs the browser's XML parser)
  const rt = await S(async () => {
    const { formats, store } = window.__facet;
    const doc = store.getState().doc;
    const out = {};
    for (const fmt of ['stl', 'obj', '3mf', 'glb', 'ply']) {
      const { data } = await formats.exportScene(doc, null, fmt);
      const buf = typeof data === 'string' ? new TextEncoder().encode(data).buffer : data instanceof Uint8Array ? data.slice().buffer : data;
      const res = await formats.importFile('x.' + fmt, buf);
      out[fmt] = res.objects.length;
    }
    const text = formats.serializeProject(doc);
    const back = formats.parseProject(text);
    out.project = Object.keys(back.objects).length === Object.keys(doc.objects).length;
    return out;
  });
  check(rt.stl >= 1 && rt.obj >= 3 && rt['3mf'] >= 3 && rt.glb >= 3 && rt.ply >= 1 && rt.project, `export/import round trip ${JSON.stringify(rt)}`);
  // SVG import: a ring (circle with a hole) and a filled square become one closed solid
  const svg = await S(async () => {
    const { formats } = window.__facet;
    const text = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><path fill="#000" fill-rule="evenodd" d="M50 10 A40 40 0 1 1 49.9 10 Z M50 30 A20 20 0 1 0 50.1 30 Z"/><rect x="120" y="20" width="60" height="60" fill="red"/><path d="M0 0 L10 10" stroke="#000" fill="none"/></svg>`;
    const res = await formats.importFile('logo.svg', new TextEncoder().encode(text).buffer);
    const m = res.objects[0].mesh;
    const cnt = new Map();
    for (const f of m.f) for (let i = 0; i < f.length; i++) { const a = f[i], b = f[(i + 1) % f.length]; const k = a < b ? a + '_' + b : b + '_' + a; cnt.set(k, (cnt.get(k) || 0) + 1); }
    let open = 0; for (const c of cnt.values()) if (c !== 2) open++;
    let minX = Infinity, maxX = -Infinity; for (let i = 0; i < m.v.length; i += 3) { minX = Math.min(minX, m.v[i]); maxX = Math.max(maxX, m.v[i]); }
    return { n: res.objects.length, faces: m.f.length, open, width: maxX - minX };
  });
  check(svg.n === 1 && svg.faces > 40 && svg.open === 0 && Math.abs(svg.width - 60) < 0.5, `SVG import makes a closed extruded solid ${JSON.stringify(svg)}`);

  // sculpting: add a sphere, sculpt a stroke across it
  await page.keyboard.press('Escape');
  await page.click('.shape:has-text("Geo Sphere")');
  await S(() => window.__facet.engine.frameSelection());
  await page.click('.mode-seg button:has-text("Sculpt")');
  check(await S(() => window.__facet.store.getState().mode === 'sculpt'), 'sculpt mode on');
  const before = await S(() => { const s = window.__facet.store.getState(); return { v: s.doc.objects[s.active].mesh.v.slice(), h: s.history.length }; });
  const c = await S(() => { const e = window.__facet.engine; const r = e.canvas.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.move(c.x - 60, c.y); await page.mouse.down(); await page.mouse.move(c.x + 60, c.y, { steps: 12 }); await page.mouse.up();
  const after2 = await S(() => { const s = window.__facet.store.getState(); return { v: s.doc.objects[s.active].mesh.v, h: s.history.length, label: s.history.at(-1).label }; });
  let moved = 0; for (let i = 0; i < before.v.length; i++) if (Math.abs(before.v[i] - after2.v[i]) > 1e-6) moved++;
  check(moved > 3 && after2.h === before.h + 1 && after2.label === 'Sculpt stroke', `sculpt stroke deforms the mesh as one undo step (${moved} coords moved)`);
  await shot('06b-sculpt');
  await page.click('.sculptbar button:has-text("Add detail")');
  check(await S(() => { const s = window.__facet.store.getState(); return s.doc.objects[s.active].mesh.v.length > 642 * 3; }), 'add detail subdivides');
  await page.keyboard.press('Tab');
  check(await S(() => window.__facet.store.getState().mode === 'object'), 'Tab leaves sculpt mode');

  // 3D text
  await page.click('.shape:has-text("Text")');
  const txt = await S(() => {
    const s = window.__facet.store.getState();
    const o = s.doc.objects[s.active];
    const m = o.mesh;
    const cnt = new Map();
    for (const f of m.f) for (let i = 0; i < f.length; i++) { const a = f[i], b = f[(i + 1) % f.length]; const k = a < b ? a + '_' + b : b + '_' + a; cnt.set(k, (cnt.get(k) || 0) + 1); }
    let open = 0; for (const c of cnt.values()) if (c !== 2) open++;
    return { faces: m.f.length, open, hasText: !!o.text };
  });
  check(txt.hasText && txt.faces > 50 && txt.open === 0, `text makes a closed mesh (${txt.faces} faces, ${txt.open} open edges)`);
  await page.fill('textarea.text.area', 'Facet 3D');
  await shot('07b-text');

  // animation: key at frame 0, move at frame 60 (auto-key), check in-between pose
  await page.click('.viewport canvas', { position: { x: 5, y: 5 } }).catch(() => {});
  await S(() => { const s = window.__facet.store.getState(); const id = Object.keys(s.doc.objects).find((k) => s.doc.objects[k].text); s.select([id]); document.activeElement?.blur(); });
  await page.keyboard.press('Home');
  await page.keyboard.press('k');
  check(await S(() => { const s = window.__facet.store.getState(); return s.doc.objects[s.selected[0]].keys?.length === 1; }), 'K inserts a keyframe');
  const tb = await page.locator('.tl-track').boundingBox();
  await page.mouse.click(tb.x + tb.width * 0.5, tb.y + tb.height / 2);
  check(await S(() => window.__facet.store.getState().frame) === 60, 'clicking the timeline jumps to frame 60');
  const x0 = await S(() => { const s = window.__facet.store.getState(); return s.doc.objects[s.selected[0]].t.p[0]; });
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
  const anim = await S(() => { const s = window.__facet.store.getState(); const o = s.doc.objects[s.selected[0]]; return { keys: o.keys.map((k) => k.frame), x: o.t.p[0] }; });
  check(anim.keys.join() === '0,60' && anim.x > x0 + 10, `auto-key records the move at frame 60 (${JSON.stringify(anim)})`);
  await page.mouse.click(tb.x + tb.width * 0.25, tb.y + tb.height / 2);
  const mid = await S(() => { const s = window.__facet.store.getState(); return s.doc.objects[s.selected[0]].t.p[0]; });
  check(s_between(mid, x0, anim.x), `frame 30 is in between (${x0} < ${mid} < ${anim.x})`);
  await shot('07c-timeline');
  await page.keyboard.press('Home');

  // shading modes + quad view
  await S(() => window.__facet.store.getState().set({ shading: 'material' }));
  await shot('08-material');
  await S(() => window.__facet.store.getState().set({ layout: 'quad' }));
  await shot('09-quad');
  await S(() => window.__facet.store.getState().set({ layout: 'single', shading: 'solid' }));

  // hollow + section view: a hollowed box cut in half shows its walls
  const hol = await S(() => {
    const { store, ops } = window.__facet;
    store.getState().runOp(ops.addPrimitive, { kind: 'box', at: [0, 0, 0], params: { w: 40, d: 40, h: 40 } });
    const id = store.getState().active;
    store.getState().runOp(ops.hollow, { thickness: 3, drain: 6 });
    const o = store.getState().doc.objects[id];
    window.__facet.engine.frameSelection();
    return { label: store.getState().history.at(-1).label, faces: o.mesh.f.length, x: o.t.p[0] };
  });
  check(hol.label === 'Hollow' && hol.faces > 12, `hollow makes an inner wall + drain hole (${hol.faces} faces)`);
  await page.keyboard.press('Alt+KeyX');
  await S((x) => { const s = window.__facet.store.getState(); s.set({ section: { ...s.section, axis: 'y', pos: 0, flip: true } }); s.select([]); }, hol.x);
  await page.waitForTimeout(300);
  check(await page.isVisible('.sectionbar'), 'section view bar shows');
  await shot('09b-section');
  await page.click('.sectionbar button:has-text("Done")');

  // copy / paste and My parts
  const nBefore = await S(() => { const s = window.__facet.store.getState(); const id = Object.keys(s.doc.objects).find((k) => s.doc.objects[k].text); s.select([id]); document.activeElement?.blur(); return Object.keys(s.doc.objects).length; });
  await page.keyboard.press('Control+KeyC');
  await page.keyboard.press('Control+KeyV');
  check(await S(() => Object.keys(window.__facet.store.getState().doc.objects).length) === nBefore + 1, 'copy + paste adds a copy');
  check(await S(() => window.__facet.store.getState().history.at(-1).label) === 'Paste', 'paste is one undo step');
  await page.click('.save-part');
  await page.fill('.modal input.text', 'Name tag');
  await page.click('.modal button.primary');
  await page.waitForSelector('.shape.part');
  check(await page.locator('.shape.part img').count() === 1, 'saved part shows in My parts with a thumbnail');
  await page.click('.shape.part');
  check(await S(() => window.__facet.store.getState().history.at(-1).label) === 'Insert Name tag', 'clicking a saved part inserts it');
  await shot('07d-my-parts');

  // workplane: click the +X side of a box, then a new shape stands on that side
  const wpb = await S(() => {
    const { store, ops, engine: e } = window.__facet;
    store.getState().runOp(ops.addPrimitive, { kind: 'box', at: [-200, 200, 0], params: { w: 40, d: 40, h: 40 } });
    const id = store.getState().active;
    e.frameSelection();
    return id;
  });
  await page.waitForTimeout(300);
  const sidePt = await S((id) => {
    const { store, engine: e } = window.__facet;
    const o = store.getState().doc.objects[id];
    const r = e.canvas.getBoundingClientRect();
    const q = e.projectToScreen(e.pivot.position.clone().set(o.t.p[0] + 20, o.t.p[1] - 5, o.t.p[2]));
    return { x: r.left + q.x, y: r.top + q.y };
  }, wpb);
  await page.keyboard.press('Shift+KeyW');
  await page.mouse.click(sidePt.x, sidePt.y);
  const wp = await S(() => window.__facet.store.getState().workplane);
  check(wp && Math.abs(wp.n[0] - 1) < 1e-3, `workplane tool picks the side face (${JSON.stringify(wp)})`);
  await page.click('.shape[title^="Cylinder"]');
  const onSide = await S(() => { const s = window.__facet.store.getState(); const o = s.doc.objects[s.active]; return { p: o.t.p, r: o.t.r }; });
  check(Math.abs(onSide.p[0] - (-200 + 20 + 10)) < 0.01 && Math.abs(Math.abs(onSide.r[1]) - 90) < 0.01, `new shape stands on the workplane (${JSON.stringify(onSide)})`);
  await shot('09c-workplane');
  await S(() => window.__facet.store.getState().set({ workplane: null }));

  // wall thickness: a hollow box with 1 mm walls is flagged as too thin for a 1.5 mm minimum
  const thin = await S(() => {
    const { store, ops, engine: e, actions } = window.__facet;
    store.getState().runOp(ops.addPrimitive, { kind: 'box', at: [200, -200, 0], params: { w: 30, d: 30, h: 30 } });
    store.getState().runOp(ops.hollow, { thickness: 1, drain: 0 });
    e.frameSelection();
    const r = actions.printCheck(store.getState().doc, store.getState().selected);
    store.getState().set({ thickView: 1.5, section: { axis: 'y', pos: -200, flip: true } });
    return r[0].thinnest;
  });
  check(Math.abs(thin - 1) < 0.01, `print check measures the thinnest wall (${thin})`);
  await page.waitForTimeout(400);
  check(await page.isVisible('.heat-legend'), 'thickness map legend shows');
  await shot('09d-thickness');
  await S(() => window.__facet.store.getState().set({ thickView: null, section: null }));

  // soft (proportional) editing: pulling one vertex of a sphere drags its neighbours along
  const soft = await S(async () => {
    const { store, ops, actions } = window.__facet;
    store.getState().runOp(ops.addPrimitive, { kind: 'sphere', at: [-200, -200, 0] });
    const id = store.getState().active;
    actions.toggleEditMode();
    store.getState().set({ selMode: 'vert' });
    const m = store.getState().doc.objects[id].mesh;
    let top = 0; for (let i = 0; i < m.v.length / 3; i++) if (m.v[i * 3 + 2] > m.v[top * 3 + 2]) top = i;
    store.getState().setEditSel({ verts: [top], edges: [], faces: [] });
    store.getState().set({ propEdit: { on: true, radius: 8 } });
    store.getState().runOp(ops.transformVerts, { matrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,10,1], radius: 8 });
    const m2 = store.getState().doc.objects[id].mesh;
    let moved = 0; for (let i = 0; i < m.v.length / 3; i++) if (Math.abs(m2.v[i * 3 + 2] - m.v[i * 3 + 2]) > 1e-6) moved++;
    window.__facet.engine.frameSelection();
    return { moved, adjust: !!document.querySelector('.adjust') };
  });
  check(soft.moved > 20, `soft editing moves neighbouring vertices too (${soft.moved})`);
  await page.waitForTimeout(300);
  await shot('06c-soft-edit');
  await S(() => { window.__facet.actions.toggleEditMode(); window.__facet.store.getState().set({ propEdit: { on: false, radius: 20 } }); });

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
function s_between(m, a, b) { return m > Math.min(a, b) + 1e-6 && m < Math.max(a, b) - 1e-6; }
const relevant = errors.filter((e) => !/GPU stall|swiftshader|WebGL: INVALID|favicon/i.test(e));
check(relevant.length === 0, `no console errors${relevant.length ? ': ' + relevant.slice(0, 5).join(' | ') : ''}`);
await browser.close();
server.close();
console.log(failures ? `${failures} check(s) failed` : 'All checks passed');
process.exit(failures ? 1 : 0);
