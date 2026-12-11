@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo [错误] 未检测到 Node.js 运行环境，无法执行启动自检。
  if not defined ANTIGRAVITY_BATCH_NOPAUSE pause
  exit /b 1
)

node "%~dp0scripts\launcher.js" launch
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" if not defined ANTIGRAVITY_BATCH_NOPAUSE pause
exit /b %EXIT_CODE%
