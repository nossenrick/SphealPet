const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pet', {
  getInit: () => ipcRenderer.invoke('get-init'),
  readModel: () => ipcRenderer.invoke('read-model'),
  readIce: () => ipcRenderer.invoke('read-ice'),
  readCries: () => ipcRenderer.invoke('read-cries'),
  petZone: (z) => ipcRenderer.send('pet-zone', z),
  dragLock: (v) => ipcRenderer.send('drag-lock', !!v),
  showMenu: () => ipcRenderer.send('show-menu'),
  quit: () => ipcRenderer.send('quit'),
  savePng: (name, dataUrl) => ipcRenderer.send('save-png', name, dataUrl),
  snapDone: () => ipcRenderer.send('snap-done'),
  onCursor: (fn) => ipcRenderer.on('cursor', (_e, p) => fn(p)),
  onCmd: (fn) => ipcRenderer.on('cmd', (_e, c) => fn(c)),
  onSettings: (fn) => ipcRenderer.on('settings', (_e, s) => fn(s)),
  onBounds: (fn) => ipcRenderer.on('bounds', (_e, b) => fn(b)),
  onMenuClosed: (fn) => ipcRenderer.on('menu-closed', () => fn()),
});
