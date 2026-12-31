/**
 * CUE Desktop (Electron)
 * Starts the local CUE server and opens a dedicated app window.
 */
const { app, BrowserWindow, Menu, shell } = require('electron');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.PORT || 8790);
const CLOUD_URL = 'https://www.cue.find.io';
const LOCAL_URL = 'http://127.0.0.1:' + PORT;
let URL = process.env.CUE_URL || (process.env.CUE_LOCAL ? LOCAL_URL : CLOUD_URL);
let serverProc = null;
let win = null;

async function resolveTarget() {
  if (process.env.CUE_URL) return;
  try {
    const r = await fetch(CLOUD_URL + '/api/health', { signal: AbortSignal.timeout(4000) });
    if (r.ok) return; // cloud is live — desktop needs no local server/PC hosting
  } catch {}
  URL = LOCAL_URL;
}

async function startLocalServer() {
  // Reuse an already-running local CUE server
  try {
    const r = await fetch(LOCAL_URL + '/api/health');
    if (r.ok) return;
  } catch {}

  return new Promise(resolve => {
    const serverJs = path.join(__dirname, '..', 'server.js');
    serverProc = spawn(process.execPath, [serverJs], {
      env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    serverProc.stdout.on('data', d => process.stdout.write('[server] ' + d));
    serverProc.stderr.on('data', d => process.stderr.write('[server] ' + d));
    // Wait until HTTP responds
    let tries = 0;
    const check = async () => {
      try {
        const r = await fetch(URL + '/api/health');
        if (r.ok) return resolve();
      } catch {}
      if (++tries > 40) return resolve();
      setTimeout(check, 150);
    };
    check();
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 900,
    minWidth: 360,
    minHeight: 520,
    title: 'CUE — AI Song & Movie Identifier',
    backgroundColor: '#0c0b0a',
    icon: path.join(__dirname, '..', 'public', 'icon-192.png'),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  });
  win.loadURL(URL);
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(URL)) { e.preventDefault(); shell.openExternal(url); }
  });
  win.on('closed', () => { win = null; });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    await resolveTarget();
    if (URL === LOCAL_URL) await startLocalServer();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { if (serverProc) serverProc.kill(); });
}
