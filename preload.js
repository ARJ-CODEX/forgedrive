'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('forgeDrive', {
  reportExitState: state => { ipcRenderer.invoke('back-law:state', state).catch(() => {}); },
  devices: () => ipcRenderer.invoke('fd:devices'),
  tools: () => ipcRenderer.invoke('fd:tools'),
  smart: devicePath => ipcRenderer.invoke('fd:smart', { devicePath }),
  plan: (kind, devicePath, opts) => ipcRenderer.invoke('fd:plan', { kind, devicePath, opts }),
  execute: (planId, typed) => ipcRenderer.invoke('fd:execute', { planId, typed }),
  cancel: () => ipcRenderer.invoke('fd:cancel'),
  benchmark: () => ipcRenderer.invoke('fd:benchmark'),
  audit: () => ipcRenderer.invoke('fd:audit'),
  exportReport: () => ipcRenderer.invoke('fd:export-report'),
  openImages: () => ipcRenderer.invoke('fd:open-images'),
  onProgress: callback => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('fd:progress', listener);
    return () => ipcRenderer.removeListener('fd:progress', listener);
  },
});
