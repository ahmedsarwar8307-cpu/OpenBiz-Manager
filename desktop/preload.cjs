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
