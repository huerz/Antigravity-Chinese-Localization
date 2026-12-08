@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title Antigravity 汉化版一次性启动器

where node >nul 2>&1
if errorlevel 1 (
  echo [错误] 启动自检需要 Node.js 18.18.0 或更高版本。
  echo 你也可以继续使用“一键更新汉化.bat”的免 Node 离线模式。
  if not defined ANTIGRAVITY_BATCH_NOPAUSE pause
  exit /b 1
)

node -e "const [M,m]=process.versions.node.split('.').map(Number);process.exit((M>18||(M===18&&m>=18))?0:1)" >nul 2>&1
if errorlevel 1 (
  echo [错误] 当前 Node.js 版本过低，无法执行启动自检。
  if not defined ANTIGRAVITY_BATCH_NOPAUSE pause
  exit /b 1
)

node "%~dp0localize.js" --launch-localized
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo [未完成] 未强制覆盖客户端，请根据上方原因处理后重试。
  if not defined ANTIGRAVITY_BATCH_NOPAUSE pause
)
exit /b %EXIT_CODE%
