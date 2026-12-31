/**
 * CUE Desktop (Electron) — app window + background mode.
 *
 * Background mode: CUE lives in the system tray. Press Ctrl+Alt+C (or use the
 * tray menu) anywhere on Windows and it records 12 seconds from the mic in a
 * hidden window, identifies the song via CUE Cloud, and pops a notification
 * with the result. Clicking the notification opens the app with the answer.
 */
const { app, BrowserWindow, Menu, Notification, Tray, globalShortcut, nativeImage, session, shell } = require('electron');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.PORT || 8790);
const CLOUD_CANDIDATES = ['https://www.cue.find.io', 'https://cue-media-identifier.onrender.com'];
const LOCAL_URL = 'http://127.0.0.1:' + PORT;
let URL = process.env.CUE_URL || (process.env.CUE_LOCAL ? LOCAL_URL : CLOUD_CANDIDATES[0]);
let serverProc = null;
let win = null;
let tray = null;
let listeningInBackground = false;
const LISTEN_SHORTCUT = 'Control+Alt+C';

async function resolveTarget() {
  if (process.env.CUE_URL || process.env.CUE_LOCAL) return;
  for (const candidate of CLOUD_CANDIDATES) {
    try {
      const r = await fetch(candidate + '/api/health', { signal: AbortSignal.timeout(3000) });
      if (r.ok) { URL = candidate; return; } // cloud is live — desktop needs no local server/PC hosting
    } catch {}
  }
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
    let tries = 0;
    const check = async () => {
      try {
        const r = await fetch(LOCAL_URL + '/api/health');
        if (r.ok) return resolve();
      } catch {}
      if (++tries > 40) return resolve();
      setTimeout(check, 150);
    };
    check();
  });
}

function showWindow() {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  } else {
    createWindow();
  }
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

function notify(title, body) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: path.join(__dirname, '..', 'public', 'icon-192.png') });
  n.on('click', showWindow);
  n.show();
}

// Runs in the hidden renderer: records LISTEN_SECONDS of mic audio, returns base64.
async function recordClipInPage() {
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
    .find(m => { try { return MediaRecorder.isTypeSupported(m); } catch { return false; } }) || '';
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = [];
  rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  rec.start(250);
  await new Promise(r => setTimeout(r, 12000));
  rec.stop();
  await new Promise(r => { rec.onstop = r; });
  stream.getTracks().forEach(t => t.stop());
  const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
  const audioBase64 = await new Promise(res => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(',')[1]);
    fr.readAsDataURL(blob);
  });
  return { audioBase64, mimeType: blob.type };
}

async function recordInHiddenWindow() {
  const hidden = new BrowserWindow({
    show: false,
    width: 420,
    height: 320,
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  });
  try {
    await hidden.loadURL(URL);
    const recording = hidden.webContents.executeJavaScript('(' + recordClipInPage.toString() + ')()', true);
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('Recording timed out')), 30000));
    return await Promise.race([recording, timeout]);
  } finally {
    if (!hidden.isDestroyed()) hidden.destroy();
  }
}

async function backgroundListen() {
  if (listeningInBackground) return;
  listeningInBackground = true;
  notify('CUE Listen', 'Listening for 12 seconds — play or sing the song…');
  try {
    const { audioBase64, mimeType } = await recordInHiddenWindow();
    const resp = await fetch(URL + '/api/listen', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64, mimeType })
    });
    const d = await resp.json().catch(() => ({}));
    if (resp.ok && d.found) {
      notify('CUE identified it', (d.title || '') + (d.creator ? ' — ' + d.creator : ''));
      if (win && !win.isDestroyed()) {
        win.webContents.executeJavaScript(
          'window.dispatchEvent(new CustomEvent("cue:result", { detail: ' + JSON.stringify(d) + ' }))'
        ).catch(() => {});
      }
    } else if (resp.status === 429) {
      notify('CUE Listen', 'Daily free limit reached — open CUE to upgrade.');
      showWindow();
    } else {
      notify('CUE Listen', "Couldn't identify that clip — move closer to the music and try again.");
    }
  } catch (err) {
    notify('CUE Listen', 'Listening failed: ' + (err && err.message ? err.message : err));
  } finally {
    listeningInBackground = false;
  }
}

function createTray() {
  const iconPath = path.join(__dirname, '..', 'public', 'icon-512.png');
  let icon = nativeImage.createFromPath(iconPath);
  try { icon = icon.resize({ width: 16, height: 16 }); } catch {}
  tray = new Tray(icon);
  tray.setToolTip('CUE — press Ctrl+Alt+C anywhere to listen in the background');
  const menu = Menu.buildFromTemplate([
    { label: 'Open CUE', click: showWindow },
    { label: 'Listen in background (Ctrl+Alt+C)', click: () => backgroundListen() },
    { type: 'separator' },
    { label: 'Quit CUE', click: () => app.quit() }
  ]);
  tray.setContextMenu(menu);
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    // Allow microphone capture (visible Listen button + hidden background window)
    try {
      session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
        callback(permission === 'media' || permission === 'microphone' || permission === 'audioCapture');
      });
      session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media' || permission === 'microphone' || permission === 'audioCapture');
    } catch {}
    await resolveTarget();
    if (URL === LOCAL_URL) await startLocalServer();
    createWindow();
    createTray();
    try { globalShortcut.register(LISTEN_SHORTCUT, () => backgroundListen()); } catch {}
  });
  // Closing the window keeps CUE alive in the tray for background listening.
  app.on('window-all-closed', () => { if (!tray) app.quit(); });
  app.on('before-quit', () => {
    try { globalShortcut.unregisterAll(); } catch {}
    if (tray) { try { tray.destroy(); } catch {} tray = null; }
    if (serverProc) serverProc.kill();
  });
}
