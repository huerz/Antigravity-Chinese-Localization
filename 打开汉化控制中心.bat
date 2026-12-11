@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 goto BRIDGE_OFFLINE

node "%~dp0scripts\launcher.js" dashboard
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" if not defined ANTIGRAVITY_BATCH_NOPAUSE pause
exit /b %EXIT_CODE%

:BRIDGE_OFFLINE
call "%~dp0一键更新汉化.bat"
