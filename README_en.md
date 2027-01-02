# FSI Studio — Local AI Type-Drill (v2.0)

**A 100% private, offline-first FSI closed-loop English fluency studio powered by local Ollama models**

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Ollama](https://img.shields.io/badge/Ollama-Local--AI-orange)](https://ollama.com/)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933)](https://nodejs.org/)

<p align="center">
  <a href="README.md">繁體中文</a>
</p>

---

## Quick Start (Zero Configuration, No CORS Setup)

1. **Windows**: Double-click **`啟動FSI.bat`**.
   - Automatically installs Express on first launch.
   - Automatically wakes local Ollama and opens a dedicated desktop app window (Edge / Chrome `--app` mode).
2. **macOS / Linux**: Run `./start.sh` (or `npm install --omit=dev && node server.js --open`).

> On first launch, if Ollama is not installed or no model is downloaded yet, the built-in 3-step Setup Gate guides you through one-click Ollama installation, engine startup, and hardware-matched local model deployment — no terminal commands required.

---

## Key Features

- **Built-in Local Ollama Model Deployment Center**
  - Detects CPU cores, RAM, and NVIDIA GPU VRAM to recommend the best-fitting local model (`qwen2.5:3b`, `gemma3:4b`, `qwen2.5:7b`, `llama3.2:3b`, `qwen2.5:14b`).
  - Live SSE download progress bar (%, MB, MB/s) with one-click cancel.
  - Pull any custom Ollama tag, switch active models in one click, benchmark latency, or remove unused models.
  - Local Express proxy eliminates all CORS issues — no `OLLAMA_ORIGINS` env variable needed.
- **Simplified 3-Tab Workflow**
  - **Practice**: One-click **Smart Start** (auto-targets your weakest grammar area), **Write & Fix** with inline word-level diff & 1-click 3-sentence remedial drills, and **Pattern Substitution** across 3 difficulty levels (`Simple`, `Morphology`, `Transformation`).
  - **Progress**: Session KPIs, 5 weakness categories (`tense`, `word_order`, `preposition`, `article`, `vocabulary`) with 1-click targeted drills, filterable error review log, and JSON backup/restore.
  - **Local Models**: Manage installed models and deploy new ones locally.
- **Distraction-Free Typing & TTS Drill**
  - Real-time character feedback, adjustable speech rate (`0.8x / 0.95x / 1.15x`), `Tab` to replay audio, `Esc` to exit, and a clean end-of-session accuracy/WPM summary card.
- **100% Offline Frontend & Local Persistence**
  - Zero external CDNs (no Tailwind/Vue/Font Awesome CDN required).
  - Automatically persists progress to `data/profile.json` and migrates legacy v1 browser `localStorage` data.

---

## Project Structure

```text
FSI-Type-Drill/
├── 啟動FSI.bat            # Windows one-click app launcher
├── start.sh               # macOS / Linux launcher
├── server.js              # Local Express server & API routes
├── lib/
│   ├── ollama-manager.js  # Ollama detection, auto-start, install & streaming pull
│   ├── drill-service.js   # FSI drill generation, grammar analysis & word diff
│   ├── storage.js         # Atomic JSON persistence, schema migration & local-TZ streak
│   └── validation.js      # Strict API input & bounds validation
├── public/                # Zero-build offline ES Module frontend (edit & refresh)
│   ├── index.html
│   ├── styles.css
│   └── js/                # state / api / render / drill-engine / main
├── test/                  # Automated unit & integration tests (node --test)
└── .github/workflows/ci.yml
```

---

**If this project helps you, feel free to give it a Star!**
