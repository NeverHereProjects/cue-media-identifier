# CUE — AI Song & Movie Identifier

**"Name that song. Name that scene."**

Give CUE a lyric, a movie quote, a plot, a melody description, or a half-remembered clue. AI reasons out the exact title, artist or director, year, **explains why it chose that answer** (with evidence bullet points), and lists alternative guesses — then enriches the answer with cover art / Wikipedia info and links to listen or watch.

Every answer asks **“Was this the right answer?”** — Yes/No + an optional correction. Feedback is stored in **GitHub** (`.cue/feedback.json` + a `cue-feedback` issue, when `GITHUB_TOKEN/OWNER/REPO` are set; local file otherwise) and is fed back into future AI prompts, so CUE learns from mistakes.

**CUE CLASH** is a Meloclash-style music blind test: nickname → pick an artist → 10-second audio previews (real iTunes previews), 10s timer, speed + streak scoring, 10 questions/game, local leaderboard. A text-clue quiz mode is included too.

**Plans:** Free = 15 AI searches/day. **Unlimited = $10/month** via Stripe Checkout — see `BILLING.md` for how payments and payouts to your bank account work.

**Intended production URL:** **https://www.cue.find.io** (cloud-hosted, PC-independent — see `CLOUD-DEPLOY.md`).

## Files

| Path | Purpose |
| --- | --- |
| `server.js` | Zero-dependency Node server: static PWA, `/api/identify`, `/api/search`, `/api/feedback`, `/api/game/*`, `/api/plan`, `/api/checkout`, `/api/stripe/webhook`, `/api/health` |
| `lib/ai.js` | AI provider abstraction: cloud API (`AI_API_KEY`; Anthropic/OpenAI/Google/OpenRouter) or local OpenCode CLI |
| `lib/feedback.js` | GitHub-backed feedback memory (Contents API + Issues), with local fallback; builds prompt context |
| `lib/game.js` | CUE CLASH rounds: Meloclash-style audio blind test (iTunes previews) + clue quiz, speed/streak scoring |
| `lib/billing.js` | Free daily allowance (default 15) + Stripe Checkout/webhook entitlements, zero-dependency |
| `BILLING.md` | How Free/Unlimited, Stripe payments, and bank payouts work |
| `public/` | Website + installable PWA (HTML, CSS, JS, manifest, service worker, icons) |
| `desktop/main.js` | Electron desktop app (prefers cloud URL, falls back to local server) |
| `desktop/Start-Desktop-App.bat` | Instant desktop app window via Chrome/Edge `--app` mode (no Electron needed) |
| `desktop/create-shortcut.ps1` | Creates a `CUE.lnk` desktop shortcut |
| `android/` | Android PWA instructions + Capacitor config & APK build helper |
| `render.yaml`, `Dockerfile` | Cloud deployment configs |

## Current URLs (until cloud deploy is completed)

- Temporary public preview (requires this PC): **https://strong-islands-dig-kwsw.loca.lt** — on the localtunnel warning page enter `154.163.187.43` and Continue.
- Same-Wi-Fi (best for Android, no warning page): **http://10.44.194.8:8790**
- Local: **http://localhost:8790**

## Run

**Website / server:**
```powershell
cd "C:\Users\PC\Documents\Default Project\name-that"
node server.js
```
Open `http://localhost:8790`.

**Desktop app (Electron):**
```powershell
npm run desktop
```
Or zero-install: double-click `desktop\Start-Desktop-App.bat`, then optionally run `desktop\create-shortcut.ps1` for a Desktop icon.

**Android app:**
Open the hosted URL in Chrome on Android → **⋮ → Install app**. See `android/README.md` for optional native APK build.

## How the AI bridge works

`lib/ai.js` picks a provider:
- **Cloud mode (PC not needed):** if `AI_API_KEY` is set, calls Anthropic / OpenAI / Google / OpenRouter (`AI_PROVIDER`, `AI_MODEL`), asks for strict JSON, parses it, and enriches via iTunes Search API (songs) or Wikipedia API (movies).
- **Local mode (PC needed):** if no API key, spawns the local `opencode-cli.exe run "<prompt>"` with `stdio: ['ignore','pipe','pipe']` (me, big-pickle).
- **Catalog fallback:** if AI is unavailable, direct iTunes / Wikipedia search still returns candidates.

## Capabilities & limits

- Identifies **songs, movies, and TV series** from text clues: lyrics, quotes, plots, characters, artist/director hints, melody descriptions, filenames.
- **Listen & identify** (Shazam-style): hold your phone/PC mic near a song for 12s — the clip is identified by audio fingerprint (AudD, if `AUDD_API_KEY` is set) or by cloud-AI audio understanding (Google/OpenAI), then shown in the normal result card with play/download. Counts toward the daily allowance like a text search.
- **Desktop background mode:** a floating bubble (always-on-top circle, bottom-right) plus system tray — tap the bubble or press `Ctrl+Alt+C` anywhere (even over TikTok in another window) to listen in the background; the bubble shows the title + matched lyric and a notification fires.
- **Android background mode (native APK):** Quick Settings tile “CUE Listen” → floating bubble over any app → title + lyric in the bubble. Ready-to-build Kotlin in `android/native/` (see `android/native/README-NATIVE.md`); needs a one-time Android Studio build.
- Every result includes a **“Why this match?”** explanation + evidence, and a **Was this right?** feedback prompt whose corrections (saved to GitHub) improve later answers.
- **Plans:** Free allows 15 fresh AI searches/day (game + cached/corrected answers are free); Unlimited ($10/month, Stripe) removes the cap. See `BILLING.md`.
- **Listen mode** records only while you hold the button (12s, visible indicator, cancel anytime). Identification is by audio fingerprint (AudD, optional) or AI audio understanding — best results with clear audio and audible lyrics/melody; pure-instrumental or very noisy clips may not resolve.
- The temporary tunnel URL depends on this PC; **https://www.cue.find.io** will not, once deployed to a cloud host with an AI API key and DNS configured. See `CLOUD-DEPLOY.md`.
