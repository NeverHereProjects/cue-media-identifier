/* CUE — frontend logic */
(() => {
  const $ = id => document.getElementById(id);
  const form = $('identifyForm');
  const queryEl = $('query');
  const submitBtn = $('submitBtn');
  const loading = $('loading');
  const errorBox = $('errorBox');
  const result = $('result');
  const chips = $('exampleChips');
  const HISTORY_KEY = 'cue.history.v1';
  const USER_KEY = 'cue.userId.v1';
  const NICK_KEY = 'cue.clashNick.v1';
  const BOARD_KEY = 'cue.clashBoard.v1';

  // Anonymous device ID — ties the free daily allowance / Unlimited plan to this browser.
  function getUserId() {
    let id = null;
    try { id = localStorage.getItem(USER_KEY); } catch {}
    if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(id)) {
      id = 'u-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
      try { localStorage.setItem(USER_KEY, id); } catch {}
    }
    return id;
  }
  const USER_ID = getUserId();
  async function apiFetch(pathname, opts = {}) {
    const headers = { ...(opts.headers || {}), 'X-CUE-USER': USER_ID };
    return fetch(pathname, { ...opts, headers });
  }
  // Parse JSON safely: tunnels/proxies can return HTML error pages (e.g. 502 Bad Gateway)
  async function readJsonResponse(resp) {
    const text = await resp.text();
    try { return JSON.parse(text); }
    catch {
      throw new Error(resp.status === 502
        ? 'Server temporarily unavailable (Bad Gateway) — please try again in a moment.'
        : 'Unexpected server response (' + resp.status + ') — please try again.');
    }
  }

  const EXAMPLES = {
    auto: [
      "It's a beautiful day in this neighborhood, a beautiful day for a neighbor",
      "Here's looking at you, kid",
      "A spy who orders his martini shaken, not stirred",
      "A song about a yellow submarine"
    ],
    song: [
      "It's a beautiful day in this neighborhood, a beautiful day for a neighbor",
      "I'm blue, da ba dee da ba daa",
      "80s synth pop song with a guy in a yellow raincoat",
      "That song with the lyric 'Hey, Jude'"
    ],
    movie: [
      "Here's looking at you, kid",
      "A lawyer who fights a giant corporation over a water rights case in China",
      "A cowboy, a bank robber, and a railway baron in a spaghetti western",
      "A boy who receives a letter from a school that teaches magic"
    ]
  };
  const PLACEHOLDERS = {
    auto: "Paste lyrics, a line of dialogue, describe the scene, or type anything you remember…",
    song: "Paste lyrics, describe the melody or vibe, or remember a line from a song…",
    movie: "Paste a quote, describe a scene or plot, or name a character and the actor…"
  };
  const HINTS = {
    auto: "Vague memories work too — try a lyric, a quote, or a scene.",
    song: "Lyric fragments, hummed melodies in words, artist vibes, or release years.",
    movie: "Dialogue lines, plot summaries, character names, or iconic scenes."
  };

  let kind = 'auto';
  let recognition = null;
  let currentFeedback = null;
  let feedbackSent = false;
  let planState = null;

  // ---- PWA registration & install ----
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  let deferredInstall = null;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredInstall = e;
    $('installBtn').hidden = false;
  });
  $('installBtn').addEventListener('click', async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice;
    deferredInstall = null;
    $('installBtn').hidden = true;
  });

  // ---- Health ----
  async function checkHealth() {
    const status = $('aiStatus');
    const text = $('aiStatusText');
    try {
      const r = await apiFetch('/api/health');
      const d = await r.json();
      status.classList.add('online');
      text.textContent = d.cli ? 'AI ONLINE' : (d.mode === 'cloud' ? 'AI ONLINE' : 'CATALOG MODE');
      if (d.priceLabel) {
        const p = $('unlimitedPrice');
        if (p) p.innerHTML = escapeHtml(d.priceLabel.replace(/\/month$/, '')) + '<span>/month</span>';
        const m = $('modalUnlimitedLine');
        if (m) m.textContent = d.priceLabel + ' · unlimited searches';
      }
      if (d.freeLimitPerDay) {
        const f = $('freeLimitLine');
        if (f) f.textContent = d.freeLimitPerDay + ' AI searches per day';
        const mf = $('modalFreeLine');
        if (mf) mf.textContent = d.freeLimitPerDay + ' searches/day';
      }
    } catch {
      status.classList.add('offline');
      text.textContent = 'OFFLINE';
    }
  }
  checkHealth();

  // ---- Plan (free allowance / Unlimited) ----
  function renderPlan() {
    const pill = $('planPill');
    const usageText = $('usageText');
    const upgradeBtns = [$('upgradeBtnTop'), $('upgradeBtnPlans'), $('usageUpgrade')];
    if (!planState) return;
    if (planState.unlimited) {
      pill.textContent = 'UNLIMITED';
      pill.classList.add('unlimited');
      pill.classList.remove('low');
      if (usageText) usageText.textContent = 'Unlimited plan · no daily limit' + (planState.currentPeriodEnd ? ' · renews ' + new Date(planState.currentPeriodEnd).toLocaleDateString() : '');
      upgradeBtns.forEach(b => { if (b) b.hidden = true; });
      const cur = $('currentPlanBtn');
      if (cur) cur.textContent = 'Unlimited active';
    } else {
      const remaining = planState.remainingToday != null ? planState.remainingToday : planState.freeLimitPerDay;
      pill.textContent = 'FREE · ' + remaining + '/' + planState.freeLimitPerDay + ' LEFT';
      pill.classList.remove('unlimited');
      pill.classList.toggle('low', remaining <= 3);
      if (usageText) usageText.textContent = 'Free plan · ' + planState.usedToday + ' of ' + planState.freeLimitPerDay + ' searches used today (resets at midnight UTC)';
      upgradeBtns.forEach(b => { if (b) b.hidden = false; });
    }
  }
  async function refreshPlan() {
    try {
      const r = await apiFetch('/api/plan?userId=' + encodeURIComponent(USER_ID));
      if (!r.ok) return null;
      planState = await r.json();
      renderPlan();
      return planState;
    } catch { return null; }
  }
  refreshPlan();

  // Return from Stripe Checkout
  try {
    const params = new URLSearchParams(location.search);
    if (params.get('upgraded')) {
      toast('Payment received — activating Unlimited…');
      setTimeout(async () => {
        const p = await refreshPlan();
        toast(p && p.unlimited ? 'Welcome to CUE Unlimited!' : 'Unlimited activation is processing — refresh in a moment.');
      }, 2500);
    } else if (params.get('upgrade') === 'cancelled') {
      toast('Checkout cancelled — still on Free plan.');
    }
  } catch {}

  // ---- Pricing modal / checkout ----
  function openPricing() { $('pricingModal').hidden = false; }
  function closePricing() { $('pricingModal').hidden = true; }
  ['upgradeBtnTop', 'usageUpgrade', 'upgradeBtnPlans'].forEach(id => {
    const el = $(id);
    if (el) el.addEventListener('click', openPricing);
  });
  $('planPill').addEventListener('click', () => {
    if (planState && planState.unlimited) {
      toast('Unlimited is active on this device.');
    } else {
      openPricing();
    }
  });
  $('currentPlanBtn').addEventListener('click', () => {
    if (planState && planState.unlimited) toast('Unlimited is active on this device.');
    else openPricing();
  });
  $('pricingClose').addEventListener('click', closePricing);
  $('pricingModal').addEventListener('click', e => { if (e.target === $('pricingModal')) closePricing(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closePricing(); });

  $('checkoutForm').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('checkoutMsg');
    const btn = $('checkoutBtn');
    msg.textContent = '';
    msg.classList.remove('ok');
    btn.disabled = true;
    $('checkoutBtnLabel').textContent = 'Opening secure checkout…';
    try {
      const r = await apiFetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: USER_ID, email: $('checkoutEmail').value.trim(), origin: location.origin })
      });
      const d = await r.json();
      if (d.configured && d.url) {
        location.href = d.url;
        return;
      }
      msg.textContent = d.error
        ? 'Payments are not switched on yet (' + d.error + ')\n' + (Array.isArray(d.setup) ? d.setup.join('\n') : 'See BILLING.md in the project folder.')
        : 'Payments are not switched on yet. See BILLING.md in the project folder.';
    } catch (err) {
      msg.textContent = 'Could not start checkout: ' + err.message;
    } finally {
      btn.disabled = false;
      $('checkoutBtnLabel').textContent = 'Continue to secure checkout';
    }
  });

  // ---- Account: login, cloud backup & restore ----
  let currentUser = null;
  let authMode = 'login';
  function updateAccountUi() {
    const btn = $('accountBtn');
    btn.textContent = currentUser ? (currentUser.nick || 'Account') : 'Log in';
    $('accountSignedOut').hidden = Boolean(currentUser);
    $('accountSignedIn').hidden = !currentUser;
    if (currentUser) {
      $('accountInfo').textContent = 'Signed in as ' + currentUser.email +
        (planState && planState.unlimited ? ' · Unlimited active' : ' · Free plan');
    }
    updateAdminBtn();
  }
  function mergeServerHistory(serverHist) {
    if (!Array.isArray(serverHist) || !serverHist.length) return;
    const local = getHistory();
    const byTitle = new Map();
    [...serverHist, ...local].forEach(h => {
      if (h && h.title && !byTitle.has(h.title)) byTitle.set(h.title, h);
    });
    const merged = [...byTitle.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 50);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(merged)); } catch {}
    renderHistory();
  }
  async function checkSession() {
    try {
      const r = await apiFetch('/api/auth/me');
      const d = await r.json().catch(() => ({}));
      if (d.user) {
        currentUser = d.user;
        updateAccountUi();
        mergeServerHistory(d.history);
      }
    } catch {}
  }
  function setAuthMode(m) {
    authMode = m;
    $('authModeLogin').classList.toggle('active', m === 'login');
    $('authModeRegister').classList.toggle('active', m === 'register');
    $('nickRow').hidden = m !== 'register';
    $('authSubmitLabel').textContent = m === 'register' ? 'Create account' : 'Log in';
    $('accountTitle').textContent = m === 'register' ? 'Create your CUE account' : 'Log in to CUE';
    $('authMsg').textContent = '';
    $('authPassword').autocomplete = m === 'register' ? 'new-password' : 'current-password';
  }
  $('authModeLogin').addEventListener('click', () => setAuthMode('login'));
  $('authModeRegister').addEventListener('click', () => setAuthMode('register'));
  function openAccount() {
    $('authMsg').textContent = '';
    $('accountModal').hidden = false;
    updateAccountUi();
  }
  function closeAccount() { $('accountModal').hidden = true; }
  $('accountBtn').addEventListener('click', openAccount);
  $('accountClose').addEventListener('click', closeAccount);
  $('accountModal').addEventListener('click', e => { if (e.target === $('accountModal')) closeAccount(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAccount(); });

  $('authForm').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('authMsg');
    msg.textContent = '';
    const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
    const payload = {
      email: $('authEmail').value.trim(),
      password: $('authPassword').value,
      nick: $('authNick').value.trim()
    };
    try {
      const r = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const d = await readJsonResponse(r);
      if (!r.ok) throw new Error(d.error || 'Authentication failed');
      currentUser = d.user;
      updateAccountUi();
      mergeServerHistory(d.history);
      closeAccount();
      toast(authMode === 'register' ? 'Account created — welcome to CUE!' : 'Welcome back, ' + (d.user.nick || '') + '!');
      refreshPlan();
    } catch (err) {
      msg.textContent = err.message;
    }
  });

  $('logoutBtn').addEventListener('click', async () => {
    try { await apiFetch('/api/auth/logout', { method: 'POST' }); } catch {}
    currentUser = null;
    updateAccountUi();
    closeAccount();
    toast('Logged out — back to this device’s profile.');
    refreshPlan();
  });

  $('backupExportBtn').addEventListener('click', () => {
    const data = {
      app: 'CUE',
      exportedAt: new Date().toISOString(),
      user: currentUser ? { email: currentUser.email, nick: currentUser.nick } : null,
      history: getHistory(),
      plan: planState ? { plan: planState.plan, unlimited: planState.unlimited } : null
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'cue-backup.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('Backup downloaded (cue-backup.json)');
  });
  $('backupImportBtn').addEventListener('click', () => $('backupFile').click());
  $('backupFile').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const hist = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.history) ? parsed.history : []);
      if (!hist.length) throw new Error('No history found in that file.');
      mergeServerHistory(hist);
      if (currentUser) {
        for (const entry of hist.slice(0, 50)) {
          try { await apiFetch('/api/me/history', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entry }) }); } catch {}
        }
      }
      toast('Backup imported — ' + hist.length + ' finds restored.');
    } catch (err) {
      toast('Import failed: ' + err.message);
    }
  });
  checkSession();

  // ---- Admin dashboard (visible only to admin accounts) ----
  function updateAdminBtn() {
    const b = $('adminBtn');
    if (b) b.hidden = !(currentUser && currentUser.isAdmin);
  }
  $('adminBtn').addEventListener('click', () => {
    $('adminModal').hidden = false;
    loadAdminOverview();
  });
  $('adminClose').addEventListener('click', () => { $('adminModal').hidden = true; });
  $('adminModal').addEventListener('click', e => { if (e.target === $('adminModal')) $('adminModal').hidden = true; });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') $('adminModal').hidden = true; });

  async function loadAdminOverview() {
    const statsEl = $('adminStats');
    const wrap = $('adminUsers');
    try {
      const r = await apiFetch('/api/admin/overview');
      const d = await readJsonResponse(r);
      if (!r.ok) throw new Error(d.error || 'Admin access required');
      const cells = [
        [d.users.total, 'Users'],
        [d.users.unlimited, 'Unlimited'],
        [d.usageToday, 'Searches today'],
        [d.feedback.accuracy == null ? '—' : d.feedback.accuracy + '%', 'Feedback accuracy']
      ];
      statsEl.innerHTML = cells.map(([v, k]) =>
        '<div class="admin-stat"><strong>' + escapeHtml(String(v)) + '</strong><span>' + escapeHtml(k) + '</span></div>'
      ).join('');
      wrap.innerHTML = '';
      if (!d.userList.length) {
        wrap.innerHTML = '<p class="listen-sub" style="margin:0">No users yet.</p>';
        return;
      }
      d.userList.forEach(u => {
        const row = document.createElement('div');
        row.className = 'admin-row';
        const info = document.createElement('div');
        info.className = 'grow';
        info.innerHTML = '<div><strong>' + escapeHtml(u.nick || 'Player') + '</strong> ' +
          '<span style="color:var(--muted)">' + escapeHtml(u.email) + '</span>' +
          (u.isAdmin ? ' <span class="result-badge" style="font-size:8px;padding:3px 7px">ADMIN</span>' : '') + '</div>' +
          '<div style="font-size:12px;color:var(--muted)">' +
          (u.plan === 'unlimited' ? 'Unlimited' : 'Free') + ' · ' + (u.usedToday || 0) + ' searches today · ' +
          (u.historyCount || 0) + ' saved finds</div>';
        row.appendChild(info);
        const grantBtn = document.createElement('button');
        grantBtn.type = 'button';
        grantBtn.className = 'action-link';
        grantBtn.textContent = u.plan === 'unlimited' ? 'Revoke Unlimited' : 'Grant Unlimited';
        grantBtn.addEventListener('click', async () => {
          try {
            const rr = await apiFetch('/api/admin/grant', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ email: u.email, unlimited: u.plan !== 'unlimited' })
            });
            const dd = await readJsonResponse(rr);
            if (!rr.ok) throw new Error(dd.error || 'Failed');
            toast(dd.plan.unlimited ? 'Unlimited granted to ' + u.email : 'Unlimited revoked for ' + u.email);
            loadAdminOverview();
            if (currentUser && currentUser.email === u.email) refreshPlan();
          } catch (err) { toast(err.message); }
        });
        row.appendChild(grantBtn);
        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'action-link';
        resetBtn.textContent = 'Reset today';
        resetBtn.addEventListener('click', async () => {
          try {
            const rr = await apiFetch('/api/admin/reset-usage', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ email: u.email })
            });
            const dd = await readJsonResponse(rr);
            if (!rr.ok) throw new Error(dd.error || 'Failed');
            toast('Daily counter reset for ' + u.email);
            loadAdminOverview();
          } catch (err) { toast(err.message); }
        });
        row.appendChild(resetBtn);
        wrap.appendChild(row);
      });
    } catch (err) {
      statsEl.innerHTML = '';
      wrap.innerHTML = '<p class="listen-sub" style="margin:0">' + escapeHtml(err.message) + '</p>';
    }
  }

  // ---- Mode & examples ----
  function setKind(next) {
    kind = next;
    document.querySelectorAll('.mode').forEach(b => {
      const active = b.dataset.kind === next;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    queryEl.placeholder = PLACEHOLDERS[next];
    $('modeHint').textContent = next === 'auto' ? "I'll figure out which one it is"
      : next === 'song' ? 'Looking for a song title' : 'Looking for a movie title';
    $('dictationHint').textContent = HINTS[next];
    renderExamples();
  }
  function renderExamples() {
    chips.innerHTML = '';
    EXAMPLES[kind].forEach(text => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = text;
      b.addEventListener('click', () => {
        queryEl.value = text;
        updateCount();
        queryEl.focus();
      });
      chips.appendChild(b);
    });
  }
  document.querySelectorAll('.mode').forEach(b => b.addEventListener('click', () => setKind(b.dataset.kind)));
  setKind('auto');

  function updateCount() {
    $('charCount').textContent = queryEl.value.length + ' / 1800';
  }
  queryEl.addEventListener('input', updateCount);

  $('clearBtn').addEventListener('click', () => {
    queryEl.value = '';
    updateCount();
    result.hidden = true;
    errorBox.hidden = true;
    queryEl.focus();
  });

  // ---- Dictation (Chrome / Android Web Speech API) ----
  const micBtn = $('micBtn');
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Speech) {
    micBtn.title = 'Voice dictation requires Chrome or Edge';
    micBtn.style.opacity = '.45';
  }
  micBtn.addEventListener('click', () => {
    if (!Speech) { toast('Voice dictation needs Chrome or Edge'); return; }
    if (recognition) { recognition.stop(); return; }
    recognition = new Speech();
    recognition.lang = navigator.language || 'en-US';
    recognition.interimResults = false;
    recognition.continuous = false;
    micBtn.classList.add('listening');
    const base = queryEl.value.trim();
    recognition.onresult = e => {
      const heard = e.results[0][0].transcript;
      queryEl.value = (base ? base + ' ' : '') + heard;
      updateCount();
      toast('Heard: "' + heard.slice(0, 60) + '"');
    };
    recognition.onerror = e => toast('Mic error: ' + e.error);
    recognition.onend = () => {
      micBtn.classList.remove('listening');
      recognition = null;
    };
    recognition.start();
  });

  // ---- Listen & identify (Shazam-style mic capture) ----
  const LISTEN_SECONDS = 12;
  let listenStream = null;
  let listenRecorder = null;
  let listenChunks = [];
  let listenWakeLock = null;
  let listenCountdown = null;
  let listenDeadline = 0;
  let listenCancelled = false;
  let listeningNow = false;

  function pickListenMime() {
    if (!window.MediaRecorder) return '';
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
    for (const m of candidates) {
      try { if (MediaRecorder.isTypeSupported(m)) return m; } catch {}
    }
    return '';
  }
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
      reader.onerror = () => reject(new Error('Could not read recording'));
      reader.readAsDataURL(blob);
    });
  }
  function cleanupListenUi() {
    clearInterval(listenCountdown);
    listenCountdown = null;
    $('listenModal').hidden = true;
    if (listenWakeLock) { try { listenWakeLock.release(); } catch {} listenWakeLock = null; }
    if (listenStream) { listenStream.getTracks().forEach(t => { try { t.stop(); } catch {} }); listenStream = null; }
    $('listenBtn').disabled = false;
    listeningNow = false;
  }
  async function startListening() {
    if (listeningNow) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      toast('Listening needs a modern browser with microphone support (Chrome/Edge/Safari, HTTPS).');
      return;
    }
    try {
      listenStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      });
    } catch (err) {
      toast('Microphone permission denied — allow mic access to use Listen. (' + err.message + ')');
      return;
    }
    listenCancelled = false;
    listeningNow = true;
    $('listenBtn').disabled = true;
    listenChunks = [];
    const mime = pickListenMime();
    try {
      listenRecorder = new MediaRecorder(listenStream, mime ? { mimeType: mime } : undefined);
    } catch (err) {
      toast('Could not start recording: ' + err.message);
      cleanupListenUi();
      return;
    }
    listenRecorder.ondataavailable = e => { if (e.data && e.data.size) listenChunks.push(e.data); };
    listenRecorder.onstop = () => { finishListening(); };
    listenRecorder.start(250);

    $('listenModal').hidden = false;
    $('listenCount').textContent = LISTEN_SECONDS;
    $('listenTitle').textContent = 'Listening…';
    $('listenSub').textContent = 'Play or sing the song near your mic — hold steady for ' + LISTEN_SECONDS + ' seconds.';
    try { if (navigator.wakeLock) listenWakeLock = await navigator.wakeLock.request('screen'); } catch {}

    listenDeadline = Date.now() + LISTEN_SECONDS * 1000;
    listenCountdown = setInterval(() => {
      const remaining = Math.max(0, (listenDeadline - Date.now()) / 1000);
      $('listenCount').textContent = Math.ceil(remaining);
      if (remaining <= 0) {
        clearInterval(listenCountdown);
        try { if (listenRecorder && listenRecorder.state !== 'inactive') listenRecorder.stop(); } catch {}
      }
    }, 100);
  }
  $('listenCancel').addEventListener('click', () => {
    listenCancelled = true;
    try { if (listenRecorder && listenRecorder.state !== 'inactive') listenRecorder.stop(); } catch {}
  });
  $('listenBtn').addEventListener('click', startListening);
  // External trigger (e.g. Electron background shortcut drives the visible page)
  window.CUE_LISTEN = { start: startListening };

  async function finishListening() {
    const recorder = listenRecorder;
    const cancelled = listenCancelled;
    listenRecorder = null;
    cleanupListenUi();
    if (cancelled) { toast('Listening cancelled'); return; }

    const mimeType = (recorder && recorder.mimeType) || 'audio/webm';
    const blob = new Blob(listenChunks, { type: mimeType });
    listenChunks = [];
    if (!blob.size || blob.size < 4000) {
      toast('Clip too short — press Listen and hold the full ' + LISTEN_SECONDS + ' seconds near the music.');
      return;
    }

    errorBox.hidden = true;
    result.hidden = true;
    loading.hidden = false;
    submitBtn.disabled = true;
    submitBtn.querySelector('.btn-label').textContent = 'Listening… identifying';
    try {
      const audioBase64 = await blobToBase64(blob);
      const resp = await apiFetch('/api/listen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64, mimeType, userId: USER_ID })
      });
      const data = await readJsonResponse(resp);
      if (resp.status === 429 && data.code === 'LIMIT_REACHED') {
        if (data.plan) { planState = data.plan; renderPlan(); }
        errorBox.textContent = data.error || 'Daily free limit reached. Upgrade to Unlimited.';
        errorBox.hidden = false;
        openPricing();
        return;
      }
      if (!resp.ok) throw new Error(data.error || 'Audio identification failed');
      if (data.plan) { planState = data.plan; renderPlan(); }
      const label = data.transcript
        ? 'Heard: "' + data.transcript.slice(0, 140) + '"'
        : 'Audio clip (Listen)';
      renderResult(data, label);
      if (data.found) {
        addHistory(data, label);
      } else {
        toast(data.transcript
          ? 'Heard: "' + data.transcript.slice(0, 80) + '" — not enough to pin the song. Try closer/louder.'
          : 'Could not identify that clip — hold the phone closer to the music and try again.');
      }
    } catch (err) {
      errorBox.textContent = err.message || 'Audio identification failed. Please try again.';
      errorBox.hidden = false;
    } finally {
      loading.hidden = true;
      submitBtn.disabled = false;
      submitBtn.querySelector('.btn-label').textContent = 'Identify with AI';
    }
  }

  // Result pushed in by the desktop background listener (Electron)
  window.addEventListener('cue:result', e => {
    const d = e.detail;
    if (!d || !d.title) return;
    if (d.plan) { planState = d.plan; renderPlan(); }
    errorBox.hidden = true;
    renderResult(d, d.query || 'Audio clip (Listen)');
    if (d.found) addHistory(d, d.query || 'Audio clip (Listen)');
  });

  // ---- Submit ----
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const q = queryEl.value.trim();
    if (!q) {
      errorBox.textContent = 'Enter a lyric, quote, or description first — or tap one of the examples.';
      errorBox.hidden = false;
      queryEl.focus();
      return;
    }
    errorBox.hidden = true;
    result.hidden = true;
    loading.hidden = false;
    submitBtn.disabled = true;
    submitBtn.querySelector('.btn-label').textContent = 'Identifying…';

    try {
      const resp = await apiFetch('/api/identify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: q, kind, userId: USER_ID })
      });
      const data = await readJsonResponse(resp);
      if (resp.status === 429 && data.code === 'LIMIT_REACHED') {
        if (data.plan) { planState = data.plan; renderPlan(); }
        errorBox.textContent = data.error || 'Daily free limit reached. Upgrade to Unlimited for unlimited searches.';
        errorBox.hidden = false;
        openPricing();
        return;
      }
      if (!resp.ok) throw new Error(data.error || 'Identification failed');
      if (data.plan) { planState = data.plan; renderPlan(); }
      renderResult(data, q);
      addHistory(data, q);
    } catch (err) {
      errorBox.textContent = err.message || 'Something went wrong. Please try again.';
      errorBox.hidden = false;
    } finally {
      loading.hidden = true;
      submitBtn.disabled = false;
      submitBtn.querySelector('.btn-label').textContent = 'Identify with AI';
    }
  });

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function badgeFor(type) {
    if (type === 'song') return 'SONG';
    if (type === 'movie') return 'MOVIE';
    if (type === 'tv') return 'TV SERIES';
    return 'TITLE';
  }
  function linkButton(label, href) {
    if (!href) return '';
    return `<a class="action-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)} ↗</a>`;
  }

  function renderResult(d, q) {
    result.hidden = false;
    $('resultBadge').textContent = badgeFor(d.type);
    $('resultSource').textContent = d.found
      ? (d.source === 'catalog' ? 'CATALOG MATCH'
        : (d.source === 'feedback' || d.mode === 'feedback' ? 'FROM USER CORRECTION · GITHUB'
          : (d.fromCache ? 'AI · CACHED' : 'AI IDENTIFICATION')))
      : 'NO MATCH';

    const art = $('resultArt');
    const monogram = $('artMonogram');
    if (d.artwork) {
      art.innerHTML = `<img src="${escapeHtml(d.artwork)}" alt="Cover art for ${escapeHtml(d.title)}" onerror="this.remove()" />`;
    } else {
      art.innerHTML = `<span class="art-monogram">${escapeHtml((d.title || 'C').charAt(0).toUpperCase())}</span>`;
    }

    $('resultTitle').textContent = d.found ? d.title : 'Could not pin it down';
    const credit = [d.creator, d.year].filter(Boolean).join(' · ');
    $('resultCredit').textContent = credit || (d.found ? 'Details unavailable' : 'Try adding a lyric, quote, or plot detail.');

    const pct = Math.round(d.confidence || 0);
    $('confidenceVal').textContent = pct + '%';
    requestAnimationFrame(() => { $('confidenceFill').style.width = pct + '%'; });

    $('resultReason').textContent = d.reason || '';

    // ---- Why this match? (explanation + evidence) ----
    const whyBox = $('whyBox');
    const explanation = d.explanation || d.reason || '';
    if (d.found && explanation) {
      whyBox.hidden = false;
      $('resultExplanation').textContent = explanation;
      const evList = $('evidenceList');
      evList.innerHTML = '';
      (Array.isArray(d.evidence) ? d.evidence : []).slice(0, 4).forEach(ev => {
        const li = document.createElement('li');
        li.textContent = ev;
        evList.appendChild(li);
      });
      const warn = $('feedbackWarning');
      if (d.feedbackWarning) {
        warn.hidden = false;
        warn.textContent = d.feedbackWarning;
      } else {
        warn.hidden = true;
        warn.textContent = '';
      }
    } else {
      whyBox.hidden = true;
    }

    resetFeedback(d, q);
    setupMediaPlayer(d);

    const altWrap = $('alternatives');
    const altChips = $('altChips');
    altChips.innerHTML = '';
    if (Array.isArray(d.alternatives) && d.alternatives.length && d.found) {
      altWrap.hidden = false;
      d.alternatives.forEach(alt => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'chip';
        b.textContent = alt;
        b.addEventListener('click', () => {
          queryEl.value = alt;
          updateCount();
          form.requestSubmit();
        });
        altChips.appendChild(b);
      });
    } else {
      altWrap.hidden = true;
    }

    const links = d.links || {};
    const actions = $('resultActions');
    actions.innerHTML = '';
    if (d.found) {
      const song = d.type === 'song';
      actions.innerHTML = (song ? [
        linkButton('Listen on YouTube', links.youtube),
        linkButton('Apple Music', (d.catalog && d.catalog.url) || links.itunes),
        linkButton('Wikipedia', links.wikipedia)
      ] : [
        linkButton('Watch full movie', links.youtubeMovies || links.youtube),
        linkButton('Apple TV', links.appleTv || links.wikipedia),
        linkButton('IMDb', links.imdb)
      ]).concat([
        `<button type="button" class="action-link" id="copyBtn">Copy answer</button>`
      ]).join('');
      const copyBtn = $('copyBtn');
      if (copyBtn) copyBtn.addEventListener('click', async () => {
        const text = `${d.title}${credit ? ' (' + credit + ')' : ''} — identified by CUE`;
        try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); }
        catch { toast(text); }
      });
      if (navigator.share) {
        const share = document.createElement('button');
        share.type = 'button';
        share.className = 'action-link';
        share.textContent = 'Share';
        share.addEventListener('click', () => navigator.share({ title: 'CUE', text: `${d.title}${credit ? ' — ' + credit : ''}` }).catch(() => {}));
        actions.appendChild(share);
      }
    }
    result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---- Feedback: does the output match? (saved to GitHub, improves future answers) ----
  function resetFeedback(d, q) {
    currentFeedback = {
      title: d.title || '',
      creator: d.creator || '',
      confidence: d.confidence || 0,
      query: q,
      kind,
      alternatives: Array.isArray(d.alternatives) ? d.alternatives : []
    };
    feedbackSent = false;
    const box = $('feedbackBox');
    box.hidden = !d.found;
    $('fbCorrectionForm').hidden = true;
    $('fbDone').hidden = true;
    $('fbDone').textContent = '';
    $('fbCorrection').value = '';
    [$('fbYes'), $('fbNo')].forEach(b => {
      b.disabled = false;
      b.classList.remove('selected');
    });
  }

  // ---- Media player: play songs (30s preview) / trailers, download previews ----
  function setupMediaPlayer(d) {
    const wrap = $('mediaPlayer');
    const audio = $('resultAudio');
    const trailerWrap = $('trailerWrap');
    const trailerFrame = $('trailerFrame');
    const playBtn = $('mediaPlayBtn');
    const downloadBtn = $('mediaDownloadBtn');
    const trailerBtn = $('mediaTrailerBtn');
    const storeBtn = $('mediaStoreBtn');
    const note = $('mediaNote');

    try { audio.pause(); } catch {}
    audio.removeAttribute('src');
    try { audio.load(); } catch {}
    audio.hidden = true;
    trailerFrame.innerHTML = '';
    trailerWrap.hidden = true;
    playBtn.hidden = true;
    playBtn.onclick = null;
    downloadBtn.hidden = true;
    downloadBtn.removeAttribute('href');
    trailerBtn.hidden = true;
    trailerBtn.removeAttribute('href');
    if (storeBtn) { storeBtn.hidden = true; storeBtn.removeAttribute('href'); }
    note.textContent = '';

    if (!d.found) { wrap.hidden = true; return; }
    wrap.hidden = false;
    const links = d.links || {};
    const preview = d.previewUrl || (d.catalog && d.catalog.preview) || '';
    const unlimited = Boolean(d.plan && d.plan.unlimited);
    const embedVideo = id => {
      trailerWrap.hidden = false;
      trailerFrame.innerHTML = '<iframe src="https://www.youtube.com/embed/' + id +
        '?autoplay=1&rel=0" title="Video player" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>';
      playBtn.hidden = true;
    };

    if (d.type === 'song') {
      $('mediaPlayerTitle').textContent = unlimited && d.fullVideoId ? 'PLAY FULL SONG' : 'PLAY PREVIEW';
      $('mediaPlayerSub').textContent = d.title + (d.creator ? ' — ' + d.creator : '');
      let noteText = '';
      if (preview) {
        audio.hidden = false;
        audio.src = preview;
        downloadBtn.hidden = false;
        downloadBtn.href = preview;
        downloadBtn.textContent = 'Download preview (30s)';
        noteText = '30-second preview plays above and can be downloaded.';
      }
      if (d.fullVideoId) {
        playBtn.hidden = false;
        playBtn.textContent = 'Play full song';
        playBtn.onclick = () => embedVideo(d.fullVideoId);
        noteText += (noteText ? ' ' : '') + 'Unlimited: the full song streams in-app above (YouTube).';
      } else if (d.fullLocked) {
        playBtn.hidden = false;
        playBtn.textContent = 'Play full song — Unlimited';
        playBtn.onclick = () => openPricing();
        noteText += (noteText ? ' ' : '') + 'Full-song playback is an Unlimited perk — upgrade for unlimited searches + full songs.';
      } else if (!preview) {
        trailerBtn.hidden = false;
        trailerBtn.href = links.youtube || '#';
        trailerBtn.textContent = 'Listen on YouTube';
        noteText = 'No preview audio was found for this song — use YouTube / Apple Music below to hear the full track.';
      }
      note.textContent = noteText;
      return;
    }

    // Movies / TV: Free = trailer; Unlimited = full movie on YouTube (+ official stores).
    $('mediaPlayerSub').textContent = d.title + (d.year ? ' (' + d.year + ')' : '');
    if (unlimited && d.fullMovieId) {
      $('mediaPlayerTitle').textContent = 'WATCH FULL MOVIE';
      playBtn.hidden = false;
      playBtn.textContent = 'Play full movie';
      playBtn.onclick = () => embedVideo(d.fullMovieId);
      trailerBtn.hidden = false;
      trailerBtn.href = d.fullMovieUrl || links.youtubeMovies || links.youtube || '#';
      trailerBtn.textContent = 'Watch on YouTube';
      downloadBtn.hidden = false;
      downloadBtn.href = links.appleTv || '#';
      downloadBtn.textContent = 'Apple TV';
      if (storeBtn) { storeBtn.hidden = false; storeBtn.href = links.amazon || '#'; storeBtn.textContent = 'Amazon'; }
      note.textContent = 'Unlimited: watch the full movie in-app above or on YouTube / official stores.';
    } else if (d.trailerId) {
      $('mediaPlayerTitle').textContent = 'TRAILER';
      playBtn.hidden = false;
      playBtn.textContent = 'Play trailer';
      playBtn.onclick = () => embedVideo(d.trailerId);
      trailerBtn.hidden = false;
      trailerBtn.href = d.trailerUrl || links.youtube || '#';
      trailerBtn.textContent = 'Open trailer on YouTube';
      downloadBtn.hidden = false;
      downloadBtn.href = links.appleTv || '#';
      downloadBtn.textContent = 'Apple TV (full movie)';
      if (storeBtn) { storeBtn.hidden = false; storeBtn.href = links.amazon || '#'; storeBtn.textContent = 'Amazon (full movie)'; }
      note.textContent = d.fullMovieLocked
        ? 'Free plan shows the trailer. Unlimited unlocks the full movie on YouTube — tap Upgrade in the top bar.'
        : 'Trailer above. The full movie is on Apple TV / Amazon / YouTube Movies (buttons above).';
    } else {
      $('mediaPlayerTitle').textContent = 'WATCH FULL MOVIE';
      trailerBtn.hidden = false;
      trailerBtn.href = links.youtubeMovies || links.youtube || '#';
      trailerBtn.textContent = 'Watch full movie';
      downloadBtn.hidden = false;
      downloadBtn.href = links.appleTv || '#';
      downloadBtn.textContent = 'Apple TV';
      if (storeBtn) { storeBtn.hidden = false; storeBtn.href = links.amazon || '#'; storeBtn.textContent = 'Amazon'; }
      note.textContent = 'Streams the full movie from official stores (YouTube Movies, Apple TV, Amazon) — CUE links you straight there and does not host movie files.';
    }
  }

  async function sendFeedback(correct, correction = '') {
    if (feedbackSent || !currentFeedback) return;
    feedbackSent = true;
    const yesBtn = $('fbYes');
    const noBtn = $('fbNo');
    yesBtn.disabled = true;
    noBtn.disabled = true;
    (correct ? yesBtn : noBtn).classList.add('selected');
    const done = $('fbDone');
    done.hidden = false;
    done.textContent = correct ? 'Saving your confirmation…' : 'Saving your correction…';
    try {
      const r = await apiFetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...currentFeedback, correct, correction })
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Could not save feedback');
      const where = d.storage === 'github'
        ? 'saved to GitHub (' + (d.repo || 'repo') + ' · .cue/feedback.json' + (correct ? '' : ' + a cue-feedback issue') + ')'
        : 'saved locally for now (connect GitHub + GITHUB_TOKEN to store it in your repo)';
      done.textContent = correct
        ? 'Thanks — confirmed. ' + where + ' Future similar clues will prefer this answer.'
        : 'Thanks — correction saved. ' + where + ' CUE will avoid this wrong answer next time.';
      toast(correct ? 'Feedback saved — thank you!' : 'Correction saved — CUE will learn from it.');
    } catch (err) {
      done.textContent = 'Could not save feedback: ' + err.message;
      feedbackSent = false;
      yesBtn.disabled = false;
      noBtn.disabled = false;
      yesBtn.classList.remove('selected');
      noBtn.classList.remove('selected');
    }
  }

  $('fbYes').addEventListener('click', () => sendFeedback(true));
  $('fbNo').addEventListener('click', () => {
    $('fbCorrectionForm').hidden = false;
    $('fbCorrection').focus();
  });
  $('fbCorrectionForm').addEventListener('submit', e => {
    e.preventDefault();
    sendFeedback(false, $('fbCorrection').value.trim().slice(0, 180));
  });

  // ---- History ----
  function getHistory() {
    try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch { return []; }
  }
  function addHistory(d, q) {
    if (!d.found) return;
    const entry = { title: d.title, creator: d.creator, year: d.year, type: d.type, query: q, ts: Date.now() };
    const list = getHistory().filter(x => x.title !== d.title);
    list.unshift(entry);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 50)));
    renderHistory();
    if (currentUser) {
      apiFetch('/api/me/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entry })
      }).catch(() => {});
    }
  }
  function renderHistory() {
    const list = getHistory();
    const section = $('historySection');
    const wrap = $('historyList');
    if (!list.length) { section.hidden = true; return; }
    section.hidden = false;
    wrap.innerHTML = '';
    list.forEach(item => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'history-item';
      b.innerHTML = `<div class="h-type">${escapeHtml(badgeFor(item.type))}${item.year ? ' · ' + escapeHtml(item.year) : ''}</div>` +
        `<div class="h-title">${escapeHtml(item.title)}</div>` +
        `<div class="h-query">${escapeHtml(item.query)}</div>`;
      b.addEventListener('click', () => {
        queryEl.value = item.query;
        updateCount();
        setKind(item.type === 'movie' || item.type === 'tv' ? 'movie' : 'song');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      wrap.appendChild(b);
    });
  }
  $('clearHistory').addEventListener('click', () => {
    localStorage.removeItem(HISTORY_KEY);
    renderHistory();
    toast('History cleared');
  });
  renderHistory();

  // ---- CUE CLASH (Meloclash-style music blind test) ----
  const CLASH_QUESTIONS = 10;
  let clashMode = 'clash';
  let clashDiff = 'medium';
  let clashArtist = 'All';
  let game = null;
  let timerTick = null;

  try { $('clashNick').value = localStorage.getItem(NICK_KEY) || ''; } catch {}

  document.querySelectorAll('[data-gmode]').forEach(b => b.addEventListener('click', () => {
    clashMode = b.dataset.gmode;
    document.querySelectorAll('[data-gmode]').forEach(x => x.classList.toggle('active', x === b));
    refreshSetupBoard();
  }));
  document.querySelectorAll('[data-diff]').forEach(b => b.addEventListener('click', () => {
    clashDiff = b.dataset.diff;
    document.querySelectorAll('[data-diff]').forEach(x => x.classList.toggle('active', x === b));
  }));

  function getBoard() {
    try {
      const arr = JSON.parse(localStorage.getItem(BOARD_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch { return []; }
  }
  function renderBoardInto(el, entries, highlightNick, highlightTs) {
    if (!el) return;
    el.innerHTML = '';
    entries.slice(0, 10).forEach(entry => {
      const li = document.createElement('li');
      const isYou = highlightTs != null ? entry.ts === highlightTs : entry.nick === highlightNick;
      if (isYou) li.className = 'you';
      li.textContent = entry.nick + ' — ' + entry.score + ' pts';
      el.appendChild(li);
    });
  }
  function currentBoardArtist() {
    if (clashMode === 'clue') return 'Clue Quiz';
    return clashArtist === 'All' ? 'Top Hits' : clashArtist;
  }
  async function refreshSetupBoard() {
    const artist = currentBoardArtist();
    const titleEl = $('boardTitle');
    if (titleEl) titleEl.textContent = 'ONLINE LEADERBOARD — ' + artist.toUpperCase();
    try {
      const r = await apiFetch('/api/game/leaderboard?artist=' + encodeURIComponent(artist));
      const d = await r.json();
      if (!r.ok || !Array.isArray(d.entries)) throw new Error('bad board');
      $('leaderboard').hidden = false;
      renderBoardInto($('boardList'), d.entries, null);
      if (!d.entries.length) {
        const li = document.createElement('li');
        li.textContent = 'No scores yet for ' + artist + ' — be the first!';
        $('boardList').appendChild(li);
      }
    } catch {
      // Offline fallback: device-local board
      const entries = getBoard().sort((a, b) => b.score - a.score);
      $('leaderboard').hidden = !entries.length;
      renderBoardInto($('boardList'), entries, null);
    }
  }

  async function loadArtists() {
    const wrap = $('artistChips');
    try {
      const r = await apiFetch('/api/game/artists');
      const d = await r.json();
      const artists = ['All', ...(Array.isArray(d.artists) ? d.artists : [])];
      wrap.innerHTML = '';
      artists.forEach(name => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'artist-chip' + (name === clashArtist ? ' active' : '');
        b.textContent = name === 'All' ? 'All artists · Top hits' : name;
        b.addEventListener('click', () => {
          clashArtist = name;
          wrap.querySelectorAll('.artist-chip').forEach(x => x.classList.toggle('active', x === b));
          refreshSetupBoard();
        });
        wrap.appendChild(b);
      });
    } catch {
      wrap.innerHTML = '<span class="clash-loading">Could not load artists — Top Hits will be used.</span>';
    }
  }
  loadArtists();
  refreshSetupBoard();

  function stopTimer() {
    if (timerTick) { clearInterval(timerTick); timerTick = null; }
  }
  function setTimerUi(remaining, total) {
    const pct = total > 0 ? Math.max(0, Math.min(100, (remaining / total) * 100)) : 0;
    $('clashTimerFill').style.width = pct + '%';
    $('clashTimerText').textContent = remaining.toFixed(1) + 's';
    $('clashTimerWrap').classList.toggle('urgent', remaining <= 3 && remaining > 0);
  }
  function startTimer(totalSeconds) {
    stopTimer();
    setTimerUi(totalSeconds, totalSeconds);
    const started = Date.now();
    timerTick = setInterval(() => {
      if (!game || game.answered) { stopTimer(); return; }
      const remaining = totalSeconds - (Date.now() - started) / 1000;
      if (remaining <= 0) {
        setTimerUi(0, totalSeconds);
        stopTimer();
        answerClash('', true);
        return;
      }
      setTimerUi(remaining, totalSeconds);
    }, 100);
  }
  function normTitleClient(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }
  function updateHud() {
    if (!game) return;
    $('clashRound').textContent = Math.min(game.round, CLASH_QUESTIONS) + '/' + CLASH_QUESTIONS;
    $('clashScore').textContent = game.score;
    $('clashStreak').textContent = game.streak;
  }

  async function nextRound() {
    if (!game) return;
    if (game.round >= CLASH_QUESTIONS) { endGame(); return; }
    game.round++;
    game.answered = false;
    game.current = null;
    game.timerStarted = false;
    stopTimer();
    $('clashFeedback').hidden = true;
    $('clashOptions').innerHTML = '';
    $('clashTimerWrap').style.display = clashMode === 'clash' ? '' : 'none';
    $('clashArtWrap').classList.remove('revealed');
    $('clashArtWrap').innerHTML = '<span class="art-monogram" id="clashArtMono">?</span>';
    $('clashClue').textContent = 'Loading next question…';
    $('clashNow').textContent = clashMode === 'clash' ? 'Get ready…' : 'Read the clue and pick the song';
    updateHud();

    let data;
    try {
      const r = await apiFetch('/api/game/round', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: clashMode, difficulty: clashDiff, artist: clashArtist, exclude: game.usedTitles || [] })
      });
      data = await readJsonResponse(r);
      if (!r.ok) throw new Error(data.error || 'Could not load a question');
    } catch (err) {
      toast('Game error: ' + err.message);
      quitGame();
      return;
    }
    game.current = data;
    game.roundStartedAt = Date.now();

    if (data.artwork) {
      $('clashArtWrap').innerHTML = '';
      const img = document.createElement('img');
      img.src = data.artwork;
      img.alt = 'Album artwork (hidden until you answer)';
      $('clashArtWrap').appendChild(img);
    }

    const isClue = data.mode === 'clue';
    document.querySelector('.clash-controls').style.display = isClue ? 'none' : '';
    if (isClue) {
      $('clashClue').textContent = data.clue || '';
      setTimerUi(0, 1);
    } else {
      $('clashClue').textContent = 'Listen to the ' + (data.seconds || 10) + '-second preview and name the song.';
      const audio = $('clashAudio');
      audio.src = data.audio || '';
      audio.load();
      audio.onplay = () => {
        $('clashNow').textContent = 'Playing… answer fast for more points!';
        if (game && !game.timerStarted && !game.answered) {
          game.timerStarted = true;
          game.roundStartedAt = Date.now();
          startTimer(data.seconds || 10);
        }
      };
      audio.onpause = () => { $('clashNow').textContent = 'Paused — press play'; };
      audio.play().catch(() => { $('clashNow').textContent = 'Press play to hear the preview'; });
    }

    const optsWrap = $('clashOptions');
    (Array.isArray(data.options) ? data.options : []).forEach(opt => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'clash-option';
      b.dataset.title = opt.title;
      const strong = document.createElement('strong');
      strong.textContent = opt.title;
      const span = document.createElement('span');
      span.textContent = opt.artist || '';
      b.appendChild(strong);
      b.appendChild(span);
      b.addEventListener('click', () => answerClash(opt.title, false));
      optsWrap.appendChild(b);
    });
    updateHud();
  }

  async function answerClash(guess, timedOut) {
    if (!game || game.answered || !game.current) return;
    game.answered = true;
    stopTimer();
    const audio = $('clashAudio');
    try { audio.pause(); } catch {}
    const totalMs = (game.current.seconds || 10) * 1000;
    const elapsedMs = timedOut ? totalMs : Math.max(0, Math.min(totalMs || (Date.now() - game.roundStartedAt), Date.now() - game.roundStartedAt));

    let outcome;
    try {
      const r = await apiFetch('/api/game/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: game.current.id, guess, elapsedMs, streak: game.streak })
      });
      outcome = await readJsonResponse(r);
      if (!r.ok) throw new Error(outcome.error || 'Check failed');
    } catch (err) {
      toast(err.message);
      return;
    }

    if (outcome.correct) {
      game.score += outcome.points || 0;
      game.streak += 1;
      game.bestStreak = Math.max(game.bestStreak, game.streak);
      game.correctCount += 1;
    } else {
      game.streak = 0;
    }
    if (outcome.answer && outcome.answer.title) {
      (game.usedTitles = game.usedTitles || []).push(outcome.answer.title);
    }
    updateHud();

    const answerNorm = normTitleClient(outcome.answer && outcome.answer.title);
    document.querySelectorAll('.clash-option').forEach(btn => {
      btn.disabled = true;
      const isAnswer = normTitleClient(btn.dataset.title) === answerNorm;
      if (isAnswer) btn.classList.add('correct');
      else if (btn.dataset.title === guess) btn.classList.add('wrong');
    });
    $('clashArtWrap').classList.add('revealed');

    const fb = $('clashFeedback');
    const titleEl = $('clashFbTitle');
    titleEl.className = 'clash-fb-title ' + (outcome.correct ? 'good' : 'bad');
    titleEl.textContent = outcome.correct
      ? 'Correct! +' + (outcome.points || 0)
      : (timedOut ? "Time's up!" : 'Not quite');
    $('clashFbPoints').textContent = outcome.correct
      ? 'Base 100 + speed bonus ' + (outcome.speedBonus || 0) + ' + streak bonus ' + (outcome.streakBonus || 0)
      : 'The answer was "' + (outcome.answer.title || '') + '" by ' + (outcome.answer.artist || '');
    $('clashFbExplain').textContent = outcome.explanation || outcome.hint || '';
    $('clashNext').textContent = game.round >= CLASH_QUESTIONS ? 'See results' : 'Next question';
    fb.hidden = false;
  }

  function endGame() {
    if (!game) return;
    stopTimer();
    try { $('clashAudio').pause(); } catch {}
    const nick = game.nick;
    const entry = { nick, score: game.score, date: new Date().toISOString().slice(0, 10) };
    const board = getBoard();
    board.push(entry);
    board.sort((a, b) => b.score - a.score);
    try { localStorage.setItem(BOARD_KEY, JSON.stringify(board.slice(0, 50))); } catch {}
    $('clashStage').hidden = true;
    $('clashEnd').hidden = false;
    $('clashEndLine').textContent = nick + ' — ' + game.score + ' points · ' + game.correctCount + '/' + CLASH_QUESTIONS +
      ' correct · best streak ' + game.bestStreak;
    renderBoardInto($('endBoardList'), board, nick);
    // Submit to the online per-artist leaderboard, then re-render with the global board.
    const boardArtist = currentBoardArtist();
    const finalCorrect = game.correctCount;
    const endTitle = $('endBoardTitle');
    if (endTitle) endTitle.textContent = 'ONLINE LEADERBOARD — ' + boardArtist.toUpperCase();
    (async () => {
      try {
        const r = await apiFetch('/api/game/score', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nick, artist: boardArtist, score: entry.score, correct: finalCorrect })
        });
        const d = await readJsonResponse(r);
        if (r.ok && Array.isArray(d.board)) {
          renderBoardInto($('endBoardList'), d.board, nick, d.entry && d.entry.ts);
          if (d.rank) $('clashEndLine').textContent += ' · Rank #' + d.rank + ' for ' + boardArtist + '!';
        }
      } catch {}
    })();
    refreshSetupBoard();
    game = null;
  }

  function quitGame() {
    stopTimer();
    try { $('clashAudio').pause(); } catch {}
    game = null;
    $('clashStage').hidden = true;
    $('clashEnd').hidden = true;
    $('clashSetup').hidden = false;
    refreshSetupBoard();
  }

  function startGame() {
    const nick = $('clashNick').value.trim().slice(0, 24) || 'Player';
    $('clashNick').value = nick;
    try { localStorage.setItem(NICK_KEY, nick); } catch {}
    game = { nick, round: 0, score: 0, streak: 0, bestStreak: 0, correctCount: 0, answered: false, current: null, timerStarted: false, roundStartedAt: Date.now(), usedTitles: [] };
    $('clashSetup').hidden = true;
    $('clashEnd').hidden = true;
    $('clashStage').hidden = false;
    nextRound();
    document.getElementById('clash').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  $('clashStart').addEventListener('click', startGame);
  $('clashAgain').addEventListener('click', startGame);
  $('clashQuit').addEventListener('click', quitGame);
  $('clashNext').addEventListener('click', () => {
    if (!game) return;
    if (game.round >= CLASH_QUESTIONS) endGame();
    else nextRound();
  });
  $('clashPlayBtn').addEventListener('click', () => {
    const audio = $('clashAudio');
    if (!game || game.answered || clashMode === 'clue') return;
    if (audio.paused) audio.play().catch(() => toast('Could not play preview'));
    else audio.pause();
  });

  // ---- Toast ----
  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2800);
  }
})();
