const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createApp } = require('../server');
const { createStorage } = require('../lib/storage');
const defaultOllama = require('../lib/ollama-manager');
const defaultDrill = require('../lib/drill-service');

async function startTestServer(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsi-api-test-'));
  const store = createStorage(tmpDir);

  let pullCancelled = false;
  const mockOllama = {
    ...defaultOllama,
    fetchOllamaTags: async () => ({ running: true, models: [{ name: 'gemma3:4b', sizeGB: 3.3 }] }),
    getFullStatus: async () => ({
      host: 'http://127.0.0.1:11434',
      ollama: { installed: true, version: '0.40.15', running: true, models: [{ name: 'gemma3:4b', sizeGB: 3.3 }] },
      hardware: { cpuCores: 8, totalRamGB: 16, gpu: null, recommendedModelId: 'qwen2.5:7b' },
      installer: { canAutoInstall: false, method: 'manual', downloadUrl: 'https://ollama.com/download' },
      catalog: [],
      activePull: null,
      ready: true
    }),
    pullModelStream: async (model, _host, onProgress) => {
      pullCancelled = false;
      onProgress({ model, status: '正在下載模型檔案…', completed: 500, total: 1000, percent: 50, speedMbps: 12.5 });
      if (pullCancelled) return { ok: false, cancelled: true };
      onProgress({ model, status: '模型部署完成！', completed: 1000, total: 1000, percent: 100, speedMbps: 12.5 });
      return { ok: true, model };
    },
    cancelActivePull: () => {
      pullCancelled = true;
      return { ok: true };
    },
    ...(overrides.ollama || {})
  };

  const mockDrill = {
    ...defaultDrill,
    analyzeSentence: async ({ sentence }) => ({
      original: sentence,
      error_type: 'tense',
      error_label: '時態',
      correct_sentence: 'I went home yesterday.',
      explanation: '過去式錯誤。',
      diff: defaultDrill.wordDiff(sentence, 'I went home yesterday.')
    }),
    generatePatternDrills: async ({ count }) =>
      Array.from({ length: count }, (_, i) => ({ en: `Sentence ${i + 1}.`, tw: `句子 ${i + 1}。` })),
    ...(overrides.drill || {})
  };

  const app = createApp({ storage: store, ollama: mockOllama, drill: mockDrill });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  return {
    baseUrl,
    store,
    close: async () => {
      await new Promise((r) => server.close(r));
      for (const f of fs.readdirSync(tmpDir)) {
        fs.unlinkSync(path.join(tmpDir, f));
      }
      fs.rmdirSync(tmpDir);
    }
  };
}

test('API rejects invalid inputs with HTTP 400', async () => {
  const srv = await startTestServer();
  try {
    const badLevel = await fetch(`${srv.baseUrl}/api/profile/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'InvalidLevel' })
    });
    assert.equal(badLevel.status, 400);

    const badHost = await fetch(`${srv.baseUrl}/api/profile/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ollamaHost: 'ftp://evil.example' })
    });
    assert.equal(badHost.status, 400);

    const badCount = await fetch(`${srv.baseUrl}/api/drill/pattern`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pattern: 'I like [noun].', count: -3 })
    });
    assert.equal(badCount.status, 400);

    const hugeCount = await fetch(`${srv.baseUrl}/api/drill/pattern`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pattern: 'I like [noun].', count: 500 })
    });
    assert.equal(hugeCount.status, 400);

    const badErrorType = await fetch(`${srv.baseUrl}/api/drill/remedial`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ errorType: 'nonexistent' })
    });
    assert.equal(badErrorType.status, 400);

    const badSessionCount = await fetch(`${srv.baseUrl}/api/profile/session-complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sentenceCount: -2 })
    });
    assert.equal(badSessionCount.status, 400);
  } finally {
    await srv.close();
  }
});

test('Profile import validates fields, deduplicates, and preserves unique IDs', async () => {
  const srv = await startTestServer();
  try {
    const badRes = await fetch(`${srv.baseUrl}/api/profile/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userStats: 'wrong' })
    });
    assert.equal(badRes.status, 400);

    const okRes = await fetch(`${srv.baseUrl}/api/profile/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userStats: { tense: { attempts: 8, errors: 3 } },
        grammarErrorLog: [
          { id: 'same', time: '10:00', errorType: 'tense', original: 'I go.', corrected: 'I went.' },
          { id: 'same', time: '10:01', errorType: 'article', original: 'I saw cat.', corrected: 'I saw a cat.' }
        ]
      })
    });
    assert.equal(okRes.status, 200);
    const data = await okRes.json();
    assert.equal(data.count, 2);
    assert.notEqual(data.profile.grammarErrorLog[0].id, data.profile.grammarErrorLog[1].id);
    assert.equal(data.profile.userStats.tense.errors, 3);
  } finally {
    await srv.close();
  }
});

test('Analyze and session-complete endpoints persist stats and local streak cleanly', async () => {
  const srv = await startTestServer();
  try {
    const analyzeRes = await fetch(`${srv.baseUrl}/api/drill/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sentence: 'I go home yesterday.', durationSec: 5, wpm: 48 })
    });
    assert.equal(analyzeRes.status, 200);
    const analyzed = await analyzeRes.json();
    assert.equal(analyzed.result.error_type, 'tense');
    assert.equal(analyzed.profile.userStats.tense.errors, 1);
    assert.equal(analyzed.profile.grammarErrorLog.length, 1);

    const doneRes = await fetch(`${srv.baseUrl}/api/profile/session-complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sentenceCount: 5 })
    });
    assert.equal(doneRes.status, 200);
    const doneData = await doneRes.json();
    assert.equal(doneData.profile.sessionsCompleted, 1);
    assert.equal(doneData.profile.totalSentencesDrilled, 5);
    assert.equal(doneData.profile.streakDays, 1);
  } finally {
    await srv.close();
  }
});

test('POST /api/ollama/pull streams SSE progress and done events', async () => {
  const srv = await startTestServer();
  try {
    const res = await fetch(`${srv.baseUrl}/api/ollama/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'qwen2.5:3b' })
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
    const bodyText = await res.text();
    assert.match(bodyText, /event: progress/);
    assert.match(bodyText, /"percent":50/);
    assert.match(bodyText, /event: done/);
    assert.match(bodyText, /"ok":true/);
  } finally {
    await srv.close();
  }
});
