const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const DEFAULT_OLLAMA_HOST = 'http://127.0.0.1:11434';

// Curated local models suited for English grammar analysis + Traditional Chinese explanation
const MODEL_CATALOG = [
  {
    id: 'qwen2.5:3b',
    name: 'Qwen 2.5 3B',
    sizeGB: 1.9,
    minRamGB: 6,
    tier: 'fast',
    badge: '極速輕量',
    summary: '下載快、反應快，中英文法批改與造句都很順，輕薄筆電首選。',
    strengths: ['繁體中文自然', '低記憶體需求', '啟動秒回應']
  },
  {
    id: 'gemma3:4b',
    name: 'Gemma 3 4B',
    sizeGB: 3.3,
    minRamGB: 8,
    tier: 'balanced',
    badge: '語感自然',
    summary: 'Google 新世代輕量模型，英文句型自然度高、解釋清楚。',
    strengths: ['道地英文表達', '平衡速度與品質']
  },
  {
    id: 'qwen2.5:7b',
    name: 'Qwen 2.5 7B',
    sizeGB: 4.7,
    minRamGB: 12,
    tier: 'recommended',
    badge: '全能推薦',
    summary: '文法抓錯精準、繁中解析最完整，16GB 記憶體機器的黃金標準。',
    strengths: ['高準確度文法診斷', '繁中解說最清楚', 'JSON 輸出最穩定']
  },
  {
    id: 'llama3.2:3b',
    name: 'Llama 3.2 3B',
    sizeGB: 2.0,
    minRamGB: 6,
    tier: 'fast',
    badge: '英文輕快',
    summary: 'Meta 輕量級模型，英文句型代換流暢、體積小巧。',
    strengths: ['英文流暢', '體積僅 2GB']
  },
  {
    id: 'qwen2.5:14b',
    name: 'Qwen 2.5 14B',
    sizeGB: 9.0,
    minRamGB: 20,
    tier: 'pro',
    badge: '進階精準',
    summary: '進階級語法分析與高難度句型轉換，適合大記憶體或獨顯裝置。',
    strengths: ['深度語法講解', '複雜句型轉換']
  }
];

let activePull = null; // { model, abortController, startedAt, status, completed, total, percent }
let activeInstall = null; // { running, startedAt }

function execFileAsync(bin, args, timeoutMs = 4000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        resolve({ ok: false, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err.message });
      } else {
        resolve({ ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    });
  });
}

function findOllamaBinary() {
  const candidates = [];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    if (localAppData) {
      candidates.push(path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe'));
    }
    candidates.push(path.join(programFiles, 'Ollama', 'ollama.exe'));
  } else if (process.platform === 'darwin') {
    candidates.push('/usr/local/bin/ollama', '/opt/homebrew/bin/ollama', '/Applications/Ollama.app/Contents/Resources/ollama');
  } else {
    candidates.push('/usr/local/bin/ollama', '/usr/bin/ollama');
  }

  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return 'ollama';
}

async function detectOllamaCli() {
  const bin = findOllamaBinary();
  const res = await execFileAsync(bin, ['--version'], 4000);
  if (res.ok) {
    const match = (res.stdout + ' ' + res.stderr).match(/(\d+\.\d+\.\d+)/);
    return { installed: true, path: bin, version: match ? match[1] : res.stdout.trim() };
  }
  return { installed: false, path: null, version: null };
}

async function detectGpu() {
  const res = await execFileAsync(
    'nvidia-smi',
    ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
    2500
  );
  if (!res.ok || !res.stdout.trim()) return null;
  const firstLine = res.stdout.trim().split(/\r?\n/)[0];
  const [name, vramMb] = firstLine.split(',').map((s) => s.trim());
  const vramGB = vramMb ? Math.round((Number(vramMb) / 1024) * 10) / 10 : null;
  return { vendor: 'NVIDIA', name: name || 'NVIDIA GPU', vramGB };
}

async function detectHardware() {
  const totalRamGB = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
  const freeRamGB = Math.round((os.freemem() / (1024 ** 3)) * 10) / 10;
  const cpuCores = os.cpus()?.length || 4;
  const gpu = await detectGpu();

  let recommendedModelId = 'qwen2.5:3b';
  if ((gpu && gpu.vramGB >= 10) || totalRamGB >= 24) {
    recommendedModelId = 'qwen2.5:7b';
  } else if (totalRamGB >= 14) {
    recommendedModelId = 'qwen2.5:7b';
  } else if (totalRamGB >= 9) {
    recommendedModelId = 'gemma3:4b';
  }

  return {
    platform: process.platform,
    arch: process.arch,
    cpuCores,
    totalRamGB,
    freeRamGB,
    gpu,
    recommendedModelId
  };
}

async function detectInstallerCapability() {
  if (process.platform === 'win32') {
    const winget = await execFileAsync('winget', ['--version'], 3000);
    return {
      canAutoInstall: winget.ok,
      method: winget.ok ? 'winget' : 'manual',
      downloadUrl: 'https://ollama.com/download/windows'
    };
  }
  if (process.platform === 'darwin') {
    const brew = await execFileAsync('brew', ['--version'], 3000);
    return {
      canAutoInstall: brew.ok,
      method: brew.ok ? 'homebrew' : 'manual',
      downloadUrl: 'https://ollama.com/download/mac'
    };
  }
  return {
    canAutoInstall: false,
    method: 'manual',
    downloadUrl: 'https://ollama.com/download/linux'
  };
}

async function fetchOllamaTags(host = DEFAULT_OLLAMA_HOST, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${host}/api/tags`, { signal: controller.signal });
    if (!res.ok) return { running: false, models: [], error: `HTTP ${res.status}` };
    const data = await res.json();
    const models = (data.models || []).map((m) => ({
      name: m.name,
      size: m.size || 0,
      sizeGB: Math.round(((m.size || 0) / 1e9) * 10) / 10,
      modifiedAt: m.modified_at || null,
      parameterSize: m.details?.parameter_size || '',
      quantization: m.details?.quantization_level || '',
      family: m.details?.family || ''
    }));
    return { running: true, models };
  } catch (err) {
    return { running: false, models: [], error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

async function startOllamaService(host = DEFAULT_OLLAMA_HOST) {
  const already = await fetchOllamaTags(host, 1500);
  if (already.running) {
    return { ok: true, alreadyRunning: true, models: already.models };
  }

  const cli = await detectOllamaCli();
  if (!cli.installed) {
    return { ok: false, error: '尚未安裝 Ollama，請先一鍵安裝或下載安裝檔。' };
  }

  try {
    const child = spawn(cli.path, ['serve'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.unref();
  } catch (err) {
    return { ok: false, error: `無法啟動 Ollama 服務：${err.message}` };
  }

  // Wait up to 12 seconds for service to respond
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 600));
    const check = await fetchOllamaTags(host, 1500);
    if (check.running) {
      return { ok: true, alreadyRunning: false, models: check.models };
    }
  }
  return { ok: false, error: '已嘗試啟動 Ollama，但 12 秒內未回應，請確認系統列或手動開啟 Ollama。' };
}

function enrichCatalog(installedModels, hardware) {
  const installedSet = new Set(installedModels.map((m) => m.name.toLowerCase()));
  return MODEL_CATALOG.map((item) => {
    const idLower = item.id.toLowerCase();
    const isInstalled =
      installedSet.has(idLower) ||
      installedSet.has(`${idLower}:latest`) ||
      installedModels.some((m) => m.name.toLowerCase() === idLower);

    let fit = 'good';
    let fitLabel = '適合本機';
    if (item.id === hardware.recommendedModelId) {
      fit = 'best';
      fitLabel = '最推薦本機';
    } else if (hardware.totalRamGB < item.minRamGB) {
      fit = 'heavy';
      fitLabel = `建議 ${item.minRamGB}GB+ RAM`;
    }

    return {
      ...item,
      installed: isInstalled,
      fit,
      fitLabel
    };
  });
}

async function getFullStatus(host = DEFAULT_OLLAMA_HOST) {
  const [cli, service, hardware, installer] = await Promise.all([
    detectOllamaCli(),
    fetchOllamaTags(host, 2000),
    detectHardware(),
    detectInstallerCapability()
  ]);

  const catalog = enrichCatalog(service.models, hardware);

  return {
    host,
    ollama: {
      installed: cli.installed || service.running,
      version: cli.version,
      running: service.running,
      models: service.models
    },
    hardware,
    installer,
    catalog,
    activePull: activePull
      ? {
          model: activePull.model,
          status: activePull.status,
          completed: activePull.completed,
          total: activePull.total,
          percent: activePull.percent
        }
      : null,
    ready: service.running && service.models.length > 0
  };
}

function translatePullStatus(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('pulling manifest')) return '正在取得模型資訊…';
  if (s.includes('pulling')) return '正在下載模型檔案…';
  if (s.includes('verifying sha256')) return '正在驗證檔案完整性…';
  if (s.includes('writing manifest')) return '正在寫入本機模型索引…';
  if (s.includes('removing any unused')) return '正在清理暫存層…';
  if (s === 'success') return '模型部署完成！';
  return raw || '處理中…';
}

async function pullModelStream(modelName, host = DEFAULT_OLLAMA_HOST, onProgress) {
  const cleanName = String(modelName || '').trim();
  if (!cleanName) throw new Error('請輸入模型名稱');
  if (activePull) {
    throw new Error(`目前正在下載 ${activePull.model}，請先完成或取消。`);
  }

  // Ensure Ollama is running before pulling
  const started = await startOllamaService(host);
  if (!started.ok) {
    throw new Error(started.error || '無法連線到 Ollama 服務');
  }

  const abortController = new AbortController();
  activePull = {
    model: cleanName,
    abortController,
    startedAt: Date.now(),
    status: '正在連線到 Ollama 模型庫…',
    completed: 0,
    total: 0,
    percent: 0
  };

  let lastBytes = 0;
  let lastTime = Date.now();
  let speedMbps = 0;

  try {
    const res = await fetch(`${host}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cleanName, stream: true }),
      signal: abortController.signal
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`下載失敗 (HTTP ${res.status}): ${errText || '請檢查模型名稱是否正確'}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let evt;
        try {
          evt = JSON.parse(trimmed);
        } catch (_) {
          continue;
        }
        if (evt.error) {
          throw new Error(evt.error);
        }

        const total = Number(evt.total) || activePull.total || 0;
        const completed = Number(evt.completed) || 0;
        let percent = activePull.percent;
        if (total > 0 && completed >= 0) {
          percent = Math.min(100, Math.round((completed / total) * 100));
          const now = Date.now();
          const dt = (now - lastTime) / 1000;
          if (dt >= 0.4) {
            const deltaBytes = Math.max(0, completed - lastBytes);
            speedMbps = Math.round((deltaBytes / (1024 * 1024) / dt) * 10) / 10;
            lastBytes = completed;
            lastTime = now;
          }
        }
        if (evt.status === 'success') {
          percent = 100;
        }

        activePull.status = translatePullStatus(evt.status);
        activePull.total = total;
        activePull.completed = completed;
        activePull.percent = percent;

        if (onProgress) {
          onProgress({
            model: cleanName,
            rawStatus: evt.status,
            status: activePull.status,
            completed,
            total,
            percent,
            speedMbps
          });
        }
      }
    }

    return { ok: true, model: cleanName };
  } catch (err) {
    if (err.name === 'AbortError') {
      return { ok: false, cancelled: true, error: '已取消下載' };
    }
    throw err;
  } finally {
    activePull = null;
  }
}

function cancelActivePull() {
  if (!activePull) return { ok: false, message: '目前沒有進行中的下載任務' };
  const model = activePull.model;
  activePull.abortController.abort();
  activePull = null;
  return { ok: true, model };
}

async function deleteModel(modelName, host = DEFAULT_OLLAMA_HOST) {
  const res = await fetch(`${host}/api/delete`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: modelName })
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`刪除失敗 (HTTP ${res.status}): ${errText}`);
  }
  return { ok: true };
}

async function testModel(modelName, host = DEFAULT_OLLAMA_HOST) {
  const t0 = Date.now();
  const res = await fetch(`${host}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: modelName,
      prompt: 'Reply with ONLY the word: READY',
      stream: false,
      options: { num_predict: 10, temperature: 0 }
    })
  });
  if (!res.ok) {
    throw new Error(`測試失敗 (HTTP ${res.status})`);
  }
  const data = await res.json();
  return {
    ok: true,
    latencyMs: Date.now() - t0,
    sample: String(data.response || '').trim()
  };
}

function installOllamaStream(onLog) {
  return new Promise((resolve, reject) => {
    if (activeInstall?.running) {
      return reject(new Error('Ollama 安裝程序已在進行中'));
    }

    let cmd;
    let args;
    if (process.platform === 'win32') {
      cmd = 'winget';
      args = [
        'install',
        '-e',
        '--id',
        'Ollama.Ollama',
        '--accept-package-agreements',
        '--accept-source-agreements'
      ];
    } else if (process.platform === 'darwin') {
      cmd = 'brew';
      args = ['install', '--cask', 'ollama'];
    } else {
      return reject(new Error('此作業系統請前往 https://ollama.com/download 手動安裝'));
    }

    activeInstall = { running: true, startedAt: Date.now() };
    if (onLog) onLog({ stage: 'starting', message: `正在執行 ${cmd} 安裝 Ollama…` });

    const child = spawn(cmd, args, { windowsHide: true });

    const handleChunk = (buf) => {
      const text = buf.toString('utf8').replace(/\r/g, '\n');
      for (const line of text.split('\n')) {
        const clean = line.trim();
        if (clean && onLog) {
          onLog({ stage: 'progress', message: clean });
        }
      }
    };

    child.stdout.on('data', handleChunk);
    child.stderr.on('data', handleChunk);

    child.on('error', (err) => {
      activeInstall = null;
      reject(new Error(`無法執行自動安裝 (${err.message})，請改用官網安裝檔。`));
    });

    child.on('close', (code) => {
      activeInstall = null;
      if (code === 0) {
        resolve({ ok: true });
      } else {
        reject(new Error(`安裝程序結束代碼 ${code}，若系統需要管理員權限，請改點擊官網下載安裝。`));
      }
    });
  });
}

const PREFERRED_DEFAULT_ORDER = [
  'qwen2.5:7b',
  'gemma3:4b',
  'qwen2.5:3b',
  'llama3.2:3b',
  'qwen2.5:14b'
];

function pickBestLocalModel(models = []) {
  if (!Array.isArray(models) || models.length === 0) return '';
  for (const preferred of PREFERRED_DEFAULT_ORDER) {
    const match = models.find(
      (m) => m.name.toLowerCase() === preferred || m.name.toLowerCase() === `${preferred}:latest`
    );
    if (match) return match.name;
  }
  // Prefer medium-sized general models (2GB - 10GB) over tiny 1B models
  const medium = models.find((m) => m.sizeGB >= 2.2 && m.sizeGB <= 10 && !m.name.toLowerCase().includes('embed'));
  if (medium) return medium.name;
  const nonEmbed = models.find((m) => !m.name.toLowerCase().includes('embed'));
  return (nonEmbed || models[0]).name;
}

module.exports = {
  DEFAULT_OLLAMA_HOST,
  MODEL_CATALOG,
  detectOllamaCli,
  detectHardware,
  fetchOllamaTags,
  startOllamaService,
  getFullStatus,
  pickBestLocalModel,
  pullModelStream,
  cancelActivePull,
  deleteModel,
  testModel,
  installOllamaStream
};
