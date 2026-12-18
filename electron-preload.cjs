const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('renderCanvasDesktop', {
  isDesktop: true,
  copyImageToClipboard: (filePath) => ipcRenderer.invoke('copy-image-to-clipboard', filePath),
  revealInFinder: (filePath) => ipcRenderer.invoke('reveal-in-finder', filePath),
  setActiveIngestContext: (ctx) => ipcRenderer.invoke('set-ingest-context', ctx),
  pushToDoubao: (payload) => ipcRenderer.invoke('push-to-doubao', payload),
  setDoubaoAutoSync: (enabled) => ipcRenderer.invoke('set-doubao-autosync', enabled),
  syncLatestDoubao: () => ipcRenderer.invoke('sync-latest-doubao'),
});
