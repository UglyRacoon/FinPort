@echo off
rem Launcher for FinPort. Kept ASCII-only: cmd.exe reads batch files in the
rem OEM codepage, so non-ASCII text would break parsing.
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Install it from https://nodejs.org
  pause
  exit /b 1
)

if not exist "FinPort.mjs" (
  echo The app is not built yet. Run once:
  echo    npm install
  echo    npm run single
  echo.
  echo After that this file starts FinPort with a double click.
  pause
  exit /b 1
)

echo Starting FinPort...
echo   The app is also reachable from phones in this network: see the printed address.
echo   Data is visible to anyone in that network - close the window to stop.
node "FinPort.mjs" --lan %*
if errorlevel 1 pause
