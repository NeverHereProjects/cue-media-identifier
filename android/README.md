# CUE on Android

CUE is an installable **PWA** (Progressive Web App), so you can use it as a full-screen Android app today without building an APK:

1. Open CUE in **Chrome on Android** — either the public URL `https://chatty-hornets-taste-7yxz.loca.lt` (enter `154.163.187.43` on the localtunnel warning page once) or, on the same Wi-Fi, `http://192.168.250.8:8790` (no warning page).
2. Tap the **⋮ menu → Install app** (or "Add to Home screen").
3. Launch **CUE** from your app drawer — it runs full-screen with its own icon, offline app shell, and the same AI identification backend.

## Native APK (optional)

`capacitor.config.json` and `build-apk.ps1` are ready for wrapping CUE in a native Android WebView via Capacitor. Requires **Android Studio + JDK 21+** (not currently installed on this machine).

```powershell
.\android\build-apk.ps1
```

Enter your hosted CUE URL when prompted so the APK can reach the AI backend. The script generates `android\app\build\outputs\apk\debug\app-debug.apk`.

Note: AI identification runs on the machine hosting `server.js` (via OpenCode CLI). The Android app must be able to reach that host URL.
