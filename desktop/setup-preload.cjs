'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('openbizSetup', {
  getConfig: () => ipcRenderer.invoke('openbiz:get-config-async'),
  saveConfig: (value) => ipcRenderer.invoke('openbiz:save-config', value),
});
