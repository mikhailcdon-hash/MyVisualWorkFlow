// Safe bridge between the UI and the main process.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('api', {
  // True when launched by the automated UI test (scripts/e2e.mjs): no welcome screen etc.
  testMode: process.env.MYVIDEO_TEST === '1',
  info: invoke('app:info'),
  openMediaDialog: invoke('dialog:openMedia'),
  openLutDialog: invoke('dialog:openLut'),
  saveExportDialog: invoke('dialog:saveExport'),
  writeBytes: invoke('fs:writeBytes'),
  openTextDialog: invoke('dialog:openText'),
  saveTextDialog: invoke('dialog:saveText'),
  saveProject: invoke('project:save'),
  openProject: invoke('project:open'),
  autosave: invoke('project:autosave'),
  loadAutosave: invoke('project:loadAutosave'),
  recentList: invoke('recent:list'),
  recentRemove: invoke('recent:remove'),
  recentClear: invoke('recent:clear'),
  recentOpen: invoke('recent:open'),
  exists: invoke('fs:exists'),
  probe: invoke('media:probe'),
  thumbnails: invoke('media:thumbnails'),
  waveform: invoke('media:waveform'),
  grabFrame: invoke('media:grabFrame'),
  reverseRange: invoke('media:reverse'),
  stabilizeRange: invoke('media:stabilize'),
  detectScenes: invoke('media:detectScenes'),
  detectSilence: invoke('media:detectSilence'),
  analyzeReframe: invoke('media:analyzeReframe'),
  proxy: invoke('media:proxy'),
  optimize: invoke('media:optimize'),
  deleteOptimized: invoke('media:deleteOptimized'),
  exportStart: invoke('export:start'),
  exportFrame: invoke('export:frame'),
  exportFinish: invoke('export:finish'),
  exportCancel: invoke('export:cancel'),
  decoderOpen: invoke('decoder:open'),
  decoderRead: invoke('decoder:read'),
  decoderClose: invoke('decoder:close'),
  readText: invoke('fs:readText'),
  reveal: invoke('shell:reveal'),
  confirmClose: invoke('app:confirmClose'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  on: (channel, fn) => {
    const allowed = ['menu', 'media:proxy-progress', 'media:analyze-progress', 'app:close-requested'];
    if (!allowed.includes(channel)) return () => {};
    const h = (_e, ...args) => fn(...args);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  },
});
