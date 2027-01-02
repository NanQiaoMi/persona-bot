@echo off
chcp 65001 >nul
title PersonaBot
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo 没有找到 Node.js，请先从 https://nodejs.org 安装，再双击一次。
  echo.
  pause
  exit /b 1
)
node scripts\launch.mjs
if errorlevel 1 pause
