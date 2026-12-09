// Electron main process: creates the window, the native menu, and gives the
// UI access to files through a small, safe API (see preload.cjs).
const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');

let win = null;
const isMac = process.platform === 'darwin';
const recentFile = () => path.join(app.getPath('userData'), 'recent.json');

function readRecent() {
  try { return JSON.parse(fs.readFileSync(recentFile(), 'utf8')); } catch { return []; }
}

function send(cmd) { if (win) win.webContents.send('menu', cmd); }

function buildMenu() {
  // Shortcuts are handled inside the page (so they work the same in the browser);
  // the menu only displays them (registerAccelerator: false).
  const item = (label, cmd, accelerator) => ({ label, accelerator, registerAccelerator: false, click: () => send(cmd) });
  const template = [
    ...(isMac ? [{ role: 'appMenu', submenu: [{ role: 'about' }, { type: 'separator' }, item('Settings…', 'settings', 'Cmd+,'), { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { type: 'separator' }, { role: 'quit' }] }] : []),
    {
      label: 'File',
      submenu: [
        item('New Project', 'new', 'CmdOrCtrl+N'),
        item('Open…', 'open', 'CmdOrCtrl+O'),
        { type: 'separator' },
        item('Save', 'save', 'CmdOrCtrl+S'),
        item('Save As…', 'saveAs', 'CmdOrCtrl+Shift+S'),
        { type: 'separator' },
        item('Import…', 'import', 'CmdOrCtrl+I'),
        item('Export…', 'export', 'CmdOrCtrl+E'),
        item('Save Snapshot (PNG)…', 'snapshot'),
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit' }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        // Undo/redo are handled by the app (not the text fields), so route them
        item('Undo', 'undo', 'CmdOrCtrl+Z'),
        item('Redo', 'redo', isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y'),
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { type: 'separator' },
        item('Duplicate', 'duplicate', 'CmdOrCtrl+D'),
        item('Select All', 'selectAll', 'CmdOrCtrl+A'),
      ],
    },
    {
      label: 'View',
      submenu: [
        item('Toggle Quad View', 'quad'),
        item('Frame Selection', 'frame'),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
        { role: 'resetZoom' },
      ],
    },
    { label: 'Help', submenu: [item('Keyboard Shortcuts', 'shortcuts', 'CmdOrCtrl+/'), item('About Facet Studio', 'about')] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 980,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#16181d',
    title: 'Facet Studio',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 12, y: 12 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) win.loadURL(devUrl);
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.on('close', (e) => {
    // ask the page whether there are unsaved changes
    if (win.__forceClose) return;
    e.preventDefault();
    win.webContents.send('menu', 'requestClose');
  });
}

ipcMain.handle('open-file', async (_e, opts) => {
  const res = await dialog.showOpenDialog(win, { properties: ['openFile', ...(opts.multi ? ['multiSelections'] : [])], filters: opts.filters });
  if (res.canceled) return null;
  return res.filePaths.map((p) => {
    const buf = fs.readFileSync(p);
    return { path: p, name: path.basename(p), data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  });
});

ipcMain.handle('save-file', async (_e, opts) => {
  let target = opts.path;
  if (!target) {
    const res = await dialog.showSaveDialog(win, { defaultPath: opts.defaultPath, filters: opts.filters });
    if (res.canceled || !res.filePath) return null;
    target = res.filePath;
  }
  const data = typeof opts.data === 'string' ? opts.data : Buffer.from(opts.data);
  fs.writeFileSync(target, data);
  return target;
});

ipcMain.handle('read-file', async (_e, p) => {
  const buf = fs.readFileSync(p);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

ipcMain.handle('recent', async () => readRecent());
ipcMain.handle('add-recent', async (_e, p) => {
  const list = [p, ...readRecent().filter((x) => x !== p)].slice(0, 10);
  fs.writeFileSync(recentFile(), JSON.stringify(list));
  app.addRecentDocument(p);
});
ipcMain.on('set-title', (_e, t) => { if (win) win.setTitle(t); });
ipcMain.on('confirm-close', () => { if (win) { win.__forceClose = true; win.close(); } });

app.whenReady().then(() => {
  // show the Facet icon in the Dock while running from source (packaged apps use the .icns)
  try { if (process.platform === 'darwin' && !app.isPackaged && app.dock) app.dock.setIcon(path.join(__dirname, '..', 'build', 'icon.png')); } catch {}
  buildMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (!isMac) app.quit(); });
