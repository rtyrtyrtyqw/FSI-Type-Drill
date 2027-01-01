const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const storage = require('./lib/storage');
const ollama = require('./lib/ollama-manager');
const drill = require('./lib/drill-service');

const app = express();
const DEFAULT_PORT = Number(process.env.PORT) || 3847;
const HOST = '127.0.0.1';

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Helper to resolve current Ollama host & active model
async function resolveOllamaContext(reqBody = {}) {
  const profile = storage.loadProfile();
  const host = profile.settings.ollamaHost || ollama.DEFAULT_OLLAMA_HOST;
  let model = reqBody.model || profile.settings.activeModel;

  // Auto-select first available local model if none saved yet
  if (!model) {
    const check = await ollama.fetchOllamaTags(host, 2000);
    if (check.running && check.models.length > 0) {
      model = ollama.pickBestLocalModel(check.models);
      storage.updateProfile((p) => {
        p.settings.activeModel = model;
        return p;
      });
    }
  }
  return { host, model, profile };
}

function setupSse(res) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
}

function sendSse(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

/* ────────────────── System & Ollama Deployment API ────────────────── */

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, app: 'fsi-local-ai-drill', version: '2.0.0' });
});

app.get('/api/system/status', async (_req, res) => {
  try {
    const profile = storage.loadProfile();
    const host = profile.settings.ollamaHost || ollama.DEFAULT_OLLAMA_HOST;
    const status = await ollama.getFullStatus(host);

    // Sync active model automatically if missing or deleted
    let activeModel = profile.settings.activeModel;
    const modelNames = status.ollama.models.map((m) => m.name);
    if (status.ollama.running && modelNames.length > 0) {
      if (!activeModel || !modelNames.includes(activeModel)) {
        activeModel = ollama.pickBestLocalModel(status.ollama.models);
        storage.updateProfile((p) => {
          p.settings.activeModel = activeModel;
          return p;
        });
      }
    }

    res.json({
      ...status,
      activeModel,
      levels: drill.LEVELS,
      errorTypes: drill.ERROR_TYPE_META
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/ollama/start', async (_req, res) => {
  try {
    const profile = storage.loadProfile();
    const host = profile.settings.ollamaHost || ollama.DEFAULT_OLLAMA_HOST;
    const result = await ollama.startOllamaService(host);
    if (!result.ok) {
      return res.status(503).json(result);
    }
    const status = await ollama.getFullStatus(host);
    res.json({ ok: true, alreadyRunning: result.alreadyRunning, status });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/ollama/install', async (_req, res) => {
  setupSse(res);
  try {
    await ollama.installOllamaStream((log) => {
      sendSse(res, 'log', log);
    });
    sendSse(res, 'log', { stage: 'starting', message: '安裝完成，正在啟動本機 Ollama 引擎…' });
    const profile = storage.loadProfile();
    const host = profile.settings.ollamaHost || ollama.DEFAULT_OLLAMA_HOST;
    await ollama.startOllamaService(host);
    const status = await ollama.getFullStatus(host);
    sendSse(res, 'done', { ok: true, status });
  } catch (err) {
    sendSse(res, 'error', { ok: false, error: err.message });
  } finally {
    res.end();
  }
});

app.post('/api/ollama/pull', async (req, res) => {
  const modelName = String(req.body?.model || '').trim();
  if (!modelName) {
    return res.status(400).json({ error: '請指定要部署的模型名稱' });
  }

  setupSse(res);
  const profile = storage.loadProfile();
  const host = profile.settings.ollamaHost || ollama.DEFAULT_OLLAMA_HOST;

  try {
    const result = await ollama.pullModelStream(modelName, host, (progress) => {
      sendSse(res, 'progress', progress);
    });

    if (result.cancelled) {
      sendSse(res, 'cancelled', { ok: false, message: '已取消下載' });
    } else {
      // Auto-select newly deployed model
      const refreshed = await ollama.getFullStatus(host);
      const matched = refreshed.ollama.models.find(
        (m) => m.name === modelName || m.name === `${modelName}:latest`
      );
      const selected = matched ? matched.name : modelName;
      storage.updateProfile((p) => {
        p.settings.activeModel = selected;
        return p;
      });
      sendSse(res, 'done', { ok: true, model: selected, status: refreshed });
    }
  } catch (err) {
    sendSse(res, 'error', { ok: false, error: err.message });
  } finally {
    res.end();
  }
});

app.post('/api/ollama/pull/cancel', (_req, res) => {
  res.json(ollama.cancelActivePull());
});

app.delete('/api/ollama/models/:name(*)', async (req, res) => {
  try {
    const name = decodeURIComponent(req.params.name || '').trim();
    if (!name) return res.status(400).json({ error: '缺少模型名稱' });
    const profile = storage.loadProfile();
    const host = profile.settings.ollamaHost || ollama.DEFAULT_OLLAMA_HOST;
    await ollama.deleteModel(name, host);

    const status = await ollama.getFullStatus(host);
    if (profile.settings.activeModel === name) {
      const fallback = ollama.pickBestLocalModel(status.ollama.models);
      storage.updateProfile((p) => {
        p.settings.activeModel = fallback;
        return p;
      });
    }
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/ollama/test', async (req, res) => {
  try {
    const { host, model } = await resolveOllamaContext(req.body);
    if (!model) return res.status(400).json({ error: '尚未選擇模型' });
    const result = await ollama.testModel(model, host);
    res.json({ ...result, model });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

/* ────────────────── Profile & Progress API ────────────────── */

app.get('/api/profile', (_req, res) => {
  const profile = storage.loadProfile();
  res.json({
    ...profile,
    weakestType: storage.getWeakestErrorType(profile.userStats)
  });
});

app.patch('/api/profile/settings', (req, res) => {
  const incoming = req.body || {};
  const allowed = ['activeModel', 'level', 'autoSpeak', 'speechRate', 'ollamaHost'];
  const updated = storage.updateProfile((p) => {
    for (const key of allowed) {
      if (incoming[key] !== undefined) {
        p.settings[key] = incoming[key];
      }
    }
    return p;
  });
  res.json({ ok: true, settings: updated.settings });
});

app.post('/api/profile/session-complete', (req, res) => {
  const sentenceCount = Math.max(0, Number(req.body?.sentenceCount) || 0);
  const today = new Date().toISOString().slice(0, 10);

  const updated = storage.updateProfile((p) => {
    p.sessionsCompleted = (p.sessionsCompleted || 0) + 1;
    p.totalSentencesDrilled = (p.totalSentencesDrilled || 0) + sentenceCount;

    if (p.lastPracticeDate !== today) {
      if (p.lastPracticeDate) {
        const prev = new Date(p.lastPracticeDate);
        const curr = new Date(today);
        const diffDays = Math.round((curr - prev) / 86400000);
        p.streakDays = diffDays === 1 ? (p.streakDays || 0) + 1 : 1;
      } else {
        p.streakDays = 1;
      }
      p.lastPracticeDate = today;
    }
    return p;
  });

  res.json({ ok: true, profile: updated });
});

app.post('/api/profile/import', (req, res) => {
  try {
    const data = req.body || {};
    const incomingLog = Array.isArray(data) ? data : data.grammarErrorLog;
    const incomingStats = data.userStats;
    if (!Array.isArray(incomingLog) && !incomingStats) {
      return res.status(400).json({ error: '匯入資料格式不符' });
    }

    const updated = storage.updateProfile((p) => {
      if (Array.isArray(incomingLog)) {
        // Merge by id/original+time to avoid duplicates on migration
        const existingKeys = new Set(
          p.grammarErrorLog.map((e) => `${e.time}|${e.original}|${e.errorType}`)
        );
        for (const item of incomingLog) {
          const key = `${item.time}|${item.original}|${item.errorType}`;
          if (!existingKeys.has(key)) {
            p.grammarErrorLog.push({
              id: item.id || Date.now() + Math.floor(Math.random() * 1000),
              time: item.time || new Date().toLocaleTimeString('zh-TW', { hour12: false }),
              source: item.source || (item.errorType === 'vocabulary' ? 'vocabulary' : 'grammar'),
              errorType: drill.normalizeErrorType(item.errorType),
              original: item.original || '',
              corrected: item.corrected || '',
              explanation: item.explanation || '',
              diff: Array.isArray(item.diff) ? item.diff : drill.wordDiff(item.original || '', item.corrected || ''),
              durationSec: item.durationSec ?? null,
              wpm: item.wpm ?? null
            });
            existingKeys.add(key);
          }
        }
        p.grammarErrorLog = p.grammarErrorLog.slice(-300);
      }
      if (incomingStats && typeof incomingStats === 'object') {
        if (req.body.replace) {
          p.userStats = storage.sanitizeStats(incomingStats);
        } else {
          for (const key of storage.VALID_ERROR_TYPES) {
            if (incomingStats[key]) {
              p.userStats[key].attempts = Math.max(
                p.userStats[key].attempts,
                Number(incomingStats[key].attempts) || 0
              );
              p.userStats[key].errors = Math.max(
                p.userStats[key].errors,
                Number(incomingStats[key].errors) || 0
              );
            }
          }
        }
      }
      return p;
    });

    res.json({
      ok: true,
      count: updated.grammarErrorLog.length,
      profile: {
        ...updated,
        weakestType: storage.getWeakestErrorType(updated.userStats)
      }
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/profile/errors', (_req, res) => {
  const updated = storage.updateProfile((p) => {
    p.grammarErrorLog = [];
    return p;
  });
  res.json({ ok: true, profile: updated });
});

app.delete('/api/profile', (_req, res) => {
  const current = storage.loadProfile();
  const fresh = storage.defaultProfile();
  fresh.settings = current.settings; // Keep user's selected model & audio settings
  const saved = storage.saveProfile(fresh);
  res.json({ ok: true, profile: saved });
});

/* ────────────────── FSI AI Drill API ────────────────── */

app.post('/api/drill/analyze', async (req, res) => {
  try {
    const { sentence, durationSec, wpm } = req.body || {};
    const { host, model } = await resolveOllamaContext(req.body);
    const result = await drill.analyzeSentence({ host, model, sentence });

    const updated = storage.updateProfile((p) => {
      for (const key of storage.VALID_ERROR_TYPES) {
        p.userStats[key].attempts += 1;
      }
      if (result.error_type !== 'none') {
        p.userStats[result.error_type].errors += 1;
        const now = new Date();
        p.grammarErrorLog.push({
          id: Date.now(),
          time: now.toLocaleString('zh-TW', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
          }),
          source: result.error_type === 'vocabulary' ? 'vocabulary' : 'grammar',
          errorType: result.error_type,
          original: result.original,
          corrected: result.correct_sentence,
          explanation: result.explanation,
          diff: result.diff,
          durationSec: durationSec ?? null,
          wpm: wpm ?? null
        });
      }
      return p;
    });

    res.json({
      result,
      profile: {
        ...updated,
        weakestType: storage.getWeakestErrorType(updated.userStats)
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/drill/pattern', async (req, res) => {
  try {
    const { pattern, level, count } = req.body || {};
    const { host, model, profile } = await resolveOllamaContext(req.body);
    const items = await drill.generatePatternDrills({
      host,
      model,
      pattern,
      level: level || profile.settings.level,
      count: Number(count) || 5
    });
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/drill/remedial', async (req, res) => {
  try {
    const { errorType, originalSentence, explanation, level, count } = req.body || {};
    const { host, model, profile } = await resolveOllamaContext(req.body);
    const items = await drill.generateRemedialDrills({
      host,
      model,
      errorType,
      originalSentence,
      explanation,
      level: level || profile.settings.level,
      count: Number(count) || 3
    });
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/drill/smart', async (req, res) => {
  try {
    const { level } = req.body || {};
    const { host, model, profile } = await resolveOllamaContext(req.body);
    const weakestType = storage.getWeakestErrorType(profile.userStats);
    const plan = await drill.generateSmartDrill({
      host,
      model,
      level: level || profile.settings.level,
      weakestType
    });
    res.json(plan);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/drill/recommendations', async (req, res) => {
  try {
    const { level } = req.body || {};
    const { host, model, profile } = await resolveOllamaContext(req.body);
    const weakestType = storage.getWeakestErrorType(profile.userStats);
    const items = await drill.generateRecommendations({
      host,
      model,
      level: level || profile.settings.level,
      weakestType
    });
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Fallback to index.html for SPA paths
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

/* ────────────────── Desktop Window Auto-Open Helper ────────────────── */

function openAppWindow(url) {
  if (process.platform === 'win32') {
    // Prefer Edge or Chrome in clean --app mode so it feels like a native desktop app
    const browserCandidates = [
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe')
    ];

    for (const exe of browserCandidates) {
      if (exe && fs.existsSync(exe)) {
        const child = spawn(exe, [`--app=${url}`, '--window-size=1180,820'], {
          detached: true,
          stdio: 'ignore'
        });
        child.unref();
        return;
      }
    }

    const fallback = spawn('cmd', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    fallback.unref();
  } else if (process.platform === 'darwin') {
    const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
  } else {
    const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
  }
}

function listenWithFallback(port, maxTries = 10) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' && maxTries > 0) {
        resolve(listenWithFallback(port + 1, maxTries - 1));
      } else {
        reject(err);
      }
    });
    server.listen(port, HOST, () => {
      resolve({ server, port });
    });
  });
}

async function boot() {
  const { port } = await listenWithFallback(DEFAULT_PORT);
  const url = `http://${HOST}:${port}`;
  console.log('');
  console.log('  ╔════════════════════════════════════════════════════╗');
  console.log('  ║         FSI Local AI Drill Studio  v2.0           ║');
  console.log(`  ║  Running at: ${url.padEnd(38, ' ')}║`);
  console.log('  ╚════════════════════════════════════════════════════╝');
  console.log('');

  // Auto-wake Ollama in background if installed on machine
  const profile = storage.loadProfile();
  const host = profile.settings.ollamaHost || ollama.DEFAULT_OLLAMA_HOST;
  ollama.fetchOllamaTags(host, 1200).then(async (check) => {
    if (!check.running) {
      const cli = await ollama.detectOllamaCli();
      if (cli.installed) {
        console.log('[Ollama] 偵測到本機已安裝 Ollama，正在自動啟動服務…');
        const res = await ollama.startOllamaService(host);
        if (res.ok) {
          console.log(`[Ollama] 引擎已上線，偵測到 ${res.models.length} 個本機模型。`);
        }
      } else {
        console.log('[Ollama] 尚未安裝，使用者可直接在介面內一鍵安裝與部署模型。');
      }
    } else {
      console.log(`[Ollama] 引擎在線，已載入 ${check.models.length} 個本機模型。`);
    }
  });

  if (process.argv.includes('--open')) {
    setTimeout(() => openAppWindow(url), 400);
  }
}

boot().catch((err) => {
  console.error('無法啟動 FSI 伺服器:', err);
  process.exit(1);
});
