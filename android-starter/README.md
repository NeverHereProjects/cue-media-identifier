# CUE on Android

CUE is an installable **PWA** (Progressive Web App), so you can use it as a full-screen Android app today without building an APK:

1. Open CUE in **Chrome on Android** — the cloud URL `https://cue-media-identifier.onrender.com` (or `https://www.cue.find.io` once the custom domain is live) works from anywhere, no PC needed.
2. Tap the **⋮ menu → Install app** (or "Add to Home screen").
3. Launch **CUE** from your app drawer — it runs full-screen with its own icon, offline app shell, and the same AI identification backend, including **Listen & identify** (mic) while the app is open.

**Background listening (Shazam-style):** browsers — including installed PWAs — cannot keep the microphone listening in the background; Android requires a native foreground-service plugin. That ships with the native APK build below (native plugin + `RECORD_AUDIO` foreground service). Until then, Listen works whenever the CUE app is in the foreground. On **desktop**, background listening already works: the Electron app's tray icon + `Ctrl+Alt+C` shortcut (see `desktop/main.js`).

## Native APK (standalone app)

`capacitor.config.json` already points at the cloud URL. To build a real installable APK:

1. Install **Android Studio** (free, includes the Android SDK + JDK) on a PC: https://developer.android.com/studio
2. In the project root install Capacitor and generate the Android project:
   ```powershell
   npm install @capacitor/core @capacitor/cli @capacitor/android
   npx cap add android
   npx cap sync
   ```
3. Build with the helper (needs Android Studio's SDK on PATH) or open `android/` in Android Studio → **Build → Build APK(s)**:
   ```powershell
   .\android\build-apk.ps1
   ```
   Output: `android\app\build\outputs\apk\debug\app-debug.apk` — sideload it on the phone.
4. For true Shazam-style background listening, add a small native Capacitor plugin: a foreground service with `RECORD_AUDIO` permission that records 12-second clips and POSTs them to `/api/listen`. The web/PWA layer (including the Listen UI) needs no changes — the plugin just feeds it audio while other apps are in front.

Note: AI identification runs on the cloud host (`server.js` + cloud AI key), so the app only needs internet access to the hosted URL — users' phones never run the AI locally.
