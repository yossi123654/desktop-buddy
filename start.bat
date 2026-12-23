@echo off
rem Double-click to start Desktop Buddy. The first run installs what it needs.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing. This takes a few minutes the first time...
  call npm install
  if errorlevel 1 (
    echo.
    echo The install failed. See the messages above.
    pause
    exit /b 1
  )
)
call npm start
if errorlevel 1 pause
