// Preload bridge for the floating bubble window (context-isolated).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cueWidget', {
  start: () => ipcRenderer.send('cue:listen'),
  open: () => ipcRenderer.send('cue:open')
});
