/**
 * CUE - AI Song & Movie Identifier
 * Zero-dependency Node server: static PWA + cloud/local AI bridge
 * + catalog enrichment (iTunes Search API, Wikipedia API).
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { askAI, askAIAudio, info: aiInfo, queueLength, activeCount } = require('./lib/ai');
const feedback = require('./lib/feedback');
const game = require('./lib/game');
const billing = require('./lib/billing');
const auth = require('./lib/auth');

const PORT = Number(process.env.PORT || process.env.PORT_NUMBER || 8790);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_QUERY = 1800;

// Logged-in users act under their account ID (plan/history follow them across
// devices); anonymous users fall back to the device ID / IP identity.
function resolveUserId(req, bodyUser) {
  const u = auth.userFromRequest(req);
  return u ? 'acct:' + u.id : billing.userIdFor(req, bodyUser);
}
function setSessionCookie(req, res, token) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket && req.socket.encrypted);
  const maxAge = Math.floor(auth.SESSION_MS / 1000);
  res.setHeader('Set-Cookie', 'cue_session=' + encodeURIComponent(token) + '; HttpOnly; Path=/; SameSite=Lax; Max-Age=' + maxAge + (secure ? '; Secure' : ''));
}
function requireAdmin(req, res) {
  const u = auth.userFromRequest(req);
  if (!u) { sendJson(res, 401, { error: 'Log in first.' }); return null; }
  if (!auth.isAdminUser(u)) { sendJson(res, 403, { error: 'Admin access required.' }); return null; }
  return u;
}

function clearSessionCookie(req, res) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket && req.socket.encrypted);
  res.setHeader('Set-Cookie', 'cue_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0' + (secure ? '; Secure' : ''));
}

// -------------------- Helpers --------------------
function stripAnsi(s) {
  return String(s || '').replace(/\x1B\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r/g, '');
}
function extractJson(text) {
  const clean = stripAnsi(text).trim();
  const fence = clean.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1] : clean;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    // try trimming trailing commentary after last valid closing brace
    const slice = body.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
    try { return JSON.parse(slice); } catch { return null; }
  }
}
function normalizeQuery(q) {
  return String(q || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, MAX_QUERY);
}
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
  });
  res.end(body);
}
function readRawBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function readBody(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
      if (data.length > limit) { reject(new Error('Body too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}
async function fetchJson(url, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'CUE-Media-Identifier/1.0 (local app)' }
    });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
  finally { clearTimeout(timer); }
}

// -------------------- AI cache & prompt --------------------
const aiCache = new Map();
let feedbackVersion = 0;
function fbKey(fb) { return feedbackVersion + ':' + (fb.used ? 'fb' : 'none'); }

function buildPrompt(query, kind, feedbackContext = '') {
  const kindHint = kind === 'song'
    ? 'The user believes this is a SONG.'
    : kind === 'movie'
      ? 'The user believes this is a MOVIE or FILM (or TV series if clearly TV).'
      : 'Decide whether this is a SONG, MOVIE, or TV SERIES.';
  return [
    'You are CUE, an expert music and film detective.',
    'Identify the exact song or movie from the user\'s clue: lyrics, a spoken quote, plot description, character names, artist or director hints, a melody description, a soundtrack moment, a filename, or a vague memory.',
    kindHint,
    'Use your own knowledge to reason carefully. Prefer an exact, specific title over a generic guess. If the clue is ambiguous, give your best single answer and list plausible alternatives. If there is genuinely no identifiable work, set "found": false and say why.',
    'You must clearly EXPLAIN WHY you chose the answer: quote or point to the specific words/details in the clue that led to it, connect them to the work (lyrics, scene, character, artist, year), and note why close alternatives fit less well.',
    'Respond with ONLY one valid JSON object. No markdown, no code fences, no extra text. Use exactly these keys:',
    '{"found": true, "type": "song", "title": "Exact Title", "creator": "Artist name for songs, director name for movies", "year": "Release year as string or null", "confidence": 85, "reason": "One short sentence explaining which clue matched.", "explanation": "2-4 sentences explaining step by step why this title is the best match, referencing specific parts of the clue and the work.", "evidence": ["Specific clue phrase or detail -> why it points to this work", "Second matching detail"], "alternatives": ["Other plausible title", "Another plausible title"], "searchTerm": "Short clean title + creator for cover art lookup"}',
    feedbackContext ? '\n' + feedbackContext : '',
    '',
    'CLUE:',
    query
  ].join('\n');
}

function sanitizeResult(raw, fallbackKind) {
  const found = raw && raw.found !== false && Boolean(raw.title);
  const type = ['song', 'movie', 'tv'].includes(raw && raw.type)
    ? raw.type
    : (fallbackKind === 'auto' ? 'song' : fallbackKind);
  return {
    found,
    type,
    title: String((raw && raw.title) || 'Not identified').slice(0, 180),
    creator: String((raw && raw.creator) || '').slice(0, 160),
    year: raw && raw.year != null ? String(raw.year).slice(0, 20) : '',
    confidence: found ? Math.max(0, Math.min(100, Number(raw.confidence) || 70)) : 0,
    reason: String((raw && raw.reason) || '').slice(0, 400),
    explanation: String((raw && raw.explanation) || (raw && raw.reason) || '').slice(0, 1000),
    evidence: Array.isArray(raw && raw.evidence)
      ? raw.evidence.map(x => String(x).slice(0, 260)).filter(Boolean).slice(0, 4)
      : [],
    alternatives: Array.isArray(raw && raw.alternatives)
      ? raw.alternatives.map(x => String(x).slice(0, 140)).filter(Boolean).slice(0, 3)
      : [],
    searchTerm: String((raw && raw.searchTerm) || (raw && raw.title) || '').slice(0, 180),
    source: 'ai'
  };
}

// -------------------- Catalog enrichment --------------------
function similarity(a, b) {
  const na = String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const nb = String(b || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!na || !nb) return 0;
  if (na === nb || na.includes(nb) || nb.includes(na)) return 1;
  const wordsA = na.split(' ').filter(w => w.length > 2);
  const wordsB = nb.split(' ').filter(w => w.length > 2);
  const shared = wordsA.filter(w => wordsB.includes(w)).length;
  return shared / Math.max(1, Math.min(wordsA.length, wordsB.length));
}

async function enrichSong(result) {
  const term = (result.searchTerm || result.title).trim();
  if (!term) return result;
  const [data, fullId] = await Promise.all([
    fetchJson('https://itunes.apple.com/search?media=music&entity=song&limit=5&term=' + encodeURIComponent(term)),
    findYouTubeId((result.title || '') + ' ' + (result.creator || '') + ' official audio')
  ]);
  if (fullId) {
    result.fullVideoId = fullId;
    result.fullVideoUrl = 'https://www.youtube.com/watch?v=' + fullId;
  }
  const items = (data && data.results) || [];
  if (!items.length) return result;
  const best = items
    .map(item => ({ item, score: similarity(result.title, item.trackName) * 2 + similarity(result.creator, item.artistName) }))
    .sort((a, b) => b.score - a.score)[0].item;
  result.artwork = (best.artworkUrl100 || '').replace('100x100bb', '600x600bb');
  result.catalog = {
    name: best.trackName,
    artist: best.artistName,
    album: best.collectionName,
    url: best.trackViewUrl,
    preview: best.previewUrl
  };
  result.previewUrl = best.previewUrl || '';
  return result;
}

const ytIdCache = new Map();
async function findYouTubeId(query) {
  const cacheKey = String(query || '').trim().toLowerCase();
  if (ytIdCache.has(cacheKey)) return ytIdCache.get(cacheKey);
  let result = null;
  const q = encodeURIComponent(String(query || '').trim());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const r = await fetch('https://www.youtube.com/results?search_query=' + q, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    });
    if (r.ok) {
      const html = await r.text();
      const ids = [...html.matchAll(/"videoId":"([A-Za-z0-9_-]{11})"/g)].map(m => m[1]);
      const unique = [...new Set(ids)];
      result = unique.length ? unique[0] : null;
    }
  } catch { result = null; }
  finally { clearTimeout(timer); }
  if (ytIdCache.size > 500) ytIdCache.delete(ytIdCache.keys().next().value);
  ytIdCache.set(cacheKey, result);
  return result;
}

async function findTrailer(result) {
  return findYouTubeId(((result.title || '') + ' ' + (result.creator || '') + ' official trailer').trim());
}

// Optional true audio-fingerprint provider (AUDD). Set AUDD_API_KEY to enable;
// instrumental/melody clips then match by fingerprint instead of by ear (AI).
async function auddIdentify(audioBase64, mimeType) {
  const token = process.env.AUDD_API_KEY || '';
  if (!token) return null;
  const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : mimeType.includes('wav') ? 'wav' : 'webm';
  const form = new FormData();
  form.append('api_token', token);
  form.append('file', new Blob([Buffer.from(audioBase64, 'base64')], { type: mimeType }), 'clip.' + ext);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const r = await fetch('https://api.audd.io/', { method: 'POST', body: form, signal: controller.signal });
    const d = await r.json().catch(() => null);
    if (!d || d.status !== 'success' || !d.result) return null;
    const hit = d.result;
    return sanitizeResult({
      found: true,
      type: 'song',
      title: hit.title,
      creator: hit.artist,
      year: hit.release_date ? String(hit.release_date).slice(0, 4) : '',
      confidence: 92,
      reason: 'Matched by audio fingerprint.',
      explanation: 'The clip\u2019s audio fingerprint matched "' + hit.title + '" by ' + hit.artist + ' in the recognition database.',
      evidence: ['Audio fingerprint match -> "' + hit.title + '" by ' + hit.artist],
      alternatives: [],
      searchTerm: ((hit.title || '') + ' ' + (hit.artist || '')).trim()
    }, 'song');
  } catch { return null; }
  finally { clearTimeout(timer); }
}

async function enrichMovie(result) {
  const title = (result.title || '').replace(/\s*\(?\d{4}\)?$/, '').trim();
  if (!title) return result;
  const query = title + (result.creator ? ' ' + result.creator : '') + ' film';
  const url = 'https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=' +
    encodeURIComponent(query) + '&gsrlimit=3&prop=pageimages|extracts&exintro=1&explaintext=1&exsentences=2&pithumbsize=600&format=json&origin=*';
  const data = await fetchJson(url);
  const pages = data && data.query && data.query.pages ? Object.values(data.query.pages) : [];
  if (!pages.length) return result;
  const best = pages
    .map(p => ({ p, score: similarity(title, p.title) }))
    .sort((a, b) => b.score - a.score)[0].p;
  result.artwork = best.thumbnail && best.thumbnail.source ? best.thumbnail.source : '';
  result.catalog = {
    name: best.title,
    extract: (best.extract || '').slice(0, 300),
    url: best.contenturls && best.contenturls.desktop ? best.contenturls.desktop
      : 'https://en.wikipedia.org/wiki/' + encodeURIComponent(best.title.replace(/ /g, '_'))
  };
  const [trailerId, fullMovieId] = await Promise.all([
    findTrailer(result),
    findYouTubeId(((result.title || '') + ' ' + (result.creator || '') + ' full movie').trim())
  ]);
  if (trailerId) {
    result.trailerId = trailerId;
    result.trailerUrl = 'https://www.youtube.com/watch?v=' + trailerId;
  }
  if (fullMovieId && fullMovieId !== trailerId) {
    result.fullMovieId = fullMovieId;
    result.fullMovieUrl = 'https://www.youtube.com/watch?v=' + fullMovieId;
  }
  return result;
}

async function enrich(result) {
  try {
    if (result.type === 'song') return await enrichSong(result);
    return await enrichMovie(result);
  } catch { return result; }
}

// Full playback is Unlimited-only: full song (YouTube) and full movie
// (YouTube) IDs are withheld from free responses, replaced by locked flags.
// Free movie users still get the trailer; free song users keep the 30s preview.
function gateMedia(result, unlimited) {
  const out = { ...result };
  const isUnlimited = unlimited !== undefined ? unlimited : Boolean(result.plan && result.plan.unlimited);
  if (!isUnlimited) {
    if (out.type === 'song') {
      out.fullLocked = Boolean(out.fullVideoId);
      delete out.fullVideoId;
      delete out.fullVideoUrl;
    }
    if (out.type === 'movie' || out.type === 'tv') {
      out.fullMovieLocked = Boolean(out.fullMovieId);
      delete out.fullMovieId;
      delete out.fullMovieUrl;
    }
  }
  return out;
}

function buildLinks(result) {
  const title = result.title || '';
  const creator = result.creator || '';
  const q = encodeURIComponent((title + ' ' + creator).trim() || result.searchTerm);
  return {
    youtube: 'https://www.youtube.com/results?search_query=' + q,
    youtubeMovies: 'https://www.youtube.com/results?search_query=' + encodeURIComponent((title + ' full movie').trim()),
    appleTv: 'https://tv.apple.com/search?term=' + encodeURIComponent(title),
    amazon: 'https://www.amazon.com/s?k=' + encodeURIComponent((title + ' movie').trim()),
    spotify: 'https://open.spotify.com/search/' + q,
    wikipedia: 'https://en.wikipedia.org/w/index.php?search=' + q,
    imdb: 'https://www.imdb.com/find/?q=' + encodeURIComponent(title),
    itunes: 'https://music.apple.com/us/search?term=' + q
  };
}

// -------------------- Catalog fallback / quick search --------------------
async function catalogSearch(query, kind) {
  const q = query.trim();
  if (!q) return { matches: [] };
  if (kind === 'movie' || kind === 'tv') {
    const url = 'https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=' +
      encodeURIComponent(q + ' film') + '&srlimit=5&format=json&origin=*';
    const data = await fetchJson(url);
    const hits = (data && data.query && data.query.search) || [];
    return {
      matches: hits.map(h => ({
        type: 'movie',
        title: h.title.replace(/ \(film\)$/i, ''),
        snippet: String(h.snippet || '').replace(/<[^>]+>/g, '').slice(0, 180),
        url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(h.title.replace(/ /g, '_'))
      }))
    };
  }
  const data = await fetchJson('https://itunes.apple.com/search?media=music&entity=song&limit=5&term=' + encodeURIComponent(q));
  const items = (data && data.results) || [];
  return {
    matches: items.map(item => ({
      type: 'song',
      title: item.trackName,
      creator: item.artistName,
      artwork: (item.artworkUrl100 || '').replace('100x100bb', '300x300bb'),
      year: item.releaseDate ? String(item.releaseDate).slice(0, 4) : '',
      url: item.trackViewUrl
    }))
  };
}

// -------------------- HTTP server --------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.resolve(PUBLIC_DIR, '.' + rel);
  if (!full.startsWith(PUBLIC_DIR + path.sep) && full !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.stat(full, (err, stat) => {
    if (err || !stat.isFile()) {
      // SPA fallback for installed PWA navigation
      const index = path.join(PUBLIC_DIR, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      return res.end(fs.readFileSync(index));
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*'
    });
    fs.createReadStream(full).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const pathname = url.pathname;
  if (req.method === 'OPTIONS') return sendJson(res, 204, {});

  try {
    if (pathname === '/api/health' && req.method === 'GET') {
      const ai = aiInfo();
      return sendJson(res, 200, {
        ok: true,
        engine: ai.engine,
        mode: ai.mode,
        cli: ai.mode === 'local' && ai.localCli,
        active: activeCount(),
        queued: queueLength(),
        feedbackStorage: feedback.storageMode,
        freeLimitPerDay: billing.FREE_LIMIT,
        billingConfigured: billing.stripeConfigured(),
        priceLabel: billing.PRICE_LABEL,
        uptime: Math.round(process.uptime())
      });
    }

    if (pathname === '/api/search' && req.method === 'POST') {
      const body = await readBody(req);
      const query = String(body.query || '').trim().slice(0, 300);
      const kind = ['song', 'movie', 'tv', 'auto'].includes(body.kind) ? body.kind : 'auto';
      return sendJson(res, 200, await catalogSearch(query, kind === 'auto' ? 'song' : kind));
    }

    if (pathname === '/api/identify' && req.method === 'POST') {
      const body = await readBody(req);
      const query = String(body.query || '').trim();
      const kind = ['song', 'movie', 'auto'].includes(body.kind) ? body.kind : 'auto';
      if (!query) return sendJson(res, 400, { error: 'Enter lyrics, a quote, or a description first.' });
      if (query.length > MAX_QUERY) return sendJson(res, 400, { error: 'Clue is too long (max ' + MAX_QUERY + ' characters).' });

      const userId = resolveUserId(req, body.userId);
      const fb = await feedback.contextFor(query, kind);
      const key = kind + ':' + normalizeQuery(query) + ':' + fbKey(fb);
      if (aiCache.has(key)) {
        const cached = aiCache.get(key);
        const currentPlan = billing.planStatus(userId);
        return sendJson(res, 200, gateMedia(
          { ...cached, fromCache: true, feedbackUsed: fb.used, plan: currentPlan },
          currentPlan.unlimited
        ));
      }
      // Free plan: 15 fresh AI searches/day. Unlimited plan: never limited.
      // Cached answers and saved user corrections cost no AI call, so they never consume the allowance.
      if (!fb.exactCorrection) {
        const planNow = billing.planStatus(userId);
        if (!planNow.unlimited && planNow.remainingToday <= 0) {
          return sendJson(res, 429, {
            error: 'You have used all ' + billing.FREE_LIMIT + ' free searches today. Upgrade to Unlimited for unlimited searches, or come back tomorrow.',
            code: 'LIMIT_REACHED',
            plan: planNow,
            plans: billing.plans()
          });
        }
      }

      let result;
      let mode = 'ai';
      try {
        if (fb.exactCorrection) {
          // A previous user explicitly corrected this exact clue — honor it directly.
          result = {
            found: true,
            type: kind === 'auto' ? 'song' : kind,
            title: fb.exactCorrection,
            creator: '',
            year: '',
            confidence: 95,
            reason: 'A previous user corrected this exact clue to "' + fb.exactCorrection + '".',
            explanation: 'You (or another user) previously told CUE that this exact clue was actually "' + fb.exactCorrection + '". CUE saved that correction to GitHub and now uses it directly instead of guessing again.',
            evidence: ['Exact clue match in saved GitHub feedback -> corrected answer "' + fb.exactCorrection + '"'],
            alternatives: [],
            searchTerm: fb.exactCorrection,
            source: 'feedback'
          };
          mode = 'feedback';
        } else {
          const raw = await askAI(buildPrompt(query, kind, fb.context));
          const parsed = extractJson(raw);
          if (!parsed) throw new Error('AI returned unparseable output');
          result = sanitizeResult(parsed, kind);
          if (fb.rejected && result.found && fb.rejected.has(result.title.toLowerCase())) {
            result.confidence = Math.min(result.confidence, 40);
            result.feedbackWarning = 'A previous user marked "' + result.title + '" as incorrect for a similar clue.';
          }
        }
      } catch (err) {
        // Graceful catalog fallback so the app still works without the local AI bridge
        const direct = await catalogSearch(query, kind === 'auto' ? 'song' : kind);
        if (direct.matches.length) {
          const m = direct.matches[0];
          result = {
            found: true,
            type: kind === 'movie' ? 'movie' : 'song',
            title: m.title,
            creator: m.creator || '',
            year: m.year || '',
            confidence: 55,
            reason: 'Direct catalog match (AI bridge unavailable: ' + String(err.message).slice(0, 300) + ').',
            explanation: 'The AI bridge was unavailable, so CUE fell back to a direct catalog search and picked the closest title match.',
            evidence: ['Catalog title match for "' + m.title + '"'],
            alternatives: direct.matches.slice(1, 3).map(x => x.title),
            searchTerm: m.title,
            artwork: m.artwork || '',
            catalog: m.url ? { url: m.url } : undefined,
            source: 'catalog'
          };
          mode = 'catalog';
        } else {
          return sendJson(res, 503, { error: 'AI bridge is unavailable right now. Please try again shortly.', detail: String(err && err.message || '').slice(0, 300) });
        }
      }

      if (result.found) result = await enrich(result);
      result.links = buildLinks(result);
      result.mode = mode;
      result.query = query;
      result.feedbackUsed = fb.used;
      // Charge the daily allowance only for fresh AI/catalog identifications.
      if (mode === 'ai' || mode === 'catalog') {
        billing.recordUsage(userId);
      }
      result.plan = billing.planStatus(userId);
      if ((mode === 'ai' || mode === 'feedback') && result.found) {
        aiCache.set(key, result);
        if (aiCache.size > 200) aiCache.delete(aiCache.keys().next().value);
      }
      return sendJson(res, 200, gateMedia(result, result.plan.unlimited));
    }

    // -------------------- Accounts (login / backup & restore) --------------------
    if (pathname === '/api/auth/register' && req.method === 'POST') {
      if (!auth.authRateOk(req)) return sendJson(res, 429, { error: 'Too many attempts — wait a minute and try again.' });
      const body = await readBody(req);
      const out = auth.registerUser(body.email, body.password, body.nick);
      if (out.error) return sendJson(res, out.status || 400, { error: out.error });
      const token = auth.createSession(out.user.id);
      setSessionCookie(req, res, token);
      return sendJson(res, 200, { ok: true, user: auth.publicUser(out.user), history: out.user.history || [] });
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      if (!auth.authRateOk(req)) return sendJson(res, 429, { error: 'Too many attempts — wait a minute and try again.' });
      const body = await readBody(req);
      const out = auth.loginUser(body.email, body.password);
      if (out.error) return sendJson(res, out.status || 401, { error: out.error });
      const token = auth.createSession(out.user.id);
      setSessionCookie(req, res, token);
      return sendJson(res, 200, { ok: true, user: auth.publicUser(out.user), history: out.user.history || [] });
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      auth.destroySession(auth.tokenFromRequest(req));
      clearSessionCookie(req, res);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/auth/me' && req.method === 'GET') {
      const u = auth.userFromRequest(req);
      if (!u) return sendJson(res, 401, { user: null });
      return sendJson(res, 200, { user: auth.publicUser(u), history: u.history || [] });
    }

    if (pathname === '/api/me/history' && req.method === 'POST') {
      const u = auth.userFromRequest(req);
      if (!u) return sendJson(res, 401, { error: 'Log in first.' });
      const body = await readBody(req);
      const history = auth.appendHistory(u.id, body.entry || body);
      if (!history) return sendJson(res, 400, { error: 'Missing history entry.' });
      return sendJson(res, 200, { ok: true, history });
    }

    // -------------------- Admin dashboard (admin accounts only) --------------------
    if (pathname === '/api/admin/overview' && req.method === 'GET') {
      const admin = requireAdmin(req, res);
      if (!admin) return;
      const users = auth.listUsers();
      let unlimitedCount = 0;
      const userList = users.map(u => {
        const st = billing.planStatus('acct:' + u.id);
        if (st.unlimited) unlimitedCount++;
        return { ...u, plan: st.plan, usedToday: st.unlimited ? 0 : st.usedToday };
      });
      let usageToday = 0;
      try {
        const rawUsage = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'usage.json'), 'utf8'));
        const t = new Date().toISOString().slice(0, 10);
        usageToday = Object.values(rawUsage).reduce((s, r) => s + (r && r.date === t ? r.count : 0), 0);
      } catch {}
      const fbStats = await feedback.stats();
      return sendJson(res, 200, {
        users: { total: users.length, unlimited: unlimitedCount, admins: users.filter(u => u.isAdmin).length },
        usageToday,
        feedback: { total: fbStats.total, correct: fbStats.correct, wrong: fbStats.wrong, accuracy: fbStats.accuracy },
        boards: game.boardSummary().slice(0, 8),
        userList
      });
    }

    if (pathname === '/api/admin/grant' && req.method === 'POST') {
      const admin = requireAdmin(req, res);
      if (!admin) return;
      const body = await readBody(req);
      const target = auth.findByEmail(body.email || '');
      if (!target) return sendJson(res, 404, { error: 'No user with that email.' });
      const acctId = 'acct:' + target.id;
      if (body.unlimited) billing.grantUnlimited(acctId, { status: 'active' });
      else billing.revokeUnlimited(acctId);
      return sendJson(res, 200, { ok: true, email: target.email, plan: billing.planStatus(acctId) });
    }

    if (pathname === '/api/admin/reset-usage' && req.method === 'POST') {
      const admin = requireAdmin(req, res);
      if (!admin) return;
      const body = await readBody(req);
      const target = auth.findByEmail(body.email || '');
      if (!target) return sendJson(res, 404, { error: 'No user with that email.' });
      const acctId = 'acct:' + target.id;
      billing.resetUsage(acctId);
      return sendJson(res, 200, { ok: true, email: target.email, plan: billing.planStatus(acctId) });
    }

    // -------------------- Plans & payments (Stripe / Lemon Squeezy) --------------------
    if (pathname === '/api/plan' && req.method === 'GET') {
      const userId = resolveUserId(req, url.searchParams.get('userId'));
      return sendJson(res, 200, { ...billing.planStatus(userId), plans: billing.plans() });
    }

    if (pathname === '/api/plans' && req.method === 'GET') {
      return sendJson(res, 200, billing.plans());
    }

    if (pathname === '/api/checkout' && req.method === 'POST') {
      const body = await readBody(req);
      const userId = resolveUserId(req, body.userId);
      const origin = String(body.origin || req.headers.origin || '').slice(0, 200);
      try {
        const checkout = await billing.createCheckoutSession({ userId, email: String(body.email || ''), origin });
        if (!checkout.configured) {
          return sendJson(res, 200, {
            configured: false,
            error: checkout.reason,
            setup: [
              'Create a Lemon Squeezy account at lemonsqueezy.com and add your bank or PayPal for payouts.',
              'Create product "CUE Unlimited" with a $10/month subscription variant and copy its checkout (buy) link.',
              'Set LEMONSQUEEZY_CHECKOUT_URL and LEMONSQUEEZY_WEBHOOK_SECRET on this server (Render: Environment variables).',
              'Add a webhook in Lemon Squeezy (Settings → Webhooks) pointing to https://www.cue.find.io/api/lemonsqueezy/webhook with events order_created, subscription_created, subscription_updated, subscription_cancelled.'
            ]
          });
        }
        return sendJson(res, 200, { configured: true, url: checkout.url, sessionId: checkout.sessionId });
      } catch (err) {
        return sendJson(res, 502, { error: err.message || 'Checkout failed' });
      }
    }

    if (pathname === '/api/stripe/webhook' && req.method === 'POST') {
      const raw = await readRawBody(req);
      const okSig = billing.verifyWebhookSignature(raw, req.headers['stripe-signature']);
      if (!okSig) return sendJson(res, 400, { error: 'Invalid webhook signature' });
      let event;
      try { event = JSON.parse(raw); } catch { return sendJson(res, 400, { error: 'Invalid JSON' }); }
      const outcome = await billing.handleWebhookEvent(event);
      return sendJson(res, 200, { received: true, ...outcome });
    }

    if (pathname === '/api/lemonsqueezy/webhook' && req.method === 'POST') {
      const raw = await readRawBody(req);
      if (!billing.verifyLsSignature(raw, req.headers['x-signature'])) {
        return sendJson(res, 400, { error: 'Invalid webhook signature' });
      }
      let event;
      try { event = JSON.parse(raw); } catch { return sendJson(res, 400, { error: 'Invalid JSON' }); }
      const outcome = await billing.handleLsWebhookEvent(event);
      return sendJson(res, 200, { received: true, ...outcome });
    }

    // -------------------- Listen: identify from a mic clip (Shazam-style) --------------------
    if (pathname === '/api/listen' && req.method === 'POST') {
      const body = await readBody(req, 6 * 1024 * 1024);
      const audioBase64 = String(body.audioBase64 || '');
      const mimeType = String(body.mimeType || 'audio/webm').split(';')[0].trim().slice(0, 60);
      if (!audioBase64 || audioBase64.length < 2000) {
        return sendJson(res, 400, { error: 'Record a clip first — hold Listen for the full 12 seconds near the music.' });
      }
      if (audioBase64.length > 5500000) {
        return sendJson(res, 413, { error: 'Clip is too long. Keep it under about 15 seconds.' });
      }
      if (!/^audio\//.test(mimeType)) {
        return sendJson(res, 400, { error: 'Only audio clips are supported.' });
      }

      const userId = resolveUserId(req, body.userId);
      const planNow = billing.planStatus(userId);
      if (!planNow.unlimited && planNow.remainingToday <= 0) {
        return sendJson(res, 429, {
          error: 'You have used all ' + billing.FREE_LIMIT + ' free searches today. Upgrade to Unlimited for unlimited searches, or come back tomorrow.',
          code: 'LIMIT_REACHED',
          plan: planNow,
          plans: billing.plans()
        });
      }

      let result = null;
      let transcript = '';
      let listenMode = 'ai-audio';
      try {
        result = await auddIdentify(audioBase64, mimeType);
        if (result) listenMode = 'fingerprint';
      } catch (err) {
        console.error('[listen] fingerprint provider failed:', err.message);
      }

      if (!result) {
        const prompt = [
          'You are CUE. Listen to this short audio clip: a song playing nearby, being sung, or being hummed.',
          'Identify the exact song. If lyrics are audible, transcribe the key lines you can make out.',
          'Respond with ONLY one valid JSON object, no markdown:',
          '{"found": true, "type": "song", "title": "Exact Title", "creator": "Artist name", "year": "Release year as string or null", "confidence": 85, "reason": "One short sentence on what in the audio matched.", "explanation": "2-3 sentences explaining how you recognized it from the audio (lyrics/melody/instrumentation) and why alternatives fit less well.", "evidence": ["What was heard -> why it points to this song"], "alternatives": ["Other plausible title"], "searchTerm": "Short title + artist for cover art lookup", "transcript": "Key lyrics you could make out, or empty string"}',
          'If you genuinely cannot identify a song from this clip, set "found": false, title to "Not identified", confidence 0, and still include your best-effort transcript.'
        ].join('\n');
        let raw;
        try {
          raw = await askAIAudio(audioBase64, mimeType, prompt);
        } catch (err) {
          return sendJson(res, 503, { error: 'Audio recognition is unavailable on this server right now.', detail: String(err && err.message || '').slice(0, 300) });
        }
        const parsed = extractJson(raw);
        if (!parsed) {
          return sendJson(res, 422, { error: 'Could not make sense of that clip. Try holding the phone closer to the music, louder, for the full 12 seconds.' });
        }
        transcript = String(parsed.transcript || '').slice(0, 600);
        result = sanitizeResult(parsed, 'song');
        if (result.found) result.type = 'song';
      }

      if (result.found) result = await enrich(result);
      result.links = buildLinks(result);
      result.mode = listenMode;
      result.source = listenMode;
      result.transcript = transcript;
      result.query = transcript ? 'Heard: "' + transcript.slice(0, 140) + '"' : 'Audio clip (Listen)';
      billing.recordUsage(userId);
      result.plan = billing.planStatus(userId);
      return sendJson(res, 200, gateMedia(result, result.plan.unlimited));
    }

    // -------------------- Feedback loop (GitHub-backed) --------------------
    if (pathname === '/api/feedback' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body.correct !== 'boolean') return sendJson(res, 400, { error: 'correct must be true or false.' });
      const saved = await feedback.record(body);
      feedbackVersion++;
      aiCache.clear();
      return sendJson(res, 200, {
        ok: true,
        storage: saved.storage,
        repo: feedback.storageMode === 'github' ? `${process.env.GITHUB_OWNER}/${process.env.GITHUB_REPO}` : null,
        entry: saved.entry,
        stats: await feedback.stats()
      });
    }

    if (pathname === '/api/feedback/stats' && req.method === 'GET') {
      return sendJson(res, 200, await feedback.stats());
    }

    // -------------------- Song recognition game (Meloclash-style CUE CLASH) --------------------
    if (pathname === '/api/game/artists' && req.method === 'GET') {
      return sendJson(res, 200, { artists: game.artists(), seconds: game.QUESTION_SECONDS });
    }

    if (pathname === '/api/game/round' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const round = await game.newRound({
          mode: ['clash', 'listen', 'clue'].includes(body.mode) ? body.mode : 'clash',
          difficulty: body.difficulty || 'medium',
          artist: String(body.artist || 'All').slice(0, 60),
          exclude: Array.isArray(body.exclude) ? body.exclude.map(x => String(x).slice(0, 120)).slice(0, 60) : []
        });
        return sendJson(res, 200, round);
      } catch (err) {
        return sendJson(res, 503, { error: err.message || 'Game catalog unavailable' });
      }
    }

    if (pathname === '/api/game/score' && req.method === 'POST') {
      const body = await readBody(req);
      const acctUser = auth.userFromRequest(req);
      const outcome = game.submitScore({
        nick: body.nick || (acctUser && acctUser.nick),
        artist: body.artist,
        score: body.score,
        correct: body.correct,
        userId: acctUser ? acctUser.id : null
      });
      return sendJson(res, 200, { ok: true, ...outcome });
    }

    if (pathname === '/api/game/leaderboard' && req.method === 'GET') {
      const artist = url.searchParams.get('artist');
      if (artist) return sendJson(res, 200, game.getBoard(artist, url.searchParams.get('limit')));
      return sendJson(res, 200, { boards: game.boardSummary() });
    }

    if (pathname === '/api/game/check' && req.method === 'POST') {
      const body = await readBody(req);
      const outcome = game.checkAnswer(
        String(body.id || ''),
        String(body.guess || ''),
        Number(body.elapsedMs) || 0,
        Number(body.streak) || 0
      );
      if (!outcome) return sendJson(res, 404, { error: 'Round expired. Start a new game.' });
      return sendJson(res, 200, outcome);
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, pathname);
    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    return sendJson(res, 500, { error: err.message || 'Internal error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log('CUE server running at http://localhost:' + PORT);
  console.log('AI bridge: ' + aiInfo().engine);
});
