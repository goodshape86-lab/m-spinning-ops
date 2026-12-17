@echo off
rem M-SPINNING OPS server launcher. Double-click this file.
rem Keep this window open while using the site. Close it (or press Ctrl+C) to stop the server.
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

rem Open the browser 2 seconds after the server starts.
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start "" http://localhost:3000/"

node server.js
echo.
echo The server has stopped.
pause
