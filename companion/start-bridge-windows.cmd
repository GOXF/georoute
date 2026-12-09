@echo off
cd /d "%~dp0"
echo Starting GeoRoute Companion Bridge on http://127.0.0.1:19098 ...
node "%~dp0mihomo-bridge.mjs" %*
pause
