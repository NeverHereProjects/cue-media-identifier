# CUE billing — Free (15/day) + Unlimited ($10/month), and how you get paid

## The plans

| Plan | Price | Limit | How it's enforced |
| --- | --- | --- | --- |
| **Free** | $0 | **15 AI searches per day** (per account if logged in, otherwise per device; resets midnight UTC) | Server counts fresh AI identifications/Listens in `data/usage.json`; the 16th returns `429 LIMIT_REACHED` and the app shows the upgrade dialog. Cached answers, saved corrections, and the game don't consume the allowance. |
| **Unlimited** | **$10/month** | Unlimited searches + full-song/full-movie playback | Server checks `data/entitlements.json`; set automatically by the payment webhook after checkout. Logged-in users keep their plan on every device. |

Change the allowance with `FREE_DAILY_LIMIT` (default `15`) and the displayed price with `UNLIMITED_PRICE_LABEL` (default `$10/month`).

## Payments: Lemon Squeezy (primary)

Stripe standard accounts aren't available in every country, so CUE uses **Lemon Squeezy** when configured — it sells worldwide, handles global tax/VAT as merchant of record, and pays out to your bank or PayPal. (Stripe Checkout code is still in `lib/billing.js` and takes effect if `STRIPE_SECRET_KEY` + `STRIPE_PRICE_ID` are set instead.)

### Flow

1. User clicks **Upgrade** → `POST /api/checkout` → server returns the Lemon Squeezy hosted checkout URL with `checkout[custom][user_id]` set to their account/device ID.
2. User pays on Lemon Squeezy's page (card, PayPal, Apple Pay/Google Pay where available). **Your server never sees card numbers.**
3. Lemon Squeezy sends a signed webhook (`order_created` / `subscription_created`) to `POST /api/lemonsqueezy/webhook`. The server verifies the HMAC signature, grants Unlimited, and the user is instantly unlimited on every device where they're logged in.
4. Renewals/cancellations arrive as `subscription_updated` / `subscription_cancelled` / `subscription_expired` and update or revoke access automatically.

### One-time setup

1. Create an account at [lemonsqueezy.com](https://www.lemonsqueezy.com) and add your **bank account or PayPal** for payouts (Settings → Payouts).
2. **Products → New product:** `CUE Unlimited`, add a **subscription variant at $10/month**, save, and copy its **checkout (buy) link** (`https://buy.lemonsqueezy.com/checkout/buy/…`).
3. **Settings → Webhooks → Create webhook:**
   - URL: `https://cue-media-identifier.onrender.com/api/lemonsqueezy/webhook` (change to `https://www.cue.find.io/api/lemonsqueezy/webhook` once the custom domain is live)
   - Events: `order_created`, `subscription_created`, `subscription_updated`, `subscription_cancelled`, `subscription_expired`, `subscription_resumed`
   - Copy the **signing secret**.
4. In **Render → cue-media-identifier → Environment**, add:
   ```
   LEMONSQUEEZY_CHECKOUT_URL=https://buy.lemonsqueezy.com/checkout/buy/…
   LEMONSQUEEZY_WEBHOOK_SECRET=…
   ```
   Save (auto-redeploys). `/api/health` will then show `billingConfigured: true`.
5. **Test:** turn on Lemon Squeezy test mode, buy with test card `4242 4242 4242 4242` (confirm the plan pill flips to UNLIMITED and the webhook shows 200 in Settings → Webhooks → deliveries), then go live with a real purchase + refund.

### How YOU receive the money

Lemon Squeezy collects each $10 payment, deducts its fee (**5% + $0.50 ≈ $1.00**, so you keep ≈ **$9.00**), and pays the balance to your bank/PayPal on its payout schedule (see Payouts settings; every transaction is visible in the dashboard). Renewals repeat monthly; cancellations revoke access automatically. Taxes/VAT on sales are handled by Lemon Squeezy as merchant of record.

## Accounts, backup, and data caveats

- **Login** (email + password, scrypt-hashed) ties the plan, usage counter, search history, and leaderboard identity to the account automatically.
- `data/usage.json`, `data/entitlements.json`, `data/users.json`, `data/leaderboard.json` live on the server's filesystem. On Render's **free tier that filesystem resets on redeploy/restart** — use a persistent disk (or external DB) before relying on saved accounts/plans for paying users.
- Free allowance identity when logged out is per device ID (localStorage), then IP fallback.
