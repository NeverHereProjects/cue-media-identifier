/**
 * CUE Desktop (Electron) — app window + floating bubble + background mode.
 *
 * Floating bubble: a small always-on-top circle (bottom-right). Tap it — or
 * press Ctrl+Alt+C anywhere, even while scrolling TikTok in another window —
 * and CUE records 12 seconds from the mic in a hidden window, identifies the
 * song via the CUE Cloud, and shows the title + matched lyric inside the
 * bubble (plus a desktop notification). Clicking the bubble after a result
 * opens the full app with the answer.
 */
const { app, BrowserWindow, Menu, Notification, Tray, globalShortcut, ipcMain, nativeImage, screen, session, shell } = require('electron');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.PORT || 8790);
const CLOUD_CANDIDATES = ['https://www.cue.find.io', 'https://cue-media-identifier.onrender.com'];
const LOCAL_URL = 'http://127.0.0.1:' + PORT;
let URL = process.env.CUE_URL || (process.env.CUE_LOCAL ? LOCAL_URL : CLOUD_CANDIDATES[0]);
let serverProc = null;
let win = null;
let tray = null;
let widgetWin = null;
let widgetResetTimer = null;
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

// ---------------- Floating bubble widget ----------------
const WIDGET_HTML = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><style>',
  '*{box-sizing:border-box}html,body{margin:0;height:100%;background:transparent;overflow:hidden;font-family:Segoe UI,system-ui,sans-serif}',
  '#bubble{width:132px;height:132px;margin:22px auto;border-radius:50%;cursor:pointer;-webkit-app-region:drag;',
  'background:radial-gradient(circle at 35% 30%,#2b2519,#141210 75%);border:2px solid rgba(216,195,154,.75);',
  'box-shadow:0 10px 34px rgba(0,0,0,.55),inset 0 0 24px rgba(216,195,154,.10);',
  'display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;color:#f2ece2;padding:12px}',
  '#bubble.listening{animation:pulseRing 1.3s ease-out infinite}',
  '@keyframes pulseRing{0%{box-shadow:0 0 0 0 rgba(216,195,154,.45),0 10px 34px rgba(0,0,0,.55)}70%{box-shadow:0 0 0 22px rgba(216,195,154,0),0 10px 34px rgba(0,0,0,.55)}100%{box-shadow:0 0 0 0 rgba(216,195,154,0),0 10px 34px rgba(0,0,0,.55)}}',
  '#wIcon{font-size:26px;color:#d8c39a;line-height:1}',
  '#wTitle{font-family:Georgia,serif;font-size:15px;margin-top:4px;max-width:112px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}',
  '#wSub{font-size:10px;color:#989187;margin-top:3px;max-width:112px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}',
  '</style></head><body>',
  '<div id="bubble"><div id="wIcon">&#9836;</div><div id="wTitle">CUE</div><div id="wSub">tap or Ctrl+Alt+C</div></div>',
  '<script>',
  'var state="idle";',
  'window.__cueSet=function(s,data){state=s;var b=document.getElementById("bubble"),t=document.getElementById("wTitle"),u=document.getElementById("wSub");',
  'b.classList.toggle("listening",s==="listening");',
  'if(s==="listening"){t.textContent="Listening\\u2026";u.textContent="12s \\u2014 play the song";}',
  'else if(s==="result"){t.textContent=(data&&data.title)||"Found";u.textContent=(((data&&data.creator)||"")+(data&&data.lyric?" \\u00b7 "+data.lyric:"")).trim()||"tap to open";}',
  'else if(s==="error"){t.textContent="CUE";u.textContent=(data&&data.message)||"tap to try again";}',
  'else{t.textContent="CUE";u.textContent="tap or Ctrl+Alt+C";}};',
  'document.getElementById("bubble").addEventListener("click",function(){',
  'if(state==="result"&&window.cueWidget){window.cueWidget.open();}else if(window.cueWidget){window.cueWidget.start();}});',
  '</script></body></html>'
].join('');

function setWidgetState(state, data = {}) {
  if (!widgetWin || widgetWin.isDestroyed()) return;
  widgetWin.webContents.executeJavaScript(
    'window.__cueSet && window.__cueSet(' + JSON.stringify(state) + ', ' + JSON.stringify(data) + ')'
  ).catch(() => {});
}
function scheduleWidgetIdle(ms) {
  if (widgetResetTimer) clearTimeout(widgetResetTimer);
  widgetResetTimer = setTimeout(() => setWidgetState('idle'), ms);
}

function createWidget() {
  if (widgetWin && !widgetWin.isDestroyed()) { widgetWin.show(); return; }
  widgetWin = new BrowserWindow({
    width: 176,
    height: 176,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  try {
    const { workArea } = screen.getPrimaryDisplay();
    widgetWin.setPosition(workArea.x + workArea.width - 192, workArea.y + workArea.height - 192);
  } catch {}
  widgetWin.setAlwaysOnTop(true, 'screen-saver');
  widgetWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(WIDGET_HTML));
  widgetWin.on('closed', () => { widgetWin = null; });
}

// Runs in the hidden renderer: records 12 seconds of mic audio, returns base64.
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

function lyricLineOf(d) {
  const transcript = String(d.transcript || '').split('\n')[0].trim();
  if (transcript) return transcript.slice(0, 70);
  const ev = Array.isArray(d.evidence) && d.evidence[0] ? String(d.evidence[0]) : '';
  return ev.split('->')[1] ? ev.split('->')[1].trim().slice(0, 70) : ev.slice(0, 70);
}

async function backgroundListen() {
  if (listeningInBackground) return;
  listeningInBackground = true;
  setWidgetState('listening');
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
      setWidgetState('result', { title: d.title || '', creator: d.creator || '', lyric: lyricLineOf(d) });
      scheduleWidgetIdle(20000);
      notify('CUE identified it', (d.title || '') + (d.creator ? ' — ' + d.creator : ''));
      if (win && !win.isDestroyed()) {
        win.webContents.executeJavaScript(
          'window.dispatchEvent(new CustomEvent("cue:result", { detail: ' + JSON.stringify(d) + ' }))'
        ).catch(() => {});
      }
    } else if (resp.status === 429) {
      setWidgetState('error', { message: 'Free limit reached — tap to upgrade' });
      scheduleWidgetIdle(8000);
      notify('CUE Listen', 'Daily free limit reached — open CUE to upgrade.');
      showWindow();
    } else {
      setWidgetState('error', { message: "Couldn't hear it — tap to retry" });
      scheduleWidgetIdle(8000);
      notify('CUE Listen', "Couldn't identify that clip — move closer to the music and try again.");
    }
  } catch (err) {
    setWidgetState('error', { message: 'Mic failed — tap to retry' });
    scheduleWidgetIdle(8000);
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
    {
      label: 'Floating bubble', type: 'checkbox', checked: true,
      click: item => {
        if (item.checked) createWidget();
        else if (widgetWin && !widgetWin.isDestroyed()) widgetWin.close();
      }
    },
    { type: 'separator' },
    { label: 'Quit CUE', click: () => app.quit() }
  ]);
  tray.setContextMenu(menu);
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

ipcMain.on('cue:listen', () => backgroundListen());
ipcMain.on('cue:open', showWindow);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    // Allow microphone capture (visible Listen button, bubble, hidden background window)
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
    createWidget();
    try { globalShortcut.register(LISTEN_SHORTCUT, () => backgroundListen()); } catch {}
  });
  // Closing the window keeps CUE alive in the tray + bubble for background listening.
  app.on('window-all-closed', () => { if (!tray) app.quit(); });
  app.on('before-quit', () => {
    try { globalShortcut.unregisterAll(); } catch {}
    if (widgetResetTimer) clearTimeout(widgetResetTimer);
    if (widgetWin && !widgetWin.isDestroyed()) widgetWin.destroy();
    if (tray) { try { tray.destroy(); } catch {} tray = null; }
    if (serverProc) serverProc.kill();
  });
}
