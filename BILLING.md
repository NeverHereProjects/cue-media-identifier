# CUE billing — Free (15/day) + Unlimited, and how you get paid

## The plans

| Plan | Price | Limit | How it's enforced |
| --- | --- | --- | --- |
| **Free** | $0 | **15 AI searches per day** (per browser/device, resets midnight UTC) | Server counts fresh AI identifications in `data/usage.json`; the 16th returns `429 LIMIT_REACHED` and the app shows the upgrade dialog. Cached answers and saved user corrections cost no AI call, so they don't consume the allowance. The game never counts. |
| **Unlimited** | **$10/month** (configurable) | Unlimited searches | Server checks `data/entitlements.json`; set automatically by Stripe webhook after payment. |

Change the allowance with `FREE_DAILY_LIMIT` (default `15`) and the displayed price with `UNLIMITED_PRICE_LABEL`.

## How a payment flows

1. User clicks **Upgrade** → the app calls `POST /api/checkout` with its anonymous device ID (`X-CUE-USER`, stored in localStorage).
2. The server creates a **Stripe Checkout session** (`lib/billing.js`, zero-dependency REST call) for the recurring Unlimited price and returns the hosted checkout URL.
3. The user pays on **Stripe's page** — card, Apple Pay / Google Pay where available. **Your server never sees or stores card numbers.**
4. Stripe sends a signed webhook (`checkout.session.completed`) to `POST /api/stripe/webhook`. The server verifies the signature (HMAC, `STRIPE_WEBHOOK_SECRET`), grants Unlimited to that device ID, and the user is instantly unlimited.
5. Renewals, failed payments, cancellations come back as `customer.subscription.updated/deleted` webhooks, which update/revoke the entitlement automatically. Users manage/cancel via the Stripe customer portal link (enable it in Stripe Dashboard → Billing → Customer portal).

## How YOU receive the money

You receive payouts from **Stripe**, not directly from users' cards:

1. Create a free account at [dashboard.stripe.com](https://dashboard.stripe.com) and complete activation (identity + **bank account** — payouts go there).
2. Stripe collects each payment, deducts its fee (US cards: **2.9% + $0.30** per successful charge; e.g. on $10 you keep ≈ $9.41 (fee ≈ $0.59) before any other costs), and holds the balance in your Stripe account.
3. Stripe pays the balance out to your bank account on its payout schedule (typically **2–7 days** after the charge; new accounts start at 7 days, then shorten). You can also trigger manual payouts anytime in Dashboard → Payouts.
4. Dashboard → Payments / Payouts shows every payment, fee, and payout. Subscription renewals repeat monthly automatically.

> Taxes/VAT: with plain Stripe you are the merchant of record and responsible for sales tax/VAT where applicable. If you want Stripe-like simplicity with taxes handled for you, consider Lemon Squeezy or Paddle instead — the app flow is the same (checkout + webhook), only `lib/billing.js` changes.

## One-time setup (after you create your Stripe account)

1. **Create the product/price:** Dashboard → Product catalog → Add product “CUE Unlimited” → recurring **$10/month** → copy the `price_…` ID.
2. **API key:** Dashboard → Developers → API keys → copy a **secret key** (`sk_test_…` for testing, `sk_live_…` to go live).
3. **Webhook:** Dashboard → Developers → Webhooks → Add endpoint:
   - URL: `https://www.cue.find.io/api/stripe/webhook`
   - Events: `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`
   - Copy the signing secret (`whsec_…`).
4. **Set env vars on the host** (Render: Environment; locally: `.env`):
   ```
   STRIPE_SECRET_KEY=sk_live_...
   STRIPE_PRICE_ID=price_...
   STRIPE_WEBHOOK_SECRET=whsec_...
   FREE_DAILY_LIMIT=15
   ```
   (`render.yaml` already lists these as `sync: false` prompts.)
5. Test first with test keys + a test card (`4242 4242 4242 4242`, any future date/CVC) on a preview deploy, verify `/api/plan` flips to `unlimited`, then switch to live keys.

Until these are set, the app still works: Upgrade buttons show exactly these setup steps, and the free 15/day limit is enforced.

## Caveats

- Free allowance is per **device ID** (plus IP fallback). Clearing browser storage or switching browsers resets it — acceptable for a free tier; accounts are the fix if abuse appears.
- `data/usage.json` / `data/entitlements.json` on a host with an ephemeral filesystem (Render free) **reset on redeploy/restart**. Use a persistent disk or a small DB before charging real money.
- GitHub feedback storage works the same way: set `GITHUB_TOKEN`, `GITHUB_OWNER`, `GITHUB_REPO` and ratings append to `.cue/feedback.json` in your repo (see README).
