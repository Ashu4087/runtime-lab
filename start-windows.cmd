@echo off
REM Runtime Lab launcher for Windows (double-click). Needs Node.js 18+ from https://nodejs.org
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js nahi mila. Please install from https://nodejs.org & pause & exit /b 1)
node server.js
pause
