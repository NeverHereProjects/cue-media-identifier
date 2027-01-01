# CUE native Android: Quick Settings tile + floating bubble

This is the "scrolling TikTok → pull down control panel → tap CUE → little
circle shows the song name + lyric" flow. Android only allows it from a real
installed app (not a website/PWA), so these Kotlin pieces build into the
Capacitor APK:

| File | What it does |
| --- | --- |
| `CueTileService.kt` | Quick Settings tile “CUE Listen”. Tap starts listening. |
| `CueListenService.kt` | Foreground service (mic): records 12s, POSTs to `https://cue-media-identifier.onrender.com/api/listen`, shows result in the bubble. |
| `CueBubbleManager.kt` | The floating circle over other apps. Draggable; tap after a result opens the full CUE app. |
| `AndroidManifest.snippet.xml` | Permissions + service declarations to merge. |
| `ic_cue_tile.xml` | Tile icon. |

## One-time build (needs a PC with Android Studio)

1. Install **Android Studio** (free; includes SDK + JDK 17/21): https://developer.android.com/studio
2. In the project root:
   ```powershell
   npm install @capacitor/core @capacitor/cli @capacitor/android
   npx cap add android
   npx cap sync
   ```
3. Copy the native files into the generated project:
   - `CueTileService.kt`, `CueListenService.kt`, `CueBubbleManager.kt` → `android/app/src/main/java/com/cue/app/` (adjust package path if Capacitor generated a different one — keep `package com.cue.app` consistent)
   - `ic_cue_tile.xml` → `android/app/src/main/res/drawable/`
   - Merge `AndroidManifest.snippet.xml` into `android/app/src/main/AndroidManifest.xml` (permissions at top level, services inside `<application>`)
4. Build: open `android/` in Android Studio → **Build → Build APK(s)**, or run `.\android\build-apk.ps1`.
5. Sideload the APK on the phone (allow installs from unknown sources for the file manager / continue anyway).

## First-use setup on the phone

1. **Add the tile:** pull down twice → pencil/edit → drag **CUE Listen** into your tiles.
2. **Grant permissions:** tap the tile once — Android will ask for microphone; also enable **“Display over other apps”** for CUE (Settings → Apps → CUE → Display over other apps) when prompted. On Android 13+, allow **Notifications** too (the listening notification is mandatory while the mic is on).
3. **Use it:** play a TikTok/video → pull down the control panel → tap **CUE Listen** → the little circle appears over the video → 12 seconds later it shows the song title + the lyric line it matched. Tap the circle to open the full result (play/download).

## Honest limits

- The mic hears what's coming out of the speaker, so hold the phone reasonably close to the sound / turn it up. Internal-audio capture (recording app audio directly) needs MediaProjection screen-capture consent each session and is intentionally not used.
- iOS cannot do this at all (no background mic access for third-party apps) — this flow is Android + Windows only. On Windows, use the desktop app's floating bubble / `Ctrl+Alt+C`.
- While listening, Android shows a persistent “CUE is listening” notification and mic indicator — OS-enforced privacy rules.
