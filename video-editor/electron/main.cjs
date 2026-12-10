// Electron main process: creates the window, serves local media files to the
// UI through a custom `media://` protocol (with seeking support) and exposes
// ffmpeg-powered tools over IPC.
const { app, BrowserWindow, ipcMain, dialog, protocol, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { Readable } = require('stream');
const media = require('./media.cjs');
const exporter = require('./export.cjs');
const decoder = require('./decoder.cjs');
const { ffmpegPath, ffprobePath } = require('./ffmpeg-paths.cjs');
const recentLib = require('./recent.cjs');

const TEST_MODE = process.env.MYVIDEO_TEST === '1';
let recentStore = null;
const recent = () => recentStore || (recentStore = recentLib.createRecentStore(path.join(app.getPath('userData'), 'recent-projects.json')));
/** Records a project in the recent list (and the OS recent documents) and refreshes the menu. */
function touchRecent(p, thumb) {
  try {
    recent().add({ path: p, name: recentLib.projectNameFromPath(p), thumb: thumb || undefined });
    app.addRecentDocument(p);
  } catch (e) { console.warn('[MyVideo] recent list:', e && e.message); }
  buildMenu();
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true, corsEnabled: true } },
]);

const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
};

let win = null;
const cacheDir = () => {
  const d = path.join(app.getPath('userData'), 'cache');
  fs.mkdirSync(d, { recursive: true });
  return d;
};

function mediaResponse(request) {
  // URL form: media://file/<encodeURIComponent(absolutePath)>
  const url = new URL(request.url);
  const file = decodeURIComponent(url.pathname.slice(1));
  let stat;
  try { stat = fs.statSync(file); } catch (_) { return new Response('Not found', { status: 404 }); }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = request.headers.get('Range');
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
    if (m && !m[1] && m[2]) { start = stat.size - parseInt(m[2], 10); end = stat.size - 1; }
    end = Math.min(end, stat.size - 1);
    if (start > end || start >= stat.size) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
    }
    const stream = Readable.toWeb(fs.createReadStream(file, { start, end }));
    return new Response(stream, {
      status: 206,
      headers: {
        'Content-Type': type,
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), {
    status: 200,
    headers: { 'Content-Type': type, 'Content-Length': String(stat.size), 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' },
  });
}

/** Write a file so a crash mid-write never leaves it truncated: temp file in the same folder, then rename. */
function writeAtomic(p, data) {
  const tmp = p + '.tmp';
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, p);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* nothing to clean up */ }
    throw e;
  }
}

/** The renderer that drove an export / decoders is gone (crash, reload): stop its ffmpeg processes. */
function stopRendererJobs() {
  exporter.cancel();
  decoder.closeAll();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 980,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#1a1a1d',
    title: 'MyVideo',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) win.loadURL(devUrl);
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  win.webContents.on('render-process-gone', stopRendererJobs);
  win.webContents.on('did-start-loading', stopRendererJobs);
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.on('close', (e) => {
    // Let the UI warn about unsaved changes
    if (win && !win.__forceClose) {
      e.preventDefault();
      win.webContents.send('app:close-requested');
    }
  });
}

function recentMenu(send) {
  let items = [];
  try { items = recent().list(); } catch (_) { /* not ready */ }
  if (!items.length) return [{ label: 'No Recent Projects', enabled: false }];
  return [
    ...items.map((r) => ({ label: `${r.name}  —  ${path.dirname(r.path)}`, click: send(`openRecent:${r.path}`) })),
    { type: 'separator' },
    { label: 'Clear Recent Projects', click: () => { recent().clear(); app.clearRecentDocuments(); buildMenu(); } },
  ];
}

function buildMenu() {
  const send = (cmd) => () => win && win.webContents.send('menu', cmd);
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Project Manager…', accelerator: 'CmdOrCtrl+Shift+O', click: send('projects') },
        { type: 'separator' },
        { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: send('new') },
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: send('open') },
        { label: 'Open Recent', submenu: recentMenu(send) },
        { label: 'Save Project', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Save Project As…', accelerator: 'CmdOrCtrl+Shift+S', click: send('saveAs') },
        { type: 'separator' },
        { label: 'Import Media…', accelerator: 'CmdOrCtrl+I', click: send('import') },
        { label: 'Export / Deliver…', accelerator: 'CmdOrCtrl+E', click: send('deliver') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: send('undo') },
        { label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', click: send('redo') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Edit Page', accelerator: 'Shift+4', click: send('page:edit') },
        { label: 'Color Page', accelerator: 'Shift+5', click: send('page:color') },
        { label: 'Audio Page', accelerator: 'Shift+6', click: send('page:audio') },
        { label: 'Deliver Page', accelerator: 'Shift+8', click: send('page:deliver') },
        { type: 'separator' },
        { role: 'reload' }, { role: 'toggleDevTools' },
        // F11 is the Replace edit key (Shift+F11 Fit to Fill), so full screen gets another accelerator
        { role: 'togglefullscreen', accelerator: isMac ? 'Ctrl+Command+F' : 'Ctrl+Shift+F' },
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Keyboard Shortcuts', click: send('shortcuts') }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIpc() {
  ipcMain.handle('app:info', () => ({ platform: process.platform, ffmpegPath, ffprobePath, userData: app.getPath('userData'), version: app.getVersion(), testMode: TEST_MODE }));
  ipcMain.handle('dialog:openMedia', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Import Media',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Media', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'mxf', 'mts', 'm2ts', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'aif', 'aiff', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('dialog:openLut', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Import LUT', properties: ['openFile', 'multiSelections'], filters: [{ name: '3D LUT', extensions: ['cube'] }] });
    if (r.canceled) return [];
    return r.filePaths.map((p) => ({ path: p, name: path.basename(p, path.extname(p)), text: fs.readFileSync(p, 'utf8') }));
  });
  ipcMain.handle('dialog:openText', async (_e, title, exts) => {
    const r = await dialog.showOpenDialog(win, { title, properties: ['openFile'], filters: [{ name: exts.join(', ').toUpperCase(), extensions: exts }] });
    if (r.canceled) return null;
    return { path: r.filePaths[0], text: fs.readFileSync(r.filePaths[0], 'utf8') };
  });
  ipcMain.handle('dialog:saveText', async (_e, title, suggested, ext, text) => {
    const r = await dialog.showSaveDialog(win, { title, defaultPath: path.join(app.getPath('documents'), suggested), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (r.canceled) return null;
    fs.writeFileSync(r.filePath, text);
    return r.filePath;
  });
  ipcMain.handle('fs:writeBytes', async (_e, p, data) => {
    // only image files, written where the user picked in a save dialog
    if (!/\.(png|jpe?g)$/i.test(String(p))) throw new Error('Only image files can be written');
    fs.writeFileSync(p, Buffer.from(data));
    return true;
  });
  ipcMain.handle('dialog:saveExport', async (_e, suggested, ext) => {
    const r = await dialog.showSaveDialog(win, { title: 'Export', defaultPath: path.join(app.getPath('videos'), suggested), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    return r.canceled ? null : r.filePath;
  });
  ipcMain.handle('project:save', async (_e, json, filePath, thumb) => {
    let p = filePath;
    if (!p) {
      const r = await dialog.showSaveDialog(win, { title: 'Save Project', defaultPath: path.join(app.getPath('documents'), 'Untitled.myvideo'), filters: [{ name: 'MyVideo Project', extensions: ['myvideo'] }] });
      if (r.canceled) return null;
      p = r.filePath;
    }
    writeAtomic(p, json);
    touchRecent(p, thumb);
    return p;
  });
  ipcMain.handle('project:open', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Open Project', properties: ['openFile'], filters: [{ name: 'MyVideo Project', extensions: ['myvideo', 'json'] }] });
    if (r.canceled) return null;
    const p = r.filePaths[0];
    const json = fs.readFileSync(p, 'utf8');
    if (recentLib.looksLikeProject(json)) touchRecent(p);
    return { path: p, json };
  });
  ipcMain.handle('recent:list', () => recent().listWithStatus());
  ipcMain.handle('recent:remove', (_e, p) => { recent().remove(p); buildMenu(); return recent().listWithStatus(); });
  ipcMain.handle('recent:clear', () => { recent().clear(); app.clearRecentDocuments(); buildMenu(); });
  ipcMain.handle('recent:open', (_e, p) => {
    if (!fs.existsSync(p)) throw new Error('The project file was moved or deleted');
    const json = fs.readFileSync(p, 'utf8');
    if (recentLib.looksLikeProject(json)) touchRecent(p);
    return { path: p, json };
  });
  ipcMain.handle('project:autosave', (_e, json) => {
    writeAtomic(path.join(app.getPath('userData'), 'autosave.myvideo'), json);
    return true;
  });
  ipcMain.handle('project:loadAutosave', () => {
    const p = path.join(app.getPath('userData'), 'autosave.myvideo');
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
  });
  ipcMain.handle('fs:exists', (_e, p) => fs.existsSync(p));
  ipcMain.handle('media:probe', (_e, p) => media.probe(p));
  ipcMain.handle('media:thumbnails', (_e, p, duration, count) => media.thumbnails(cacheDir(), p, duration, count));
  ipcMain.handle('media:grabFrame', (_e, p, t) => media.grabFrame(cacheDir(), p, t));
  ipcMain.handle('media:stabilize', (_e, p, start, dur, hasAudio, strength) => media.stabilizeRange(cacheDir(), p, start, dur, hasAudio, strength));
  ipcMain.handle('media:reverse', (_e, p, start, dur, hasAudio) => media.reverseRange(cacheDir(), p, start, dur, hasAudio));
  // smart edit analysis: progress (0..1) arrives on 'media:analyze-progress' with the caller's job id
  ipcMain.handle('media:detectScenes', (e, id, p, start, dur, threshold) =>
    media.detectScenes(p, start, dur, threshold, (f) => { if (!e.sender.isDestroyed()) e.sender.send('media:analyze-progress', id, f); }));
  ipcMain.handle('media:detectSilence', (e, id, p, start, dur, noiseDb, minDur) =>
    media.detectSilence(p, start, dur, noiseDb, minDur, (f) => { if (!e.sender.isDestroyed()) e.sender.send('media:analyze-progress', id, f); }));
  ipcMain.handle('media:analyzeReframe', (e, id, p, start, dur, opts) =>
    media.analyzeReframe(p, start, dur, opts, (f) => { if (!e.sender.isDestroyed()) e.sender.send('media:analyze-progress', id, f); }));
  ipcMain.handle('media:waveform', (_e, p) => media.waveform(cacheDir(), p));
  ipcMain.handle('media:proxy', (e, id, p, duration) =>
    media.makeProxy(cacheDir(), p, duration, (f) => { if (!e.sender.isDestroyed()) e.sender.send('media:proxy-progress', id, f); }));
  ipcMain.handle('media:optimize', (e, id, p, duration, opts) =>
    media.makeOptimized(cacheDir(), p, duration, opts, (f) => { if (!e.sender.isDestroyed()) e.sender.send('media:proxy-progress', id, f); }));
  ipcMain.handle('media:deleteOptimized', (_e, p) => media.deleteOptimized(cacheDir(), p));
  ipcMain.handle('export:start', (_e, settings) => exporter.start(settings));
  ipcMain.handle('export:frame', (_e, data) => exporter.frame(data));
  ipcMain.handle('export:finish', () => exporter.finish());
  ipcMain.handle('export:cancel', () => exporter.cancel());
  ipcMain.handle('decoder:open', (_e, ...a) => decoder.open(...a));
  ipcMain.handle('decoder:read', (_e, id) => decoder.read(id));
  ipcMain.handle('decoder:close', (_e, id) => decoder.close(id));
  ipcMain.handle('fs:readText', (_e, p) => fs.readFileSync(p, 'utf8'));
  ipcMain.handle('shell:reveal', (_e, p) => shell.showItemInFolder(p));
  ipcMain.handle('app:confirmClose', () => { if (win) { win.__forceClose = true; win.close(); } });
}

app.whenReady().then(() => {
  protocol.handle('media', mediaResponse);
  registerIpc();
  buildMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  exporter.cancel();
  decoder.closeAll();
  if (process.platform !== 'darwin') app.quit();
});
