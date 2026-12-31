@echo off
title CUE Launcher
set "ROOT=%~dp0.."
set "URL=https://www.cue.find.io"

rem Use cloud CUE if reachable; otherwise fall back to local server
powershell -NoProfile -Command "try { (Invoke-WebRequest -Uri 'https://www.cue.find.io/api/health' -UseBasicParsing -TimeoutSec 3).StatusCode | Out-Null; exit 0 } catch { exit 1 }" && goto :launch
set "URL=http://127.0.0.1:8790"

rem Start local server if not already running
powershell -NoProfile -Command "try { (Invoke-WebRequest -Uri '%URL%/api/health' -UseBasicParsing -TimeoutSec 2).StatusCode | Out-Null } catch { Start-Process -FilePath 'node' -ArgumentList '\"%ROOT%\server.js\"' -WindowStyle Hidden }"

rem Wait for server
for /L %%i in (1,1,20) do (
  powershell -NoProfile -Command "try { (Invoke-WebRequest -Uri '%URL%/api/health' -UseBasicParsing -TimeoutSec 1).StatusCode | Out-Null; exit 0 } catch { exit 1 }" && goto :launch
  timeout /t 1 /nobreak >nul
)

:launch
set "BROWSER="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"

if defined BROWSER (
  start "" "%BROWSER%" --app=%URL% --window-size=1080,900 --window-title="CUE"
) else (
  start "" "%URL%"
)
