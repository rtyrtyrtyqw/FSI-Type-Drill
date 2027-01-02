const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const defaultStorage = require('./lib/storage');
const defaultOllama = require('./lib/ollama-manager');
const defaultDrill = require('./lib/drill-service');
const validation = require('./lib/validation');

const DEFAULT_PORT = Number(process.env.PORT) || 3847;
const HOST = '127.0.0.1';

function createApp(deps = {}) {
  const storage = deps.storage || defaultStorage;
  const ollama = deps.ollama || defaultOllama;
  const drill = deps.drill || defaultDrill;

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  async function resolveOllamaContext(reqBody = {}) {
    const profile = storage.loadProfile();
    const host = profile.settings.ollamaHost || ollama.DEFAULT_OLLAMA_HOST;
    let model = reqBody.model !== undefined
      ? validation.validateModelName(reqBody.model, { optional: true })
      : profile.settings.activeModel;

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

  function handleError(res, err) {
    if (err instanceof validation.ValidationError || err?.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    return res.status(500).json({ error: err?.message || '伺服器內部錯誤' });
  }

  /* ────────────────── System & Ollama Deployment API ────────────────── */

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, app: 'fsi-local-ai-drill', version: '2.1.0' });
  });

  app.get('/api/system/status', async (_req, res) => {
    try {
      const profile = storage.loadProfile();
      const host = profile.settings.ollamaHost || ollama.DEFAULT_OLLAMA_HOST;
      const status = await ollama.getFullStatus(host);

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
      handleError(res, err);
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
      handleError(res, err);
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
    let modelName;
    try {
      const body = validation.assertPlainObject(req.body, '部署請求');
      modelName = validation.validateModelName(body.model);
    } catch (err) {
      return handleError(res, err);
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
      const name = validation.validateModelName(decodeURIComponent(req.params.name || ''));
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
      handleError(res, err);
    }
  });

  app.post('/api/ollama/test', async (req, res) => {
    try {
      const { host, model } = await resolveOllamaContext(req.body || {});
      if (!model) return res.status(400).json({ error: '尚未選擇模型' });
      const result = await ollama.testModel(model, host);
      res.json({ ...result, model });
    } catch (err) {
      handleError(res, err);
    }
  });

  /* ────────────────── Profile & Progress API ────────────────── */

  app.get('/api/profile', (_req, res) => {
    const profile = storage.loadProfile();
    res.json({
      ...profile,
      weakestType: defaultStorage.getWeakestErrorType(profile.userStats)
    });
  });

  app.patch('/api/profile/settings', (req, res) => {
    try {
      const cleanPatch = validation.validateSettingsPatch(req.body);
      const updated = storage.updateProfile((p) => {
        Object.assign(p.settings, cleanPatch);
        return p;
      });
      res.json({ ok: true, settings: updated.settings });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/profile/session-complete', (req, res) => {
    try {
      const { sentenceCount } = validation.validateSessionComplete(req.body || {});
      const updated = storage.updateProfile((p) => {
        p.sessionsCompleted = (p.sessionsCompleted || 0) + 1;
        p.totalSentencesDrilled = (p.totalSentencesDrilled || 0) + sentenceCount;
        defaultStorage.applyPracticeStreak(p, new Date());
        return p;
      });
      res.json({
        ok: true,
        profile: {
          ...updated,
          weakestType: defaultStorage.getWeakestErrorType(updated.userStats)
        }
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/profile/import', (req, res) => {
    try {
      const { incomingLog, incomingStats, replace } = validation.validateImportPayload(req.body);

      const updated = storage.updateProfile((p) => {
        if (Array.isArray(incomingLog)) {
          if (replace) {
            p.grammarErrorLog = [];
          }
          const existingKeys = new Set(
            p.grammarErrorLog.map((e) => `${e.time}|${e.original}|${e.errorType}`)
          );
          const existingIds = new Set(p.grammarErrorLog.map((e) => String(e.id)));

          for (const item of incomingLog) {
            const sanitized = defaultStorage.sanitizeErrorEntry(
              {
                ...item,
                errorType: drill.normalizeErrorType(item.errorType)
              },
              drill.wordDiff
            );
            const key = `${sanitized.time}|${sanitized.original}|${sanitized.errorType}`;
            if (!existingKeys.has(key)) {
              if (existingIds.has(sanitized.id)) {
                sanitized.id = defaultStorage.generateEntryId();
              }
              existingIds.add(sanitized.id);
              existingKeys.add(key);
              p.grammarErrorLog.push(sanitized);
            }
          }
          p.grammarErrorLog = p.grammarErrorLog.slice(-defaultStorage.MAX_ERROR_LOG_ENTRIES);
        }

        if (incomingStats) {
          if (replace) {
            p.userStats = defaultStorage.sanitizeStats(incomingStats);
          } else {
            const cleanIncoming = defaultStorage.sanitizeStats(incomingStats);
            for (const key of defaultStorage.VALID_ERROR_TYPES) {
              p.userStats[key].attempts = Math.max(p.userStats[key].attempts, cleanIncoming[key].attempts);
              p.userStats[key].errors = Math.max(p.userStats[key].errors, cleanIncoming[key].errors);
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
          weakestType: defaultStorage.getWeakestErrorType(updated.userStats)
        }
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.delete('/api/profile/errors', (_req, res) => {
    const updated = storage.updateProfile((p) => {
      p.grammarErrorLog = [];
      return p;
    });
    res.json({
      ok: true,
      profile: {
        ...updated,
        weakestType: defaultStorage.getWeakestErrorType(updated.userStats)
      }
    });
  });

  app.delete('/api/profile', (_req, res) => {
    const current = storage.loadProfile();
    const fresh = defaultStorage.defaultProfile();
    fresh.settings = current.settings;
    const saved = storage.saveProfile(fresh);
    res.json({
      ok: true,
      profile: {
        ...saved,
        weakestType: defaultStorage.getWeakestErrorType(saved.userStats)
      }
    });
  });

  /* ────────────────── FSI AI Drill API ────────────────── */

  app.post('/api/drill/analyze', async (req, res) => {
    try {
      const body = validation.assertPlainObject(req.body, '批改請求');
      const sentence = validation.validateTextInput(body.sentence, '英文句子', { maxLen: 500 });
      const durationSec = validation.validateOptionalMetric(body.durationSec, '輸入用時', { min: 0, max: 3600 });
      const wpm = validation.validateOptionalMetric(body.wpm, '打字速度', { min: 0, max: 400 });

      const { host, model } = await resolveOllamaContext(body);
      const result = await drill.analyzeSentence({ host, model, sentence });

      const updated = storage.updateProfile((p) => {
        for (const key of defaultStorage.VALID_ERROR_TYPES) {
          p.userStats[key].attempts += 1;
        }
        if (result.error_type !== 'none') {
          p.userStats[result.error_type].errors += 1;
          const now = new Date();
          p.grammarErrorLog.push(
            defaultStorage.sanitizeErrorEntry({
              id: defaultStorage.generateEntryId(),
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
              durationSec,
              wpm
            })
          );
        }
        return p;
      });

      res.json({
        result,
        profile: {
          ...updated,
          weakestType: defaultStorage.getWeakestErrorType(updated.userStats)
        }
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/drill/pattern', async (req, res) => {
    try {
      const body = validation.assertPlainObject(req.body, '句型請求');
      const pattern = validation.validateTextInput(body.pattern, '練習句型', { maxLen: 260 });
      const requestedLevel = validation.validateLevel(body.level, { optional: true });
      const count = validation.validateCount(body.count, { min: 1, max: 15, fallback: 5 });

      const { host, model, profile } = await resolveOllamaContext(body);
      const items = await drill.generatePatternDrills({
        host,
        model,
        pattern,
        level: requestedLevel || profile.settings.level,
        count
      });
      res.json({ items });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/drill/remedial', async (req, res) => {
    try {
      const body = validation.assertPlainObject(req.body, '補強練習請求');
      const errorType = validation.validateErrorType(body.errorType);
      const originalSentence = validation.validateTextInput(body.originalSentence, '原句', {
        maxLen: 500,
        optional: true
      });
      const explanation = validation.validateTextInput(body.explanation, '說明', {
        maxLen: 800,
        optional: true
      });
      const requestedLevel = validation.validateLevel(body.level, { optional: true });
      const count = validation.validateCount(body.count, { min: 1, max: 10, fallback: 3 });

      const { host, model, profile } = await resolveOllamaContext(body);
      const items = await drill.generateRemedialDrills({
        host,
        model,
        errorType,
        originalSentence,
        explanation,
        level: requestedLevel || profile.settings.level,
        count
      });
      res.json({ items });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/drill/smart', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const requestedLevel = validation.validateLevel(body.level, { optional: true });
      const { host, model, profile } = await resolveOllamaContext(body);
      const weakestType = defaultStorage.getWeakestErrorType(profile.userStats);
      const plan = await drill.generateSmartDrill({
        host,
        model,
        level: requestedLevel || profile.settings.level,
        weakestType
      });
      res.json(plan);
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/drill/recommendations', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const requestedLevel = validation.validateLevel(body.level, { optional: true });
      const { host, model, profile } = await resolveOllamaContext(body);
      const weakestType = defaultStorage.getWeakestErrorType(profile.userStats);
      const items = await drill.generateRecommendations({
        host,
        model,
        level: requestedLevel || profile.settings.level,
        weakestType
      });
      res.json({ items });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Fallback for invalid JSON body parse errors from express.json()
  app.use((err, _req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: '請求 JSON 格式錯誤' });
    }
    return next(err);
  });

  // Fallback to index.html for SPA paths
  app.get('*', (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  return app;
}

/* ────────────────── Desktop Window Auto-Open Helper ────────────────── */

function openAppWindow(url) {
  if (process.platform === 'win32') {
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

function listenWithFallback(app, port, maxTries = 10) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' && maxTries > 0) {
        resolve(listenWithFallback(app, port + 1, maxTries - 1));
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
  const app = createApp();
  const { port } = await listenWithFallback(app, DEFAULT_PORT);
  const url = `http://${HOST}:${port}`;
  console.log('');
  console.log('  ╔════════════════════════════════════════════════════╗');
  console.log('  ║         FSI Local AI Drill Studio  v2.1           ║');
  console.log(`  ║  Running at: ${url.padEnd(38, ' ')}║`);
  console.log('  ╚════════════════════════════════════════════════════╝');
  console.log('');

  const profile = defaultStorage.loadProfile();
  const host = profile.settings.ollamaHost || defaultOllama.DEFAULT_OLLAMA_HOST;
  defaultOllama.fetchOllamaTags(host, 1200).then(async (check) => {
    if (!check.running) {
      const cli = await defaultOllama.detectOllamaCli();
      if (cli.installed) {
        console.log('[Ollama] 偵測到本機已安裝 Ollama，正在自動啟動服務…');
        const res = await defaultOllama.startOllamaService(host);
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

if (require.main === module) {
  boot().catch((err) => {
    console.error('無法啟動 FSI 伺服器:', err);
    process.exit(1);
  });
}

module.exports = { createApp, listenWithFallback };
