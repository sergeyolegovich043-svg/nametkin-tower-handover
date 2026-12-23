@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Install Node.js 24 and retry. & pause & exit /b 1)
if not exist node_modules\smtp-server\package.json (
 call npm.cmd ci --ignore-scripts --no-fund --no-audit
 if errorlevel 1 (pause & exit /b 1)
)
node server.cjs
if errorlevel 1 pause
