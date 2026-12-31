# Deploying CUE to the cloud (no PC required)

Target URL: **https://www.cue.find.io**

## What's needed (one-time)
1. **Cloud host** — Render (easiest, `render.yaml` included), Fly.io, Railway, or any Node/container host.
2. **AI API key** — set `AI_API_KEY` on the host (Anthropic / OpenAI / Google / OpenRouter).
   - Without a key, CUE falls back to iTunes + Wikipedia catalog search (works, but no AI reasoning).
   - The local `opencode-cli.exe` bridge is **not used** in cloud mode, so your PC can be off.
3. **DNS access for `find.io`** — add a `CNAME` record for `www` pointing at the host's provided domain (or `A` record if using an IP). SSL is issued automatically by the host.

## Option A — Render (recommended)
1. Push this folder to a GitHub repo (or use Render Blueprint from a repo containing `render.yaml`).
2. In Render: **New → Blueprint** → select the repo → set `AI_API_KEY` (and optionally `AI_PROVIDER` / `AI_MODEL`).
3. Once live at `https://cue-media-identifier.onrender.com`, go to **Settings → Custom Domains → Add Custom Domain** → `www.cue.find.io`.
4. At your DNS provider for `find.io`, add:
   - Type `CNAME`, Name `www`, Value `<your-service>.onrender.com`
5. Render issues the TLS certificate; verify `https://www.cue.find.io/api/health`.

## Option B — Docker on any VPS / Fly.io / Railway
```powershell
docker build -t cue .
docker run -d -p 10000:10000 -e AI_API_KEY="..." -e AI_PROVIDER=anthropic cue
```
Point `www.cue.find.io` (CNAME or A) at the container host and terminate TLS with Caddy/Nginx or the platform's built-in TLS.

## AI provider settings
| `AI_PROVIDER` | `AI_MODEL` example | Key source |
| --- | --- | --- |
| `anthropic` (default) | `claude-sonnet-4-5` | console.anthropic.com |
| `openai` | `gpt-4o-mini` | platform.openai.com |
| `google` | `gemini-2.5-flash` | aistudio.google.com |
| `openrouter` | `anthropic/claude-sonnet-4.5` | openrouter.ai |

`/api/health` reports the active engine (`mode: "cloud"` vs `"local"`).

## Desktop & Android after cloud deploy
- Desktop Electron app and `Start-Desktop-App.bat` automatically prefer `https://www.cue.find.io`; they fall back to a local server only if the cloud site is unreachable.
- Android PWA: open `https://www.cue.find.io` → Chrome ⋮ → **Install app**. Capacitor config already points at `https://www.cue.find.io`.
