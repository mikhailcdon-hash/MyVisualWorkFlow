// Launches the packaged-style Electron app (from dist/) and checks the UI comes up.
// Usage: npm run build && xvfb-run -a node scripts/electron-smoke.cjs
const { _electron: electron } = require('playwright-core');
(async () => {
  const app = await electron.launch({ args: ['--no-sandbox', '.'], cwd: __dirname + '/..' });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(String(e)));
  await win.waitForSelector('.viewport-canvas', { timeout: 30000 });
  await win.waitForTimeout(1500);
  const hasApi = await win.evaluate(() => !!window.facet && typeof window.facet.saveFile === 'function');
  const objects = await win.evaluate(() => Object.keys(window.__facet.store.getState().doc.objects).length);
  await win.screenshot({ path: process.argv[2] || '/tmp/electron.png' });
  console.log(`desktop API: ${hasApi}, objects: ${objects}, errors: ${errors.length}`);
  await app.close().catch(() => {});
  process.exit(hasApi && objects > 0 && !errors.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
