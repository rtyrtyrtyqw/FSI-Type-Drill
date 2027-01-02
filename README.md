# FSI Studio — 本機 AI 英文反射訓練 (v2.0)

**專為鍵盤工作者與語言學習者打造的 100% 本機離線 FSI 閉環語言訓練產品**

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Ollama](https://img.shields.io/badge/Ollama-Local--AI-orange)](https://ollama.com/)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933)](https://nodejs.org/)

<p align="center">
  <a href="README_en.md">English</a>
</p>

---

## 快速開始（零設定、免設定 CORS）

1. **Windows 使用者**：直接雙擊 **`啟動FSI.bat`**。
   - 首次啟動自動安裝必要套件（Express）。
   - 自動喚醒本機 Ollama 引擎，並以獨立 App 視窗（Edge / Chrome `--app` 模式）開啟。
2. **macOS / Linux 使用者**：執行 `./start.sh`（或 `npm install --omit=dev && node server.js --open`）。

> 首次啟動若電腦尚未安裝 Ollama 或還沒有模型，畫面會自動引導 3 步驟：**一鍵安裝 Ollama → 啟動本機引擎 → 依硬體規格挑選模型點「一鍵部署」**，全程免開終端機、免輸入指令！

---

## 核心特色

- **本機 Ollama 一鍵部署與管理中心**
  - 自動偵測本機 CPU、記憶體與 NVIDIA GPU VRAM，推薦最適合的模型（`qwen2.5:3b`、`gemma3:4b`、`qwen2.5:7b`、`llama3.2:3b`、`qwen2.5:14b`）。
  - 內建 SSE 即時串流進度條（顯示百分比、已下載 MB、MB/s）與一鍵取消。
  - 支援輸入任意 Ollama 模型標籤直接部署、1 秒切換模型、速度測試與移除。
  - 透過本機 Express 伺服器代理，**徹底免設定 `OLLAMA_ORIGINS` CORS**。
- **極簡化三頁操作流程**
  - **開始練習**：主打一鍵「⚡ 立即開始練習」（自動依歷史弱點出 5 句），搭配「寫一句即時批改（詞級紅綠 Diff + 一鍵 3 題補強）」與「句型代換練習（基礎／文法／進階）」。
  - **學習進度**：視覺化統計、五大弱點類別（時態、語序、介系詞、冠詞、單字用法）一鍵專攻、錯題篩選與 JSON 備份還原。
  - **本機模型**：集中管理所有已部署與推薦模型。
- **沉浸式跟讀打字體驗**
  - 逐字即時回饋、自動英語朗讀、可調語速（`0.8x / 0.95x / 1.15x`）、`Tab` 重聽、`Esc` 結束，完成自動顯示正確率與平均 WPM 結算卡。
- **100% 離線前端與本機資料持久化**
  - 完全移除外部 CDN（Tailwind / Vue / Font Awesome），斷網也能流暢運作。
  - 學習紀錄自動保存於 `data/profile.json`（並會自動遷移 v1 瀏覽器 `localStorage` 紀錄）。

---

## 專案結構

```text
FSI-Type-Drill/
├── 啟動FSI.bat            # Windows 一鍵啟動器（自動開獨立桌面視窗）
├── start.sh               # macOS / Linux 一鍵啟動器
├── server.js              # Express 本機伺服器與 API 路由
├── lib/
│   ├── ollama-manager.js  # Ollama 偵測、自動啟動、安裝與串流模型部署引擎
│   ├── drill-service.js   # FSI 題庫生成、文法批改與詞級 Diff
│   ├── storage.js         # data/profile.json 原子備份、Schema 遷移與本地時區 Streak
│   └── validation.js      # API 輸入驗證與邊界保護
├── public/                # 零建置離線 ES Module 前端，修改後 F5 立即生效
│   ├── index.html
│   ├── styles.css
│   └── js/                # state / api / render / drill-engine / main
├── test/                  # node --test 自動化單元與整合測試
└── .github/workflows/ci.yml
```

---

**如果這個專案對您有幫助，歡迎按個 Star 支持！**
