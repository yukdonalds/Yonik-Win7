const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gifHud', {
  stop: () => ipcRenderer.send('gif-hud-stop'),
  onTick: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('gif-hud-tick', handler);
    return () => ipcRenderer.removeListener('gif-hud-tick', handler);
  },
});
