/**
 * CUE billing — free daily allowance + Unlimited plan via Stripe Checkout.
 *
 * Identity: the web app sends an `X-CUE-USER` header (a random ID kept in
 * localStorage). Without it, the account key falls back to the client IP.
 *
 * Money flow (no card data ever touches this server):
 *   Click Upgrade -> POST /api/checkout -> Stripe-hosted Checkout page
 *   -> user pays by card -> Stripe sends a signed webhook to
 *      POST /api/stripe/webhook -> entitlement stored -> user is Unlimited
 *   -> Stripe pays the site owner out to their bank account (minus fees).
 *
 * Required env (see BILLING.md):
 *   STRIPE_SECRET_KEY   sk_test_... / sk_live_...
 *   STRIPE_PRICE_ID     price_...  (recurring $10/mo "CUE Unlimited" price)
 *   STRIPE_WEBHOOK_SECRET  whsec_... (from the webhook endpoint in Stripe)
 * Optional:
 *   FREE_DAILY_LIMIT    default 15
 *   UNLIMITED_PRICE_LABEL  default "$10/month"
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const USAGE_FILE = path.join(DATA_DIR, 'usage.json');
const ENT_FILE = path.join(DATA_DIR, 'entitlements.json');

const FREE_LIMIT = Math.max(0, parseInt(process.env.FREE_DAILY_LIMIT || '15', 10) || 15);
const PRICE_LABEL = process.env.UNLIMITED_PRICE_LABEL || '$10/month';
const SECRET = process.env.STRIPE_SECRET_KEY || '';
const PRICE_ID = process.env.STRIPE_PRICE_ID || '';
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || '';
// Lemon Squeezy (used when Stripe is unavailable in the owner's country)
const LS_CHECKOUT_URL = process.env.LEMONSQUEEZY_CHECKOUT_URL || '';
const LS_WEBHOOK_SECRET = process.env.LEMONSQUEEZY_WEBHOOK_SECRET || '';

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function saveJson(file, data) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  } catch (err) { console.error('[billing] save failed:', err.message); }
}

function today() { return new Date().toISOString().slice(0, 10); }
function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || (req.socket && req.socket.remoteAddress) || 'unknown';
}
function sanitizeUserId(s) {
  const v = String(s || '').trim();
  return /^[A-Za-z0-9:_-]{8,80}$/.test(v) ? v : '';
}
function userIdFor(req, bodyUser) {
  const fromHeader = sanitizeUserId(req.headers['x-cue-user']);
  if (fromHeader) return fromHeader;
  const fromBody = sanitizeUserId(bodyUser);
  if (fromBody) return fromBody;
  return 'ip:' + clientIp(req);
}

// -------------------- Usage (free allowance) --------------------
function loadUsage() { return loadJson(USAGE_FILE, {}); }
function usageFor(userId) {
  const all = loadUsage();
  const rec = all[userId];
  const used = rec && rec.date === today() ? rec.count : 0;
  return { userId, date: today(), used, limit: FREE_LIMIT, remaining: Math.max(0, FREE_LIMIT - used) };
}
function recordUsage(userId) {
  const all = loadUsage();
  all[userId] = { date: today(), count: usageFor(userId).used + 1 };
  saveJson(USAGE_FILE, all);
  return usageFor(userId);
}

// -------------------- Entitlements (Unlimited) --------------------
function loadEntitlements() { return loadJson(ENT_FILE, {}); }
function saveEntitlements(map) { saveJson(ENT_FILE, map); }

function isUnlimitedRecord(rec) {
  if (!rec || rec.plan !== 'unlimited') return false;
  if (rec.status && !['active', 'trialing'].includes(rec.status)) return false;
  if (rec.currentPeriodEnd && rec.currentPeriodEnd < Date.now() / 1000) return false;
  return true;
}
function entitlementFor(userId) {
  const rec = loadEntitlements()[userId];
  return {
    userId,
    plan: isUnlimitedRecord(rec) ? 'unlimited' : 'free',
    status: rec ? (rec.status || 'free') : 'free',
    currentPeriodEnd: rec && rec.currentPeriodEnd ? new Date(rec.currentPeriodEnd * 1000).toISOString() : null,
    customerId: rec && rec.customerId ? rec.customerId : null
  };
}
function grantUnlimited(userId, fields = {}) {
  const all = loadEntitlements();
  all[userId] = {
    ...(all[userId] || {}),
    plan: 'unlimited',
    status: fields.status || 'active',
    customerId: fields.customerId || (all[userId] && all[userId].customerId) || null,
    subscriptionId: fields.subscriptionId || (all[userId] && all[userId].subscriptionId) || null,
    currentPeriodEnd: fields.currentPeriodEnd || (all[userId] && all[userId].currentPeriodEnd) || null,
    updatedAt: Date.now()
  };
  saveEntitlements(all);
  return entitlementFor(userId);
}
function revokeUnlimited(userId) {
  const all = loadEntitlements();
  if (all[userId]) {
    all[userId] = { ...all[userId], plan: 'free', status: 'canceled', updatedAt: Date.now() };
    saveEntitlements(all);
  }
  return entitlementFor(userId);
}
function findUserBySubscription(subId) {
  if (!subId) return null;
  const all = loadEntitlements();
  for (const [uid, rec] of Object.entries(all)) {
    if (rec.subscriptionId === subId || rec.customerId === subId) return uid;
  }
  return null;
}
function findUserByCustomer(customerId) {
  if (!customerId) return null;
  const all = loadEntitlements();
  for (const [uid, rec] of Object.entries(all)) {
    if (rec.customerId === customerId) return uid;
  }
  return null;
}

function resetUsage(userId) {
  const all = loadUsage();
  if (all[userId]) {
    all[userId] = { date: today(), count: 0 };
    saveJson(USAGE_FILE, all);
  }
  return usageFor(userId);
}

function planStatus(userId) {
  const ent = entitlementFor(userId);
  const usage = usageFor(userId);
  const unlimited = ent.plan === 'unlimited';
  return {
    userId,
    plan: ent.plan,
    unlimited,
    freeLimitPerDay: FREE_LIMIT,
    usedToday: unlimited ? 0 : usage.used,
    remainingToday: unlimited ? null : usage.remaining,
    resetAt: today() + 'T24:00:00Z',
    priceLabel: PRICE_LABEL,
    billingConfigured: Boolean((SECRET && PRICE_ID) || LS_CHECKOUT_URL),
    currentPeriodEnd: ent.currentPeriodEnd,
    status: ent.status
  };
}

// -------------------- Stripe Checkout (zero-dependency, REST + form body) --------------------
function stripeConfigured() { return Boolean(SECRET && PRICE_ID); }
function lsConfigured() { return Boolean(LS_CHECKOUT_URL); }

async function stripePost(pathname, params) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') body.set(k, String(v));
  }
  const r = await fetch('https://api.stripe.com/v1' + pathname, {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + SECRET,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: body.toString()
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Stripe ' + r.status + ': ' + (data.error && data.error.message ? data.error.message : 'request failed'));
  return data;
}

async function stripeGet(pathname) {
  const r = await fetch('https://api.stripe.com/v1' + pathname, {
    headers: { 'Authorization': 'Bearer ' + SECRET }
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Stripe ' + r.status + ': ' + (data.error && data.error.message ? data.error.message : 'request failed'));
  return data;
}

async function createCheckoutSession({ userId, email, origin }) {
  // Lemon Squeezy takes priority when configured (hosted checkout link +
  // custom data so the webhook can map the purchase back to this user).
  if (LS_CHECKOUT_URL) {
    const sep = LS_CHECKOUT_URL.includes('?') ? '&' : '?';
    let url = LS_CHECKOUT_URL + sep + 'checkout[custom][user_id]=' + encodeURIComponent(userId);
    if (email && /^\S+@\S+\.\S+$/.test(email)) url += '&checkout[email]=' + encodeURIComponent(email);
    return { configured: true, url, provider: 'lemonsqueezy' };
  }
  if (!SECRET) {
    return { configured: false, reason: 'STRIPE_SECRET_KEY is not set on the server.' };
  }
  if (!PRICE_ID) {
    return { configured: false, reason: 'STRIPE_PRICE_ID is not set on the server.' };
  }
  const base = (origin && origin !== 'null' ? origin : 'https://www.cue.find.io').replace(/\/$/, '');
  const params = {
    'mode': 'subscription',
    'success_url': base + '/?upgraded=1',
    'cancel_url': base + '/?upgrade=cancelled',
    'client_reference_id': userId,
    'line_items[0][price]': PRICE_ID,
    'line_items[0][quantity]': '1',
    'metadata[userId]': userId,
    'metadata[product]': 'cue-unlimited',
    'subscription_data[metadata][userId]': userId,
    'allow_promotion_codes': 'true'
  };
  if (email && /^\S+@\S+\.\S+$/.test(email)) params['customer_email'] = email;
  const session = await stripePost('/checkout/sessions', params);
  return { configured: true, url: session.url, sessionId: session.id };
}

// -------------------- Webhook --------------------
function verifyWebhookSignature(rawBody, signatureHeader) {
  if (!WEBHOOK_SECRET) return true; // dev mode: no secret configured
  if (!signatureHeader) return false;
  const parts = Object.fromEntries(String(signatureHeader).split(',').map(p => {
    const i = p.indexOf('=');
    return [p.slice(0, i), p.slice(i + 1)];
  }));
  const t = parts['t'];
  const v1 = parts['v1'];
  if (!t || !v1) return false;
  const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${rawBody}`).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
  } catch { return false; }
}

async function handleWebhookEvent(event) {
  const type = event && event.type;
  const obj = event && event.data && event.data.object ? event.data.object : {};
  if (type === 'checkout.session.completed') {
    const userId = obj.client_reference_id || (obj.metadata && obj.metadata.userId);
    if (!userId) return { handled: false, reason: 'no userId on session' };
    let periodEnd = null;
    let status = 'active';
    const subId = typeof obj.subscription === 'string' ? obj.subscription : (obj.subscription && obj.subscription.id);
    if (subId && SECRET) {
      try {
        const sub = await stripeGet('/subscriptions/' + encodeURIComponent(subId));
        periodEnd = sub.current_period_end || null;
        status = sub.status || 'active';
      } catch (err) { console.error('[billing] subscription fetch failed:', err.message); }
    }
    grantUnlimited(userId, {
      customerId: typeof obj.customer === 'string' ? obj.customer : (obj.customer && obj.customer.id),
      subscriptionId: subId || null,
      currentPeriodEnd: periodEnd,
      status
    });
    return { handled: true, action: 'granted', userId };
  }
  if (type === 'customer.subscription.updated' || type === 'customer.subscription.deleted') {
    const userId =
      (obj.metadata && obj.metadata.userId) ||
      findUserBySubscription(obj.id) ||
      findUserByCustomer(obj.customer);
    if (!userId) return { handled: false, reason: 'unknown subscription' };
    if (type === 'customer.subscription.deleted' || ['canceled', 'unpaid', 'incomplete_expired'].includes(obj.status)) {
      revokeUnlimited(userId);
      return { handled: true, action: 'revoked', userId };
    }
    grantUnlimited(userId, {
      customerId: obj.customer || null,
      subscriptionId: obj.id || null,
      currentPeriodEnd: obj.current_period_end || null,
      status: obj.status || 'active'
    });
    return { handled: true, action: 'updated', userId };
  }
  return { handled: false, reason: 'ignored event ' + type };
}

// -------------------- Lemon Squeezy webhook --------------------
function verifyLsSignature(rawBody, signatureHeader) {
  if (!LS_WEBHOOK_SECRET) return true; // dev mode: no secret configured
  if (!signatureHeader) return false;
  const expected = crypto.createHmac('sha256', LS_WEBHOOK_SECRET).update(rawBody).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signatureHeader)));
  } catch { return false; }
}

async function handleLsWebhookEvent(event) {
  const meta = (event && event.meta) || {};
  const type = meta.event_name || '';
  const userId = meta.custom_data && meta.custom_data.user_id ? String(meta.custom_data.user_id) : null;
  const data = (event && event.data) || {};
  const attrs = data.attributes || {};
  const subId = data.id != null ? String(data.id) : null;
  const customerId = attrs.customer_id != null && attrs.customer_id !== '' ? String(attrs.customer_id) : null;

  if (['order_created', 'subscription_created', 'subscription_resumed'].includes(type) && userId) {
    grantUnlimited(userId, { status: 'active', subscriptionId: subId, customerId });
    return { handled: true, action: 'granted', userId };
  }
  if (type === 'subscription_updated' && userId) {
    if (attrs.status === 'active' || attrs.status === 'trialing') {
      grantUnlimited(userId, { status: attrs.status, subscriptionId: subId, customerId });
      return { handled: true, action: 'updated', userId };
    }
    if (['cancelled', 'expired', 'paused'].includes(attrs.status)) {
      revokeUnlimited(userId);
      return { handled: true, action: 'revoked', userId };
    }
  }
  if (['subscription_cancelled', 'subscription_expired', 'subscription_paused'].includes(type)) {
    const uid = userId || findUserBySubscription(subId);
    if (uid) {
      revokeUnlimited(uid);
      return { handled: true, action: 'revoked', userId: uid };
    }
  }
  return { handled: false, reason: 'ignored event ' + type };
}

function plans() {
  return {
    free: { id: 'free', name: 'Free', priceLabel: '$0', limitPerDay: FREE_LIMIT, description: `${FREE_LIMIT} AI searches per day` },
    unlimited: { id: 'unlimited', name: 'Unlimited', priceLabel: PRICE_LABEL, limitPerDay: null, description: 'Unlimited AI searches, cancel anytime', configured: stripeConfigured() || lsConfigured() }
  };
}

module.exports = {
  FREE_LIMIT,
  PRICE_LABEL,
  userIdFor,
  usageFor,
  recordUsage,
  resetUsage,
  entitlementFor,
  planStatus,
  grantUnlimited,
  revokeUnlimited,
  plans,
  stripeConfigured,
  lsConfigured,
  createCheckoutSession,
  verifyWebhookSignature,
  handleWebhookEvent,
  verifyLsSignature,
  handleLsWebhookEvent,
  webhookSecretConfigured: () => Boolean(WEBHOOK_SECRET)
};
