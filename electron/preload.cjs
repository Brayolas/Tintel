const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tintelStorage', {
  isElectronIpc: true,
  loadLibrary: () => ipcRenderer.invoke('tintel:load-library'),
  saveLibrary: (payload) => ipcRenderer.invoke('tintel:save-library', payload),
  putAsset: (id, bytes, mimeType) =>
    ipcRenderer.invoke('tintel:put-asset', { id, bytes, mimeType }),
  getAsset: (id) => ipcRenderer.invoke('tintel:get-asset', id),
  gcAssets: (referencedIds) => ipcRenderer.invoke('tintel:gc-assets', referencedIds),
});

contextBridge.exposeInMainWorld('tintelAuth', {
  isElectronAuth: true,
  getStatus: () => ipcRenderer.invoke('tintel:auth-status'),
  setConfig: (config) => ipcRenderer.invoke('tintel:auth-set-config', config),
  signIn: () => ipcRenderer.invoke('tintel:auth-sign-in'),
  signOut: () => ipcRenderer.invoke('tintel:auth-sign-out'),
  getAccessToken: (forceRefresh) =>
    ipcRenderer.invoke('tintel:auth-get-token', Boolean(forceRefresh)),
});

contextBridge.exposeInMainWorld('tintelWindow', {
  isDesktopTitleBarHidden: true,
  titleBarHeight: 30,
  setTitleBarOverlay: (options) =>
    ipcRenderer.invoke('tintel:set-titlebar-overlay', options),
  setFullscreen: (enabled) =>
    ipcRenderer.invoke('tintel:set-fullscreen', Boolean(enabled)),
  getFullscreen: () => ipcRenderer.invoke('tintel:get-fullscreen'),
  onFullscreenChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, isFs) => callback(Boolean(isFs));
    ipcRenderer.on('tintel:fullscreen-changed', handler);
    return () => ipcRenderer.removeListener('tintel:fullscreen-changed', handler);
  },
});
