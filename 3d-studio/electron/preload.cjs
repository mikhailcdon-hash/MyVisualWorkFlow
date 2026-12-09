// Exposes a small file API to the UI (window.facet). Nothing else from Node
// is reachable from the page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('facet', {
  platform: process.platform,
  openFile: (opts) => ipcRenderer.invoke('open-file', opts),
  saveFile: (opts) => ipcRenderer.invoke('save-file', opts),
  readFile: (p) => ipcRenderer.invoke('read-file', p),
  recent: () => ipcRenderer.invoke('recent'),
  addRecent: (p) => ipcRenderer.invoke('add-recent', p),
  setTitle: (t) => ipcRenderer.send('set-title', t),
  confirmClose: () => ipcRenderer.send('confirm-close'),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, cmd) => cb(cmd)),
});
