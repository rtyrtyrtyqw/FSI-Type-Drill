@echo off
chcp 65001 >nul
title FSI Studio — Local AI Launcher
cd /d "%~dp0"

echo.
echo ====================================================
echo   FSI Studio — 本機 AI 英文反射訓練
echo ====================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [錯誤] 尚未偵測到 Node.js！
  echo 請先安裝 Node.js LTS (https://nodejs.org) 後再重新雙擊此檔案。
  echo.
  pause
  start "" "https://nodejs.org"
  exit /b 1
)

if not exist "node_modules\express" (
  echo [首次啟動] 正在安裝必要套件 (Express)...
  call npm install --omit=dev
  if %errorlevel% neq 0 (
    echo [錯誤] 套件安裝失敗，請確認網路連線後重試。
    pause
    exit /b 1
  )
  echo.
)

:: Check if already running on default port 3847
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3847/api/health' -TimeoutSec 1; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>nul
if %errorlevel% equ 0 (
  echo [提示] FSI Studio 已在背景運行，正在為您開啟視窗...
  node -e "const fs=require('fs'),{spawn}=require('child_process');const url='http://127.0.0.1:3847';const c=['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe','C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe','C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'];const exe=c.find(p=>fs.existsSync(p));if(exe){spawn(exe,['--app='+url,'--window-size=1180,820'],{detached:true,stdio:'ignore'}).unref();}else{spawn('cmd',['/c','start','',url],{detached:true,stdio:'ignore'}).unref();}"
  exit /b 0
)

echo [啟動] 正在開啟 FSI Studio 本機伺服器與視窗...
echo        (關閉此視窗將停止本機服務)
echo.
node server.js --open
if %errorlevel% neq 0 (
  echo.
  echo [錯誤] 伺服器異常中止，請查看上方訊息。
  pause
)
