'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const config = ipcRenderer.sendSync('openbiz:get-config') || {
  configured: false,
  supabaseUrl: '',
  supabaseAnonKey: '',
};

contextBridge.exposeInMainWorld('openbizConfig', {
  supabaseUrl: config.supabaseUrl || '',
  supabaseAnonKey: config.supabaseAnonKey || '',
});

contextBridge.exposeInMainWorld('openbizSetup', {
  getConfig: () => ipcRenderer.invoke('openbiz:get-config-async'),
  saveConfig: (value) => ipcRenderer.invoke('openbiz:save-config', value),
});
