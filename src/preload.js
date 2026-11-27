const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = (ch) => (cb) => {
  const h = (_e, d) => cb(d);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

// Exposed as window.vr (renderer must NOT redeclare a global named "vr")
contextBridge.exposeInMainWorld('vr', {
  platform: process.platform,
  openFiles: (accept) => ipcRenderer.invoke('dialog:openFiles', accept),
  openFolder: (title) => ipcRenderer.invoke('dialog:openFolder', title),
  openPath: (p) => ipcRenderer.invoke('shell:open', p),
  showItem: (p) => ipcRenderer.invoke('shell:showItem', p),
  beep: () => ipcRenderer.invoke('shell:beep'),
  shutdown: () => ipcRenderer.invoke('system:shutdown'),
  quit: () => ipcRenderer.invoke('app:quit'),
  popupMenu: (items) => ipcRenderer.invoke('menu:popup', items),
  scan: (items, recursive, accept) => ipcRenderer.invoke('scan', items, recursive, accept),
  probe: (p) => ipcRenderer.invoke('probe', p),
  encoders: () => ipcRenderer.invoke('encoders'),
  runTask: (t) => ipcRenderer.invoke('task:run', t),
  cancelTask: (id) => ipcRenderer.invoke('task:cancel', id),
  cancelAll: () => ipcRenderer.invoke('task:cancelAll'),
  loadSettings: () => ipcRenderer.invoke('settings:load'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  pathForFile: (f) => webUtils.getPathForFile(f),
  onProgress: on('task:progress')
});
