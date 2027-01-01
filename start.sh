#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[錯誤] 尚未偵測到 Node.js，請先安裝 Node.js 18+ (https://nodejs.org)"
  exit 1
fi

if [ ! -d "node_modules/express" ]; then
  echo "[首次啟動] 正在安裝必要套件..."
  npm install --omit=dev
fi

exec node server.js --open
