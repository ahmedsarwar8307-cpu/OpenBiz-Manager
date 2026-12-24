'use strict';

const { app, BrowserWindow, Menu, ipcMain, shell, dialog } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { validateDesktopConfig } = require('./config.cjs');

const isSmokeTest = process.argv.includes('--smoke-test');
const configPath = () => path.join(app.getPath('userData'), 'config.json');
let desktopConfig = { configured: false, supabaseUrl: '', supabaseAnonKey: '' };
let mainWindow = null;
let setupWindow = null;
let httpServer = null;
let appOrigin = '';

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock && !isSmokeTest) {
  app.quit();
}

async function readConfig() {
  try {
    const parsed = JSON.parse(await fs.readFile(configPath(), 'utf8'));
    const result = validateDesktopConfig(parsed);
    return result.ok && parsed.configured === true ? result.value : { configured: false, supabaseUrl: '', supabaseAnonKey: '' };
  } catch {
    return { configured: false, supabaseUrl: '', supabaseAnonKey: '' };
  }
}

async function writeConfig(value) {
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  const target = configPath();
  const temporary = target + '.tmp';
  await fs.writeFile(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temporary, target);
}

ipcMain.on('openbiz:get-config', (event) => {
  event.returnValue = desktopConfig;
});

ipcMain.handle('openbiz:get-config-async', async () => desktopConfig);

ipcMain.handle('openbiz:save-config', async (_event, input) => {
  const result = validateDesktopConfig(input);
  if (!result.ok) return result;

  try {
    desktopConfig = result.value;
    applyRuntimeConfig();
    await writeConfig(desktopConfig);
    setTimeout(async () => {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (setupWindow && !setupWindow.isDestroyed()) setupWindow.close();
          setupWindow = null;
          mainWindow.reload();
        } else {
          // Open the main window before closing first-run setup; otherwise
          // window-all-closed could quit the app during this transition.
          await createMainWindow();
          if (setupWindow && !setupWindow.isDestroyed()) setupWindow.close();
          setupWindow = null;
        }
      } catch (error) {
        dialog.showErrorBox('OpenBiz Manager', error instanceof Error ? error.message : String(error));
      }
    }, 120);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Unable to save configuration.' };
  }
});

function applyRuntimeConfig() {
  process.env.NODE_ENV = 'production';
  process.env.OPENBIZ_DESKTOP_MAIN = 'true';
  process.env.OPENBIZ_DIST_DIR = path.join(app.getAppPath(), 'dist');
  process.env.VITE_SUPABASE_URL = desktopConfig.supabaseUrl || '';
  process.env.VITE_SUPABASE_ANON_KEY = desktopConfig.supabaseAnonKey || '';
}

async function startLocalServer() {
  if (httpServer) return;
  applyRuntimeConfig();

  const bundlePath = path.join(app.getAppPath(), 'desktop-server.mjs');
  const serverModule = await import(pathToFileURL(bundlePath).href);
  const expressApp = await serverModule.createServer();

  httpServer = expressApp.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    httpServer.once('listening', resolve);
    httpServer.once('error', reject);
  });
  const address = httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Could not determine the local application port.');
  appOrigin = 'http://127.0.0.1:' + address.port;
}

function attachNavigationGuards(window, allowedUrl) {
  const allowLocalFile = allowedUrl.startsWith('file://');
  const allowedFileUrl = allowLocalFile ? new URL(allowedUrl).href : null;
  const allowedOrigin = allowLocalFile ? null : new URL(allowedUrl).origin;

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    const allowed = (() => {
      try {
        return allowLocalFile
          ? new URL(url).href === allowedFileUrl
          : new URL(url).origin === allowedOrigin;
      } catch {
        return false;
      }
    })();
    if (!allowed) {
      event.preventDefault();
      if (/^https:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    }
  });
}

function installMenu() {
  const menu = Menu.buildFromTemplate([
    {
      label: 'OpenBiz',
      submenu: [
        { label: 'Configure Supabase connection…', click: () => createSetupWindow() },
        { type: 'separator' },
        { role: 'quit', label: 'Exit OpenBiz Manager' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]);
  Menu.setApplicationMenu(menu);
}

async function createMainWindow() {
  await startLocalServer();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.focus();
    return;
  }

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 1000,
    minHeight: 620,
    show: false,
    backgroundColor: '#f8fafc',
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  attachNavigationGuards(mainWindow, appOrigin);
  mainWindow.once('ready-to-show', () => mainWindow && mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  await mainWindow.loadURL(appOrigin);
  installMenu();
}

async function createSetupWindow() {
  if (setupWindow && !setupWindow.isDestroyed()) {
    setupWindow.focus();
    return;
  }

  setupWindow = new BrowserWindow({
    width: 640,
    height: 720,
    minWidth: 540,
    minHeight: 620,
    resizable: true,
    show: false,
    backgroundColor: '#f4f6f9',
    autoHideMenuBar: true,
    parent: mainWindow || undefined,
    modal: Boolean(mainWindow),
    webPreferences: {
      preload: path.join(__dirname, 'setup-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  const setupPath = path.join(__dirname, 'setup.html');
  attachNavigationGuards(setupWindow, pathToFileURL(setupPath).href);
  setupWindow.once('ready-to-show', () => setupWindow && setupWindow.show());
  setupWindow.on('closed', () => { setupWindow = null; });
  await setupWindow.loadFile(setupPath);
}

async function runPackagedSmokeTest() {
  // Exercise the real first-run screen and its isolated preload bridge in Demo mode.
  desktopConfig = { configured: false, supabaseUrl: '', supabaseAnonKey: '' };
  await createSetupWindow();
  if (!setupWindow) throw new Error('First-run setup window did not open.');
  const setupBridgeType = await setupWindow.webContents.executeJavaScript('typeof window.openbizSetup?.saveConfig');
  if (setupBridgeType !== 'function') throw new Error('Setup-only IPC bridge was not exposed to the setup screen.');
  await setupWindow.webContents.executeJavaScript(
    "document.getElementById('demo-mode').click(); true",
  );

  const deadline = Date.now() + 20000;
  const isMainWindowAtLocalOrigin = () => {
    if (!mainWindow || mainWindow.isDestroyed() || !appOrigin) return false;
    try {
      return new URL(mainWindow.webContents.getURL()).origin === appOrigin;
    } catch {
      return false;
    }
  };
  while (!isMainWindowAtLocalOrigin() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!isMainWindowAtLocalOrigin()) {
    throw new Error('First-run Demo setup did not transition into the main application window.');
  }

  let readyState = '';
  while (readyState !== 'complete' && Date.now() < deadline) {
    readyState = await mainWindow.webContents.executeJavaScript('document.readyState').catch(() => '');
    if (readyState !== 'complete') await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (readyState !== 'complete') throw new Error('Packaged application window did not finish loading.');

  const title = await mainWindow.webContents.executeJavaScript('document.title');
  if (!String(title).includes('OpenBiz Manager')) {
    throw new Error('Packaged Electron window did not load the OpenBiz Manager UI.');
  }
  const rendererSecurity = await mainWindow.webContents.executeJavaScript(
    "({ hasConfig: Boolean(window.openbizConfig), setupBridge: typeof window.openbizSetup, requireType: typeof require, processType: typeof process })",
  );
  if (!rendererSecurity.hasConfig || rendererSecurity.setupBridge !== 'undefined' ||
      rendererSecurity.requireType !== 'undefined' || rendererSecurity.processType !== 'undefined') {
    throw new Error('Renderer isolation or preload least-privilege checks failed.');
  }
  const localAddress = httpServer.address();
  if (!localAddress || typeof localAddress === 'string' || localAddress.address !== '127.0.0.1') {
    throw new Error('The local API server is not bound exclusively to IPv4 loopback.');
  }

  const healthResponse = await fetch(appOrigin + '/api/health');
  if (!healthResponse.ok) throw new Error('Packaged health endpoint returned HTTP ' + healthResponse.status);
  const health = await healthResponse.json();
  if (health.ok !== true || health.service !== 'openbiz-manager' || health.supabaseConfigured !== false) {
    throw new Error('Packaged health endpoint returned an unexpected Demo-mode payload.');
  }

  const pageResponse = await fetch(appOrigin + '/');
  if (!pageResponse.ok) throw new Error('Packaged application page returned HTTP ' + pageResponse.status);
  const html = await pageResponse.text();
  if (!html.includes('OpenBiz Manager') || !html.includes('id="root"')) {
    throw new Error('Packaged application HTML is missing the expected React entry point.');
  }

  if (httpServer) {
    await new Promise((resolve, reject) => httpServer.close((error) => error ? reject(error) : resolve()));
    httpServer = null;
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  console.log('OPENBIZ_DESKTOP_SMOKE_TEST_PASS: first-run setup, isolated preload, Demo transition, local API and packaged React UI.');
  app.quit();
}

app.whenReady().then(async () => {
  try {
    if (!hasSingleInstanceLock && !isSmokeTest) return;
    if (isSmokeTest) {
      await runPackagedSmokeTest();
      return;
    }

    desktopConfig = await readConfig();
    if (desktopConfig.configured) await createMainWindow();
    else await createSetupWindow();

    app.on('activate', async () => {
      if (mainWindow || setupWindow) return;
      desktopConfig = await readConfig();
      if (desktopConfig.configured) await createMainWindow();
      else await createSetupWindow();
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('OpenBiz Manager startup failed:', message);
    if (isSmokeTest) {
      process.stderr.write('OPENBIZ_DESKTOP_SMOKE_TEST_FAIL: ' + message + '\\n');
      process.exitCode = 1;
    } else {
      dialog.showErrorBox('OpenBiz Manager could not start', message);
    }
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (httpServer) {
    const server = httpServer;
    httpServer = null;
    server.close();
  }
});
