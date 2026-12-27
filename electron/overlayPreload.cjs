const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shazOverlay', {
  onClear(listener) {
    const wrapped = () => listener();
    ipcRenderer.on('overlay-clear', wrapped);
    return () => ipcRenderer.removeListener('overlay-clear', wrapped);
  },
  onMark(listener) {
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on('overlay-mark', wrapped);
    return () => ipcRenderer.removeListener('overlay-mark', wrapped);
  },
});
