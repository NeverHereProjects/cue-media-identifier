# Build a native Android APK with Capacitor (requires Android Studio / JDK 21+)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root

if (-not $env:ANDROID_HOME -and -not $env:ANDROID_SDK_ROOT) {
  Write-Error "Android SDK not found. Install Android Studio and set ANDROID_HOME, or use the PWA install option (Chrome -> Install app)."
}
if (-not (Get-Command java -ErrorAction SilentlyContinue)) {
  Write-Error "Java/JDK not found. Install JDK 21+ via Android Studio."
}
if (-not (Test-Path (Join-Path $root 'capacitor.config.json'))) {
  Copy-Item (Join-Path $root 'android\capacitor.config.json') (Join-Path $root 'capacitor.config.json')
}

$hostUrl = Read-Host 'Backend URL the APK should talk to (e.g. https://xxx.trycloudflare.com)'
if ($hostUrl) {
  $cfg = Get-Content (Join-Path $root 'capacitor.config.json') -Raw | ConvertFrom-Json
  $cfg.server.url = $hostUrl
  $cfg | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $root 'capacitor.config.json') -Encoding utf8
}

& "C:\Program Files\nodejs\npm.cmd" install @capacitor/core @capacitor/cli @capacitor/android --no-audit --no-fund
& "C:\Program Files\nodejs\npm.cmd" exec cap add android
& "C:\Program Files\nodejs\npm.cmd" exec cap sync android
Push-Location (Join-Path $root 'android')
.\gradlew.bat assembleDebug
Pop-Location
Write-Output "APK: $root\android\app\build\outputs\apk\debug\app-debug.apk"
