/**
 * CUE accounts — email/password login with server-side backup.
 *
 * Passwords are scrypt-hashed (node:crypto, no dependencies). Sessions are
 * random tokens stored hashed in data/sessions.json and sent as an HttpOnly
 * cookie (`cue_session`) or Bearer token for native clients.
 *
 * When a user is logged in, their identity becomes `acct:<userId>` everywhere
 * (billing allowance/plan, leaderboard entries, synced history), so logging
 * in on any device restores their Unlimited plan, free-usage counter, and
 * search history.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_HISTORY = 100;

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function saveJson(file, data) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  } catch (err) { console.error('[auth] save failed:', err.message); }
}
function loadUsers() {
  const d = loadJson(USERS_FILE, { users: [] });
  return Array.isArray(d.users) ? d.users : [];
}
function saveUsers(users) { saveJson(USERS_FILE, { users }); }
function loadSessions() { return loadJson(SESSIONS_FILE, {}); }
function saveSessions(s) { saveJson(SESSIONS_FILE, s); }

function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}
function verifyPassword(password, salt, expectedHash) {
  try {
    const actual = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(expectedHash, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase().slice(0, 120);
}
function sanitizeNick(nick) {
  const s = String(nick || '').replace(/[<>&"']/g, '').trim().slice(0, 24);
  return s || 'Player';
}
function adminEmails() {
  return String(process.env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}
function isAdminUser(u) {
  return Boolean(u && (u.isAdmin || adminEmails().includes(u.email)));
}
function publicUser(u) {
  if (!u) return null;
  return { id: u.id, email: u.email, nick: u.nick || 'Player', createdAt: u.createdAt, isAdmin: isAdminUser(u) };
}

// Simple per-IP throttle for auth endpoints (register/login).
const attempts = new Map();
function authRateOk(req) {
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    || (req.socket && req.socket.remoteAddress) || 'unknown';
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter(t => now - t < 60000);
  list.push(now);
  attempts.set(ip, list);
  return list.length <= 15;
}

function registerUser(emailRaw, password, nickRaw) {
  const email = normalizeEmail(emailRaw);
  if (!/^\S+@\S+\.\S+$/.test(email)) return { error: 'Enter a valid email address.', status: 400 };
  if (!password || String(password).length < 8) return { error: 'Password must be at least 8 characters.', status: 400 };
  const users = loadUsers();
  if (users.some(u => u.email === email)) return { error: 'An account with this email already exists. Log in instead.', status: 409 };
  const { salt, hash } = hashPassword(password);
  const user = {
    id: crypto.randomUUID(),
    email,
    nick: sanitizeNick(nickRaw) === 'Player' && email ? sanitizeNick(email.split('@')[0]) : sanitizeNick(nickRaw),
    passSalt: salt,
    passHash: hash,
    // First account (while no admin exists yet) is the app admin; ADMIN_EMAILS env can also grant it.
    isAdmin: !users.some(u => isAdminUser(u)) || adminEmails().includes(email),
    history: [],
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  users.push(user);
  saveUsers(users);
  return { user };
}

function loginUser(emailRaw, password) {
  const email = normalizeEmail(emailRaw);
  const users = loadUsers();
  const user = users.find(u => u.email === email) || null;
  // Verify against a dummy salt when the email is unknown (avoids timing leaks)
  const ok = user
    ? verifyPassword(password, user.passSalt, user.passHash)
    : (verifyPassword(password, '0'.repeat(32), '0'.repeat(128)), false);
  if (!user || !ok) return { error: 'Incorrect email or password.', status: 401 };
  // Honor ADMIN_EMAILS dynamically (e.g. env added after signup)
  if (!user.isAdmin && adminEmails().includes(email)) {
    const all = loadUsers();
    const rec = all.find(u => u.id === user.id);
    if (rec) { rec.isAdmin = true; saveUsers(all); user.isAdmin = true; }
  }
  return { user };
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const sessions = loadSessions();
  sessions[sha256(token)] = { userId, expiresAt: Date.now() + SESSION_MS };
  saveSessions(sessions);
  return token;
}
function destroySession(token) {
  if (!token) return;
  const sessions = loadSessions();
  delete sessions[sha256(token)];
  saveSessions(sessions);
}
function userFromToken(token) {
  if (!token) return null;
  const sessions = loadSessions();
  const rec = sessions[sha256(token)];
  if (!rec) return null;
  if (rec.expiresAt < Date.now()) {
    delete sessions[sha256(token)];
    saveSessions(sessions);
    return null;
  }
  return loadUsers().find(u => u.id === rec.userId) || null;
}

function tokenFromRequest(req) {
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) return authHeader.slice(7).trim();
  const cookie = String(req.headers.cookie || '');
  for (const part of cookie.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === 'cue_session') return decodeURIComponent(rest.join('='));
  }
  return '';
}
function userFromRequest(req) {
  return userFromToken(tokenFromRequest(req));
}

function sanitizeHistoryEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const title = String(entry.title || '').slice(0, 180).trim();
  if (!title) return null;
  return {
    title,
    creator: String(entry.creator || '').slice(0, 160),
    year: entry.year != null ? String(entry.year).slice(0, 20) : '',
    type: ['song', 'movie', 'tv'].includes(entry.type) ? entry.type : 'song',
    query: String(entry.query || '').slice(0, 600),
    ts: Number(entry.ts) || Date.now()
  };
}
function appendHistory(userId, entryRaw) {
  const entry = sanitizeHistoryEntry(entryRaw);
  if (!entry) return null;
  const users = loadUsers();
  const user = users.find(u => u.id === userId);
  if (!user) return null;
  const list = Array.isArray(user.history) ? user.history : [];
  const filtered = list.filter(h => h.title !== entry.title);
  filtered.unshift(entry);
  user.history = filtered.slice(0, MAX_HISTORY);
  user.updatedAt = Date.now();
  saveUsers(users);
  return user.history;
}

function findByEmail(emailRaw) {
  const email = normalizeEmail(emailRaw);
  return loadUsers().find(u => u.email === email) || null;
}
function listUsers() {
  return loadUsers().map(u => ({ ...publicUser(u), historyCount: Array.isArray(u.history) ? u.history.length : 0 }));
}

module.exports = {
  registerUser,
  loginUser,
  createSession,
  destroySession,
  userFromToken,
  userFromRequest,
  tokenFromRequest,
  publicUser,
  isAdminUser,
  findByEmail,
  listUsers,
  appendHistory,
  authRateOk,
  SESSION_MS
};
