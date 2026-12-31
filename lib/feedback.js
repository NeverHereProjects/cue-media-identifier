/**
 * CUE feedback memory — GitHub-backed (with local fallback).
 *
 * When GITHUB_TOKEN + GITHUB_OWNER + GITHUB_REPO are set:
 *  - all ratings are appended to .cue/feedback.json in the repo (Contents API)
 *  - incorrect answers also open a GitHub Issue labeled "cue-feedback"
 *  - future AI prompts read that history to avoid rejected answers and prefer confirmed ones
 * Otherwise, data/feedback.json is used for local development.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'feedback.json');
const MAX_ENTRIES = 3000;
const STOP = new Set(['the','a','an','is','it','in','of','to','and','or','for','on','with','that','this','i','you','my','me','song','movie','film','about','from','at','by','was','are','be','do','did','have','has','what','who']);

const GH = {
  token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
  owner: process.env.GITHUB_OWNER || '',
  repo: process.env.GITHUB_REPO || '',
  branch: process.env.GITHUB_BRANCH || '',
  filePath: process.env.GITHUB_FEEDBACK_PATH || '.cue/feedback.json',
  issues: process.env.GITHUB_FEEDBACK_ISSUES !== 'false'
};
const useGitHub = () => Boolean(GH.token && GH.owner && GH.repo);
let cache = null;
let cacheAt = 0;
const CACHE_MS = 20000;

function tokens(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter(w => w.length > 2 && !STOP.has(w));
}
function norm(s) {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 400);
}
function overlap(a, b) {
  const A = new Set(tokens(a));
  const B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const t of A) if (B.has(t)) shared++;
  return shared / Math.min(A.size, B.size);
}

// -------------------- Local store --------------------
function loadLocal() {
  try {
    const arr = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function saveLocal(entries) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(entries.slice(-MAX_ENTRIES), null, 2));
    fs.renameSync(tmp, FILE);
  } catch (err) { console.error('[feedback] local save failed:', err.message); }
}

// -------------------- GitHub store --------------------
function ghHeaders(extra = {}) {
  return {
    'Authorization': 'Bearer ' + GH.token,
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'CUE-Media-Identifier/1.0',
    ...extra
  };
}
function ghContentsUrl() {
  return `https://api.github.com/repos/${encodeURIComponent(GH.owner)}/${encodeURIComponent(GH.repo)}/contents/${GH.filePath.split('/').map(encodeURIComponent).join('/')}`;
}
async function ghRead() {
  const url = ghContentsUrl() + (GH.branch ? '?ref=' + encodeURIComponent(GH.branch) : '');
  const r = await fetch(url, { headers: ghHeaders() });
  if (r.status === 404) return { entries: [], sha: null };
  if (!r.ok) throw new Error('GitHub read ' + r.status + ': ' + (await r.text()).slice(0, 160));
  const d = await r.json();
  let entries = [];
  try { entries = JSON.parse(Buffer.from(d.content || '', 'base64').toString('utf8')); } catch {}
  return { entries: Array.isArray(entries) ? entries : [], sha: d.sha };
}
async function ghWrite(entries, sha, message) {
  const body = {
    message,
    content: Buffer.from(JSON.stringify(entries.slice(-MAX_ENTRIES), null, 2)).toString('base64')
  };
  if (sha) body.sha = sha;
  if (GH.branch) body.branch = GH.branch;
  const r = await fetch(ghContentsUrl(), {
    method: 'PUT', headers: ghHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error('GitHub write ' + r.status + ': ' + (await r.text()).slice(0, 160));
  return r.json();
}
async function ghIssue(entry) {
  if (!GH.issues) return;
  const title = `[CUE feedback] "${entry.title || 'Unknown'}" was incorrect`;
  const body = [
    'Automated feedback from CUE users — this helps improve future identification.',
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Clue | ${entry.query.replace(/\|/g, '\\|').slice(0, 600)} |`,
    `| CUE answered | ${entry.title || '(none)'} ${entry.creator ? '— ' + entry.creator : ''} |`,
    `| Confidence | ${entry.confidence}% |`,
    `| Correct answer | ${entry.correction || '(not provided)'} |`,
    '',
    `Source kind: ${entry.kind} · ${new Date(entry.ts).toISOString()}`
  ].join('\n');
  const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(GH.owner)}/${encodeURIComponent(GH.repo)}/issues`, {
    method: 'POST',
    headers: ghHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ title, body, labels: ['cue-feedback'] })
  });
  if (!r.ok) console.error('[feedback] GitHub issue failed:', r.status);
}

// -------------------- Public API --------------------
async function load() {
  if (useGitHub()) {
    if (cache && Date.now() - cacheAt < CACHE_MS) return cache;
    try {
      const { entries } = await ghRead();
      cache = entries;
      cacheAt = Date.now();
      return entries;
    } catch (err) {
      console.error('[feedback] GitHub load failed, using local cache:', err.message);
      return cache || loadLocal();
    }
  }
  return loadLocal();
}

async function record(payload) {
  const entry = {
    ts: Date.now(),
    query: String(payload.query || '').slice(0, 1800),
    kind: String(payload.kind || 'auto').slice(0, 20),
    title: String(payload.title || '').slice(0, 180),
    creator: String(payload.creator || '').slice(0, 160),
    confidence: Number(payload.confidence) || 0,
    correct: payload.correct === true,
    correction: String(payload.correction || '').slice(0, 180),
    alternatives: Array.isArray(payload.alternatives) ? payload.alternatives.slice(0, 3) : []
  };
  if (!entry.query && !entry.title) throw new Error('Missing query or title');

  if (useGitHub()) {
    // Retry once for concurrent writes (409 sha conflict)
    for (let attempt = 0; attempt < 2; attempt++) {
      const { entries, sha } = await ghRead();
      entries.push(entry);
      try {
        cache = entries;
        cacheAt = Date.now();
        saveLocal(entries); // local mirror for fast prompt context
        await ghWrite(entries, sha, `CUE feedback: ${entry.correct ? 'confirmed' : 'correction'} "${entry.title || entry.query.slice(0, 40)}"`);
        if (!entry.correct) await ghIssue(entry);
        return { entry, storage: 'github' };
      } catch (err) {
        if (attempt === 1) throw err;
      }
    }
  }

  const entries = loadLocal();
  entries.push(entry);
  saveLocal(entries);
  if (!entry.correct) {
    // Queue issue for later if GitHub becomes configured
  }
  return { entry, storage: 'local' };
}

async function stats() {
  const entries = await load();
  const correct = entries.filter(e => e.correct).length;
  const wrong = entries.length - correct;
  return {
    storage: useGitHub() ? 'github' : 'local',
    repo: useGitHub() ? `${GH.owner}/${GH.repo}` : null,
    total: entries.length,
    correct,
    wrong,
    accuracy: entries.length ? Math.round((correct / entries.length) * 100) : null,
    corrections: entries.filter(e => !e.correct && e.correction).slice(-10).reverse().map(e => ({
      query: e.query.slice(0, 120),
      was: e.title,
      correctAnswer: e.correction
    }))
  };
}

async function contextFor(query, kind) {
  const entries = await load();
  const q = norm(query);
  const relevant = entries
    .filter(e => {
      if (!e.query) return false;
      const nq = norm(e.query);
      if (nq === q) return true;
      if (kind !== 'auto' && e.kind !== 'auto' && e.kind !== kind) return false;
      return overlap(q, nq) >= 0.5;
    })
    .slice(-8);

  if (!relevant.length) return { context: '', used: false, exactCorrection: null, rejected: new Set() };

  const lines = [];
  const rejected = new Set();
  let exactCorrection = null;
  for (const e of relevant) {
    if (e.correct && e.title) {
      lines.push(`- A similar clue was confirmed as "${e.title}"${e.creator ? ' (' + e.creator + ')' : ''}.`);
    } else if (!e.correct) {
      if (e.title) rejected.add(e.title.toLowerCase());
      if (e.correction) {
        lines.push(`- Do NOT answer "${e.title}" for this clue; the user corrected it to "${e.correction}".`);
        if (norm(e.query) === q) exactCorrection = e.correction;
      } else if (e.title) {
        lines.push(`- The user said "${e.title}" was INCORRECT for this clue. Avoid it and reconsider other matches.`);
      }
    }
  }
  return {
    context: 'USER FEEDBACK FROM PREVIOUS IDENTIFICATIONS (use this to improve accuracy):\n' + lines.join('\n'),
    used: true,
    exactCorrection,
    rejected
  };
}

module.exports = { record, stats, contextFor, load, overlap, norm, storageMode: useGitHub() ? 'github' : 'local' };
