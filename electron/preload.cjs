const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ancaGrab', {
  popupAppMenu: (menuId) => ipcRenderer.invoke('popup-app-menu', menuId),
  windowMinimize: () => ipcRenderer.invoke('window-minimize'),
  windowMaximizeToggle: () => ipcRenderer.invoke('window-maximize-toggle'),
  windowClose: () => ipcRenderer.invoke('window-close'),
  windowIsMaximized: () => ipcRenderer.invoke('window-is-maximized'),
  onWindowMaximizeChange: (cb) => {
    const handler = (_e, maximized) => cb(!!maximized);
    ipcRenderer.on('window-maximize-change', handler);
    return () => ipcRenderer.removeListener('window-maximize-change', handler);
  },
  getLicenseStatus: () => ipcRenderer.invoke('get-license-status'),
  activateLicense: (licenseKey) => ipcRenderer.invoke('activate-license', licenseKey),
  getEulaStatus: () => ipcRenderer.invoke('get-eula-status'),
  acceptEula: () => ipcRenderer.invoke('accept-eula'),
  onEulaRequired: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('eula-required', handler);
    return () => ipcRenderer.removeListener('eula-required', handler);
  },
  onLicenseRequired: (cb) => {
    const handler = (_e, status) => cb(status);
    ipcRenderer.on('license-required', handler);
    return () => ipcRenderer.removeListener('license-required', handler);
  },
  onOpenAbout: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('open-about', handler);
    return () => ipcRenderer.removeListener('open-about', handler);
  },
  onOpenOptions: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('open-options', handler);
    return () => ipcRenderer.removeListener('open-options', handler);
  },
  onFileNew: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('file-new', handler);
    return () => ipcRenderer.removeListener('file-new', handler);
  },
  onFileSaveSticker: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('file-save-sticker', handler);
    return () => ipcRenderer.removeListener('file-save-sticker', handler);
  },
  getPreferences: () => ipcRenderer.invoke('get-preferences'),
  setPreferences: (patch) => ipcRenderer.invoke('set-preferences', patch),
  listStickers: () => ipcRenderer.invoke('list-stickers'),
  addSticker: (payload) => ipcRenderer.invoke('add-sticker', payload),
  updateStickerPlaceSize: (payload) =>
    ipcRenderer.invoke('update-sticker-place-size', payload),
  removeSticker: (id) => ipcRenderer.invoke('remove-sticker', id),
  reorderStickers: (payload) => ipcRenderer.invoke('reorder-stickers', payload),
  listToolboxPresets: () => ipcRenderer.invoke('list-toolbox-presets'),
  addToolboxPreset: (payload) => ipcRenderer.invoke('add-toolbox-preset', payload),
  removeToolboxPreset: (id) => ipcRenderer.invoke('remove-toolbox-preset', id),
  reorderToolboxPresets: (payload) =>
    ipcRenderer.invoke('reorder-toolbox-presets', payload),
  setHotkeyAssignMode: (enabled) =>
    ipcRenderer.invoke('set-hotkey-assign-mode', !!enabled),
  getDisplays: () => ipcRenderer.invoke('get-displays'),
  captureScreen: (displayId) => ipcRenderer.invoke('capture-screen', displayId),
  captureRegion: (rect) => ipcRenderer.invoke('capture-region', rect),
  prepareGifStream: (rect) => ipcRenderer.invoke('prepare-gif-stream', rect),
  startRegionCapture: (mode) => ipcRenderer.invoke('start-region-capture', mode),
  onRegionSelected: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('region-selected', handler);
    return () => ipcRenderer.removeListener('region-selected', handler);
  },
  onHotkeyCapture: (cb) => {
    const handler = (_e, mode) => cb(mode);
    ipcRenderer.on('hotkey-capture', handler);
    return () => ipcRenderer.removeListener('hotkey-capture', handler);
  },
  cancelCapture: () => ipcRenderer.invoke('cancel-capture'),
  hideForCapture: () => ipcRenderer.invoke('hide-for-capture'),
  showMain: () => ipcRenderer.invoke('show-main'),
  scrollWheel: (deltaY, point) => ipcRenderer.invoke('scroll-wheel', deltaY, point),
  clickScreen: (point) => ipcRenderer.invoke('click-screen', point),
  getYoinkImagesDir: () => ipcRenderer.invoke('get-yoink-images-dir'),
  createYkPath: () => ipcRenderer.invoke('create-yk-path'),
  createGifPath: () => ipcRenderer.invoke('create-gif-path'),
  saveGif: (filePath, bytes, previewDataUrl) =>
    ipcRenderer.invoke('save-gif', filePath, bytes, previewDataUrl),
  gifProgress: (payload) => ipcRenderer.invoke('gif-progress', payload),
  gifRecordingFinished: () => ipcRenderer.invoke('gif-recording-finished'),
  stopGifCapture: () => ipcRenderer.invoke('stop-gif-capture'),
  onGifStop: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('gif-stop', handler);
    return () => ipcRenderer.removeListener('gif-stop', handler);
  },
  listRecentYk: (limit) => ipcRenderer.invoke('list-recent-yk', limit),
  autosaveYk: (filePath, jsonText) =>
    ipcRenderer.invoke('autosave-yk', filePath, jsonText),
  readYk: (filePath) => ipcRenderer.invoke('read-yk', filePath),
  readCaptureImage: (filePath) =>
    ipcRenderer.invoke('read-capture-image', filePath),
  readGif: (filePath) => ipcRenderer.invoke('read-gif', filePath),
  openYkDialog: () => ipcRenderer.invoke('open-yk-dialog'),
  openYoinkImagesFolder: () => ipcRenderer.invoke('open-yoink-images-folder'),
  getPendingOpenYk: () => ipcRenderer.invoke('get-pending-open-yk'),
  onOpenYk: (cb) => {
    const handler = (_e, filePath) => cb(filePath);
    ipcRenderer.on('open-yk', handler);
    return () => ipcRenderer.removeListener('open-yk', handler);
  },
  copyImage: (dataUrl) => ipcRenderer.invoke('copy-image', dataUrl),
  copyGif: (filePath) => ipcRenderer.invoke('copy-gif', filePath),
  teamsGifExists: (gifPath) => ipcRenderer.invoke('teams-gif-exists', gifPath),
  deleteYoinkDoc: (filePath) => ipcRenderer.invoke('delete-yoink-doc', filePath),
  sendOverlaySelection: (payload) => ipcRenderer.send('overlay-selection', payload),
  sendOverlayCancel: () => ipcRenderer.send('overlay-cancel'),
  sendOverlayDragStart: (payload) => ipcRenderer.send('overlay-drag-start', payload),
  sendOverlayDragMove: (payload) => ipcRenderer.send('overlay-drag-move', payload),
  sendOverlayDragEnd: (payload) => ipcRenderer.send('overlay-drag-end', payload),
  onOverlayInit: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('overlay-init', handler);
    return () => ipcRenderer.removeListener('overlay-init', handler);
  },
  onOverlayDrag: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('overlay-drag', handler);
    return () => ipcRenderer.removeListener('overlay-drag', handler);
  },
  readyOverlay: () => ipcRenderer.send('overlay-ready'),
});
