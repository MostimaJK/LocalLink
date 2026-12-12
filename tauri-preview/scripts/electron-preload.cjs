'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('orbitAPI', {
  previewCall: (command, args) => ipcRenderer.invoke('preview:call', command, args),
  onFilesDropped: callback => {
    const listener = (_, items) => callback(items);
    ipcRenderer.on('preview:files-dropped', listener);
    return () => ipcRenderer.off('preview:files-dropped', listener);
  },
});


window.addEventListener('dragover', event => {
  if (event.isTrusted) event.preventDefault();
});
window.addEventListener('drop', event => {
  if (!event.isTrusted) return;
  event.preventDefault();
  const files = Array.from(event.dataTransfer?.files || []);
  const paths = files.map(file => webUtils.getPathForFile(file)).filter(Boolean);
  if (paths.length) ipcRenderer.invoke('preview:dragged-files', paths).catch(() => {});
});
