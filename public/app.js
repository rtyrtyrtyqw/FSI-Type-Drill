(() => {
  'use strict';

  const ERROR_LABELS = {
    tense: '時態',
    word_order: '語序',
    preposition: '介系詞',
    article: '冠詞',
    vocabulary: '單字用法'
  };

  const DEFAULT_RECS = [
    { tag: '日常對話', pattern: 'I was wondering if I could [verb].', note: '禮貌請求' },
    { tag: '職場溝通', pattern: 'We need to focus on [topic] before [time].', note: '會議聚焦' },
    { tag: '生活習慣', pattern: 'I usually [activity] after work.', note: '日常作息' },
    { tag: '表達看法', pattern: 'It makes sense to [verb] when [situation].', note: '理性建議' }
  ];

  const SPEECH_RATES = [0.8, 0.95, 1.15];

  const state = {
    activeTab: 'practice',
    system: null,
    profile: null,
    recommendations: [...DEFAULT_RECS],
    pulling: null,
    installing: false,
    busy: {
      smart: false,
      analyze: false,
      pattern: false,
      recs: false,
      remedial: false
    },
    freeTimer: {
      startTs: null,
      interval: null
    },
    drill: {
      active: false,
      finished: false,
      title: '',
      contextText: '',
      sourceAction: null, // function to regenerate "再練一組"
      sentences: [],
      index: 0,
      input: '',
      mistakesThisSentence: 0,
      totalMistakes: 0,
      totalTyped: 0,
      sentenceStartTs: null,
      timerInterval: null,
      wpmHistory: []
    }
  };

  const $ = (id) => document.getElementById(id);

  /* ────────────────── Helpers ────────────────── */
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    $('toastContainer').appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3400);
  }

  function showConfirm(title, message, confirmText = '確定') {
    return new Promise((resolve) => {
      $('modalTitle').textContent = title;
      $('modalMessage').textContent = message;
      $('modalConfirm').textContent = confirmText;
      $('confirmModal').classList.remove('hidden');

      const cleanup = (result) => {
        $('confirmModal').classList.add('hidden');
        $('modalCancel').onclick = null;
        $('modalConfirm').onclick = null;
        resolve(result);
      };
      $('modalCancel').onclick = () => cleanup(false);
      $('modalConfirm').onclick = () => cleanup(true);
    });
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `伺服器回應錯誤 (HTTP ${res.status})`);
    }
    return data;
  }

  function calcWpm(sentence, seconds) {
    if (!sentence || !seconds || seconds < 1) return null;
    const words = sentence.trim().split(/\s+/).filter(Boolean).length;
    return Math.round((words / seconds) * 60);
  }

  function formatBytesMB(bytes) {
    if (!bytes) return '0 MB';
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
    return `${Math.round(bytes / 1e6)} MB`;
  }

  function speak(text) {
    if (!text || !window.speechSynthesis) return;
    const autoSpeak = state.profile?.settings?.autoSpeak ?? true;
    if (!autoSpeak) return;
    speakNow(text);
  }

  function speakNow(text) {
    if (!text || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.rate = state.profile?.settings?.speechRate || 0.95;
    window.speechSynthesis.speak(u);
  }

  /* ────────────────── Legacy v1 LocalStorage Auto-Migration ────────────────── */
  async function migrateLegacyLocalStorage() {
    try {
      const migratedFlag = localStorage.getItem('fsi_v2_migrated');
      if (migratedFlag) return;
      const oldStatsRaw = localStorage.getItem('fsi_user_model');
      const oldLogRaw = localStorage.getItem('fsi_grammar_error_log');
      if (!oldStatsRaw && !oldLogRaw) {
        localStorage.setItem('fsi_v2_migrated', '1');
        return;
      }
      const payload = {};
      if (oldStatsRaw) payload.userStats = JSON.parse(oldStatsRaw);
      if (oldLogRaw) payload.grammarErrorLog = JSON.parse(oldLogRaw);

      await api('/api/profile/import', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      localStorage.setItem('fsi_v2_migrated', '1');
      toast('已自動遷移您舊版的學習弱點與錯題紀錄', 'success');
    } catch (_) {
      // Ignore migration errors silently
    }
  }

  /* ────────────────── Data Loading ────────────────── */
  async function refreshAll() {
    try {
      const [system, profile] = await Promise.all([
        api('/api/system/status'),
        api('/api/profile')
      ]);
      state.system = system;
      state.profile = profile;
      renderAll();
    } catch (err) {
      toast(`無法連線至本機伺服器：${err.message}`, 'error');
    }
  }

  /* ────────────────── Navigation ────────────────── */
  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    ['practice', 'progress', 'models'].forEach((name) => {
      $(`tab-${name}`).classList.toggle('hidden', name !== tab);
    });
  }

  /* ────────────────── Rendering ────────────────── */
  function renderAll() {
    renderTopStatus();
    renderSetupGate();
    renderPracticeTab();
    renderProgressTab();
    renderModelsTab();
  }

  function renderTopStatus() {
    const sys = state.system;
    const prof = state.profile;
    if (!sys || !prof) return;

    const dot = $('statusDot');
    const label = $('statusLabel');
    const navDot = $('navModelDot');

    dot.className = 'status-dot';
    if (state.pulling) {
      dot.classList.add('warn');
      label.textContent = `部署中 ${state.pulling.percent}%`;
      navDot.classList.remove('hidden');
    } else if (sys.ready) {
      dot.classList.add('online');
      label.textContent = sys.activeModel || sys.ollama.models[0]?.name || '已就緒';
      navDot.classList.add('hidden');
    } else if (sys.ollama.running) {
      dot.classList.add('warn');
      label.textContent = '請部署模型';
      navDot.classList.remove('hidden');
    } else if (sys.ollama.installed) {
      dot.classList.add('warn');
      label.textContent = 'Ollama 未啟動';
      navDot.classList.remove('hidden');
    } else {
      dot.classList.add('offline');
      label.textContent = '尚未安裝 Ollama';
      navDot.classList.remove('hidden');
    }

    const errCount = prof.grammarErrorLog?.length || 0;
    const badge = $('navErrorCount');
    badge.textContent = errCount;
    badge.classList.toggle('hidden', errCount === 0);
  }

  function renderSetupGate() {
    const sys = state.system;
    if (!sys) return;

    const needsSetup = !sys.ready;
    $('setupGate').classList.toggle('hidden', !needsSetup || state.activeTab === 'models');
    if (!needsSetup) return;

    // Step 1: Ollama installed?
    const s1 = $('stepInstall');
    const installed = sys.ollama.installed;
    s1.classList.toggle('done', installed);
    $('stepInstallIcon').textContent = installed ? '✓' : '1';
    $('stepInstallDesc').textContent = installed
      ? `已偵測到本機 Ollama ${sys.ollama.version ? `v${sys.ollama.version}` : ''}`
      : '您的電腦尚未安裝 Ollama，點下方按鈕可一鍵自動安裝，或前往官網下載。';
    $('stepInstallActions').classList.toggle('hidden', installed);
    $('btnAutoInstallOllama').classList.toggle('hidden', !sys.installer?.canAutoInstall);
    if (sys.installer?.downloadUrl) {
      $('linkDownloadOllama').href = sys.installer.downloadUrl;
    }

    // Step 2: Ollama service running?
    const s2 = $('stepService');
    const running = sys.ollama.running;
    s2.classList.toggle('done', running);
    $('stepServiceIcon').textContent = running ? '✓' : '2';
    $('stepServiceDesc').textContent = running
      ? '本機 AI 引擎運行中 (127.0.0.1:11434)'
      : installed
        ? 'Ollama 已安裝但尚未啟動，點一下立即於背景喚醒。'
        : '請先完成步驟 1。';
    $('stepServiceActions').classList.toggle('hidden', !installed || running);

    // Step 3: Deploy first model
    const s3 = $('stepModel');
    const hasModel = sys.ollama.models.length > 0;
    s3.classList.toggle('done', hasModel);
    $('stepModelIcon').textContent = hasModel ? '✓' : '3';

    const grid = $('gateModelGrid');
    const pullBox = $('gatePullBox');

    if (running && !hasModel) {
      grid.classList.toggle('hidden', Boolean(state.pulling));
      const picks = sys.catalog.slice(0, 3);
      grid.innerHTML = picks
        .map((m) => `
          <div class="catalog-card ${m.fit === 'best' ? 'best' : ''}">
            <div>
              <div class="catalog-badges">
                <span class="pill-tag ${m.fit === 'best' ? 'pill-blue' : 'pill-amber'}">${escapeHtml(m.fitLabel)}</span>
                <span class="catalog-size">${m.sizeGB} GB</span>
              </div>
              <div class="catalog-title">${escapeHtml(m.name)}</div>
              <div class="catalog-id">${escapeHtml(m.id)}</div>
              <p class="catalog-summary">${escapeHtml(m.summary)}</p>
            </div>
            <button class="btn btn-primary btn-sm" data-pull-model="${escapeHtml(m.id)}">一鍵部署</button>
          </div>
        `)
        .join('');
    } else {
      grid.classList.add('hidden');
    }

    if (state.pulling) {
      pullBox.classList.remove('hidden');
      pullBox.innerHTML = renderPullProgressHtml(state.pulling);
    } else {
      pullBox.classList.add('hidden');
    }
  }

  function renderPullProgressHtml(p) {
    const sizeText = p.total > 0
      ? `${formatBytesMB(p.completed)} / ${formatBytesMB(p.total)}`
      : '準備中…';
    const speedText = p.speedMbps > 0 ? `${p.speedMbps} MB/s` : '';
    return `
      <div class="pull-top">
        <div>
          <strong>正在部署模型：<code>${escapeHtml(p.model)}</code></strong>
          <div class="card-sub">${escapeHtml(p.status || '下載中…')}</div>
        </div>
        <button class="btn btn-danger-ghost btn-sm" data-cancel-pull="1">取消下載</button>
      </div>
      <div class="pull-bar"><div class="pull-bar-fill" style="width:${p.percent || 0}%"></div></div>
      <div class="pull-meta">
        <span>${p.percent || 0}%</span>
        <span>${sizeText} ${speedText ? `· ${speedText}` : ''}</span>
      </div>
    `;
  }

  function renderPracticeTab() {
    const sys = state.system;
    const prof = state.profile;
    if (!sys || !prof) return;

    const ready = sys.ready && !state.pulling;

    // Level segmented pills
    const level = prof.settings.level || 'Simple';
    document.querySelectorAll('#levelSelector .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.level === level);
    });

    // Adaptive Smart Hero copy
    const weakest = prof.weakestType;
    if (weakest && ERROR_LABELS[weakest]) {
      $('heroKicker').textContent = '智慧弱點閉環';
      $('heroTitle').textContent = `一鍵專攻弱點：${ERROR_LABELS[weakest]}強化（5 句）`;
      $('heroDesc').textContent = `根據您的歷史紀錄，「${ERROR_LABELS[weakest]}」最容易出錯，點一下立刻開練專屬反射句。`;
    } else {
      $('heroKicker').textContent = '今日推薦訓練';
      $('heroTitle').textContent = '一鍵開始英文語感反射練習';
      $('heroDesc').textContent = '免設定、零門檻：系統自動出 5 句實用英文，邊聽發音邊跟打建立語感。';
    }

    $('btnSmartStart').disabled = !ready || state.busy.smart;
    $('btnSmartStartLabel').innerHTML = state.busy.smart
      ? '<span class="spinner"></span> 正在出題…'
      : '立即開始練習';

    $('btnAnalyze').disabled = !ready || state.busy.analyze || !$('freeInput').value.trim();
    $('btnAnalyzeLabel').innerHTML = state.busy.analyze
      ? '<span class="spinner"></span> 批改中…'
      : '送出批改';

    $('btnStartPattern').disabled = !ready || state.busy.pattern || !$('patternInput').value.trim();
    $('btnStartPatternLabel').innerHTML = state.busy.pattern
      ? '<span class="spinner"></span> 產生中…'
      : '開練 5 句';

    $('btnRefreshRecs').disabled = !ready || state.busy.recs;
    $('btnRefreshRecs').textContent = state.busy.recs ? '更新中…' : '換一批';

    // Recommendations
    $('recList').innerHTML = state.recommendations
      .map((rec, i) => `
        <div class="rec-item" data-rec-idx="${i}">
          <div>
            <div class="rec-meta">
              <span class="rec-tag">${escapeHtml(rec.tag)}</span>
              <span class="rec-note">${escapeHtml(rec.note)}</span>
            </div>
            <div class="rec-pattern">${escapeHtml(rec.pattern)}</div>
          </div>
          <button class="btn btn-ghost btn-sm" data-quick-pattern="${i}" ${!ready ? 'disabled' : ''}>練這句</button>
        </div>
      `)
      .join('');
  }

  function renderProgressTab() {
    const prof = state.profile;
    const sys = state.system;
    if (!prof || !sys) return;

    $('kpiSessions').textContent = prof.sessionsCompleted || 0;
    $('kpiSentences').textContent = prof.totalSentencesDrilled || 0;
    $('kpiStreak').textContent = prof.streakDays || 0;
    $('kpiErrors').textContent = prof.grammarErrorLog?.length || 0;

    // 5 Weakness Cards
    const ready = sys.ready && !state.pulling;
    $('weaknessGrid').innerHTML = Object.entries(ERROR_LABELS)
      .map(([key, label]) => {
        const s = prof.userStats[key] || { attempts: 0, errors: 0 };
        const rate = s.attempts > 0 ? Math.round((s.errors / s.attempts) * 100) : 0;
        const levelClass = rate > 40 ? 'high' : rate > 15 ? 'mid' : 'low';
        const barColor = rate > 40 ? '#ef4444' : rate > 15 ? '#f59e0b' : '#10b981';
        return `
          <div class="weak-card">
            <div class="weak-top">
              <span class="weak-name">${label}</span>
              <span class="weak-rate ${levelClass}">${rate}%</span>
            </div>
            <div class="weak-bar">
              <div class="weak-bar-fill" style="width:${rate}%;background:${barColor}"></div>
            </div>
            <div class="weak-meta">錯誤 ${s.errors} / 總計 ${s.attempts}</div>
            <button class="btn btn-ghost btn-sm" data-drill-weakness="${key}" ${!ready ? 'disabled' : ''}>
              專攻 3 題
            </button>
          </div>
        `;
      })
      .join('');

    // Error Review List
    const filter = $('errorFilterSelect').value;
    const logs = [...(prof.grammarErrorLog || [])].reverse().filter((e) => {
      if (filter === 'all') return true;
      return e.errorType === filter;
    });

    const container = $('errorLogContainer');
    if (logs.length === 0) {
      container.innerHTML = `<div class="empty-state">目前沒有符合條件的錯題紀錄。在首頁寫句英文讓 AI 批改，錯誤會自動整理在這裡。</div>`;
      return;
    }

    container.innerHTML = logs
      .map((entry) => `
        <div class="error-item">
          <div class="error-item-head">
            <div class="error-item-meta">
              <span class="pill-tag pill-amber">${escapeHtml(ERROR_LABELS[entry.errorType] || entry.errorType)}</span>
              <span>${escapeHtml(entry.time || '')}</span>
              ${entry.durationSec != null ? `<span>${entry.durationSec}s${entry.wpm ? ` · ${entry.wpm} wpm` : ''}</span>` : ''}
            </div>
            <button class="btn btn-ghost btn-sm" data-remedial-entry="${entry.id}" ${!ready ? 'disabled' : ''}>再練 3 題</button>
          </div>
          ${renderDiffHtml(entry.diff, entry.original, entry.corrected)}
          <div class="card-sub">${escapeHtml(entry.explanation || '')}</div>
        </div>
      `)
      .join('');
  }

  function renderDiffHtml(diff, original, corrected) {
    if (!Array.isArray(diff) || diff.length === 0) {
      return `
        <div class="diff-panel">
          <div class="diff-line"><span class="diff-prefix">原</span><span class="word-del">${escapeHtml(original)}</span></div>
          <div class="diff-line"><span class="diff-prefix">正</span><span class="word-ins">${escapeHtml(corrected)}</span></div>
        </div>
      `;
    }
    const origHtml = diff
      .filter((t) => t.type !== 'ins')
      .map((t) => `<span class="${t.type === 'del' ? 'word-del' : 'word-ok'}">${escapeHtml(t.word)}</span>`)
      .join('');
    const corrHtml = diff
      .filter((t) => t.type !== 'del')
      .map((t) => `<span class="${t.type === 'ins' ? 'word-ins' : 'word-ok'}">${escapeHtml(t.corrWord || t.word)}</span>`)
      .join('');
    return `
      <div class="diff-panel">
        <div class="diff-line"><span class="diff-prefix">原</span>${origHtml}</div>
        <div class="diff-line"><span class="diff-prefix">正</span>${corrHtml}</div>
      </div>
    `;
  }

  function renderModelsTab() {
    const sys = state.system;
    if (!sys) return;

    const dot = $('engineDot');
    dot.className = 'status-dot lg';
    if (sys.ollama.running) {
      dot.classList.add('online');
      $('engineTitle').textContent = `Ollama 引擎運行中${sys.ollama.version ? ` (v${sys.ollama.version})` : ''}`;
    } else if (sys.ollama.installed) {
      dot.classList.add('warn');
      $('engineTitle').textContent = 'Ollama 已安裝，尚未啟動';
    } else {
      dot.classList.add('offline');
      $('engineTitle').textContent = '本機尚未安裝 Ollama';
    }

    const hw = sys.hardware;
    const gpuText = hw.gpu ? ` · GPU：${hw.gpu.name} (${hw.gpu.vramGB}GB VRAM)` : ' · 使用 CPU 運算';
    $('hardwareSummary').textContent =
      `本機規格：${hw.cpuCores} 核心 · ${hw.totalRamGB} GB RAM${gpuText} · 建議模型：${hw.recommendedModelId}`;

    $('btnEngineInstall').classList.toggle('hidden', sys.ollama.installed || !sys.installer?.canAutoInstall);
    $('btnEngineStart').classList.toggle('hidden', !sys.ollama.installed || sys.ollama.running);
    $('btnTestModel').disabled = !sys.ready || Boolean(state.pulling);

    // Pull banner
    const banner = $('modelsPullBanner');
    if (state.pulling) {
      banner.classList.remove('hidden');
      banner.innerHTML = renderPullProgressHtml(state.pulling);
    } else {
      banner.classList.add('hidden');
    }

    // Installed local models
    const installedList = $('installedModelsList');
    if (!sys.ollama.running) {
      installedList.innerHTML = `<div class="empty-state">請先啟動本機 Ollama 引擎，即可查看或部署模型。</div>`;
    } else if (sys.ollama.models.length === 0) {
      installedList.innerHTML = `<div class="empty-state">尚未部署任何模型，請從下方挑選一個推薦模型點「一鍵部署」。</div>`;
    } else {
      installedList.innerHTML = sys.ollama.models
        .map((m) => {
          const isActive = m.name === sys.activeModel;
          const details = [
            m.sizeGB ? `${m.sizeGB} GB` : null,
            m.parameterSize || null,
            m.quantization || null
          ].filter(Boolean).join(' · ');
          return `
            <div class="installed-row ${isActive ? 'active' : ''}">
              <div>
                <div class="model-name">${escapeHtml(m.name)}</div>
                <div class="model-specs">${escapeHtml(details || '本機模型')}</div>
              </div>
              <div class="engine-actions">
                ${isActive
                  ? '<span class="pill-tag pill-green">目前使用中</span>'
                  : `<button class="btn btn-primary btn-sm" data-select-model="${escapeHtml(m.name)}">切換使用</button>`
                }
                <button class="btn btn-danger-ghost btn-sm" data-delete-model="${escapeHtml(m.name)}">移除</button>
              </div>
            </div>
          `;
        })
        .join('');
    }

    // Catalog grid
    const disablePull = !sys.ollama.installed || Boolean(state.pulling);
    $('catalogGrid').innerHTML = sys.catalog
      .map((m) => {
        const badgeCls = m.fit === 'best' ? 'pill-blue' : m.fit === 'heavy' ? 'pill-amber' : 'pill-green';
        return `
          <div class="catalog-card ${m.fit === 'best' ? 'best' : ''}">
            <div>
              <div class="catalog-badges">
                <span class="pill-tag ${badgeCls}">${escapeHtml(m.fitLabel)}</span>
                <span class="pill-tag pill-blue">${escapeHtml(m.badge)}</span>
              </div>
              <div class="catalog-title">${escapeHtml(m.name)}</div>
              <div class="catalog-id">${escapeHtml(m.id)}</div>
              <p class="catalog-summary">${escapeHtml(m.summary)}</p>
            </div>
            <div class="catalog-footer">
              <span class="catalog-size">約 ${m.sizeGB} GB</span>
              ${m.installed
                ? `<button class="btn btn-ghost btn-sm" data-select-model="${escapeHtml(m.id)}">已部署 · 使用</button>`
                : `<button class="btn btn-primary btn-sm" data-pull-model="${escapeHtml(m.id)}" ${disablePull ? 'disabled' : ''}>一鍵部署</button>`
              }
            </div>
          </div>
        `;
      })
      .join('');

    $('btnCustomPull').disabled = disablePull;
  }

  /* ────────────────── SSE Streaming Actions (Pull & Install) ────────────────── */
  async function consumeSsePost(url, body, handlers) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() || '';

      for (const block of blocks) {
        let eventName = 'message';
        let dataLine = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        try {
          const parsed = JSON.parse(dataLine);
          handlers[eventName]?.(parsed);
        } catch (_) {}
      }
    }
  }

  async function pullModel(modelName) {
    const clean = String(modelName || '').trim();
    if (!clean) {
      toast('請輸入要部署的 Ollama 模型名稱', 'error');
      return;
    }
    if (state.pulling) {
      toast('目前已有模型正在下載中', 'error');
      return;
    }

    state.pulling = {
      model: clean,
      status: '準備連線至 Ollama 模型庫…',
      completed: 0,
      total: 0,
      percent: 0,
      speedMbps: 0
    };
    renderAll();

    try {
      await consumeSsePost('/api/ollama/pull', { model: clean }, {
        progress: (p) => {
          state.pulling = p;
          renderTopStatus();
          if (!$('gatePullBox').classList.contains('hidden')) {
            $('gatePullBox').innerHTML = renderPullProgressHtml(p);
          }
          if (!$('modelsPullBanner').classList.contains('hidden')) {
            $('modelsPullBanner').innerHTML = renderPullProgressHtml(p);
          }
        },
        done: async (payload) => {
          state.pulling = null;
          toast(`模型 ${payload.model} 部署完成，已自動切換啟用！`, 'success');
          await refreshAll();
        },
        cancelled: async () => {
          state.pulling = null;
          toast('已取消模型下載');
          await refreshAll();
        },
        error: async (err) => {
          state.pulling = null;
          toast(`部署失敗：${err.error}`, 'error');
          await refreshAll();
        }
      });
    } catch (err) {
      state.pulling = null;
      toast(`部署失敗：${err.message}`, 'error');
      await refreshAll();
    }
  }

  async function cancelPull() {
    try {
      await api('/api/ollama/pull/cancel', { method: 'POST' });
    } catch (_) {}
  }

  async function startOllamaEngine() {
    toast('正在啟動本機 Ollama 引擎…');
    try {
      const res = await api('/api/ollama/start', { method: 'POST' });
      toast(res.alreadyRunning ? 'Ollama 引擎已在運行中' : 'Ollama 引擎已啟動！', 'success');
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function installOllamaAuto() {
    if (state.installing) return;
    state.installing = true;
    const logBox = $('installLogBox');
    logBox.classList.remove('hidden');
    logBox.textContent = '正在呼叫系統安裝工具安裝 Ollama，請稍候…\n';
    $('btnAutoInstallOllama').disabled = true;
    $('btnEngineInstall').disabled = true;

    try {
      await consumeSsePost('/api/ollama/install', {}, {
        log: (item) => {
          logBox.textContent += `${item.message}\n`;
          logBox.scrollTop = logBox.scrollHeight;
        },
        done: async () => {
          state.installing = false;
          toast('Ollama 安裝並啟動完成！現在請一鍵部署模型。', 'success');
          await refreshAll();
        },
        error: async (err) => {
          state.installing = false;
          logBox.textContent += `\n[提示] ${err.error}\n`;
          toast(err.error, 'error');
          await refreshAll();
        }
      });
    } catch (err) {
      state.installing = false;
      toast(err.message, 'error');
    } finally {
      $('btnAutoInstallOllama').disabled = false;
      $('btnEngineInstall').disabled = false;
    }
  }

  async function selectModel(modelName) {
    const exact = state.system?.ollama?.models.find(
      (m) => m.name === modelName || m.name === `${modelName}:latest`
    );
    const chosen = exact ? exact.name : modelName;
    try {
      await api('/api/profile/settings', {
        method: 'PATCH',
        body: JSON.stringify({ activeModel: chosen })
      });
      toast(`已切換使用模型：${chosen}`, 'success');
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function deleteLocalModel(modelName) {
    const ok = await showConfirm('移除本機模型', `確定要從硬碟移除模型「${modelName}」嗎？之後需要時可隨時重新下載。`, '移除');
    if (!ok) return;
    try {
      await api(`/api/ollama/models/${encodeURIComponent(modelName)}`, { method: 'DELETE' });
      toast(`已移除模型 ${modelName}`, 'success');
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function testActiveModel() {
    const btn = $('btnTestModel');
    btn.disabled = true;
    btn.textContent = '測試中…';
    try {
      const res = await api('/api/ollama/test', { method: 'POST', body: JSON.stringify({}) });
      toast(`模型 ${res.model} 回應正常（${(res.latencyMs / 1000).toFixed(1)} 秒）`, 'success');
    } catch (err) {
      toast(`模型測試失敗：${err.message}`, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '測試目前模型';
    }
  }

  /* ────────────────── Practice Actions ────────────────── */
  function startFreeTimerIfNeeded() {
    const text = $('freeInput').value.trim();
    if (!text) {
      stopFreeTimer();
      return;
    }
    if (!state.freeTimer.startTs) {
      state.freeTimer.startTs = Date.now();
      $('freeTimerBadge').classList.remove('hidden');
      state.freeTimer.interval = setInterval(() => {
        if (!state.freeTimer.startTs) return;
        const sec = Math.floor((Date.now() - state.freeTimer.startTs) / 1000);
        const wpm = calcWpm($('freeInput').value, sec);
        $('freeTimerBadge').textContent = wpm ? `${sec}s · ${wpm} wpm` : `${sec}s`;
      }, 500);
    }
  }

  function stopFreeTimer() {
    if (state.freeTimer.interval) {
      clearInterval(state.freeTimer.interval);
      state.freeTimer.interval = null;
    }
    const sec = state.freeTimer.startTs
      ? Math.round((Date.now() - state.freeTimer.startTs) / 1000)
      : null;
    state.freeTimer.startTs = null;
    $('freeTimerBadge').classList.add('hidden');
    $('freeTimerBadge').textContent = '0s';
    return sec;
  }

  async function analyzeFreeSentence() {
    const sentence = $('freeInput').value.trim();
    if (!sentence || state.busy.analyze) return;

    const durationSec = stopFreeTimer();
    const wpm = calcWpm(sentence, durationSec);

    state.busy.analyze = true;
    renderPracticeTab();

    const box = $('analysisBox');
    box.classList.add('hidden');

    try {
      const { result, profile } = await api('/api/drill/analyze', {
        method: 'POST',
        body: JSON.stringify({ sentence, durationSec, wpm })
      });
      state.profile = profile;
      renderTopStatus();
      renderProgressTab();

      const isOk = result.error_type === 'none';
      box.className = `analysis-box ${isOk ? 'ok' : 'error'}`;
      box.innerHTML = `
        <div class="analysis-head">
          <div class="analysis-title">${isOk ? '✓ 很自然，沒有明顯文法錯誤！' : `發現「${escapeHtml(result.error_label)}」問題`}</div>
          ${!isOk ? `<button class="btn btn-primary btn-sm" id="btnStartRemedialInline">立刻練 3 題補強</button>` : ''}
        </div>
        <p class="analysis-exp">${escapeHtml(result.explanation)}</p>
        ${!isOk ? renderDiffHtml(result.diff, result.original, result.correct_sentence) : ''}
      `;
      box.classList.remove('hidden');

      if (!isOk) {
        $('btnStartRemedialInline').onclick = () =>
          launchRemedialDrill({
            errorType: result.error_type,
            originalSentence: result.original,
            explanation: result.explanation
          });
      }
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      state.busy.analyze = false;
      renderPracticeTab();
    }
  }

  async function launchSmartDrill() {
    if (state.busy.smart) return;
    state.busy.smart = true;
    renderPracticeTab();
    try {
      const plan = await api('/api/drill/smart', { method: 'POST', body: JSON.stringify({}) });
      openDrillSession({
        title: plan.title,
        contextText: plan.subtitle,
        sentences: plan.items,
        sourceAction: launchSmartDrill
      });
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      state.busy.smart = false;
      renderPracticeTab();
    }
  }

  async function launchPatternDrill(patternOverride = null) {
    const pattern = (patternOverride ?? $('patternInput').value).trim();
    if (!pattern || state.busy.pattern) return;
    $('patternInput').value = pattern;
    state.busy.pattern = true;
    renderPracticeTab();
    try {
      const { items } = await api('/api/drill/pattern', {
        method: 'POST',
        body: JSON.stringify({ pattern, count: 5 })
      });
      openDrillSession({
        title: '句型代換練習',
        contextText: `目標句型：${pattern}`,
        sentences: items,
        sourceAction: () => launchPatternDrill(pattern)
      });
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      state.busy.pattern = false;
      renderPracticeTab();
    }
  }

  async function launchRemedialDrill({ errorType, originalSentence = '', explanation = '' }) {
    if (state.busy.remedial) return;
    state.busy.remedial = true;
    toast(`正在產生「${ERROR_LABELS[errorType] || errorType}」補強題…`);
    try {
      const { items } = await api('/api/drill/remedial', {
        method: 'POST',
        body: JSON.stringify({ errorType, originalSentence, explanation, count: 3 })
      });
      openDrillSession({
        title: `弱點補強：${ERROR_LABELS[errorType] || errorType}`,
        contextText: explanation || `針對「${ERROR_LABELS[errorType] || errorType}」進行 3 句反射強化。`,
        sentences: items,
        sourceAction: () => launchRemedialDrill({ errorType, originalSentence, explanation })
      });
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      state.busy.remedial = false;
    }
  }

  async function refreshRecommendations() {
    if (state.busy.recs) return;
    state.busy.recs = true;
    renderPracticeTab();
    try {
      const { items } = await api('/api/drill/recommendations', {
        method: 'POST',
        body: JSON.stringify({})
      });
      if (Array.isArray(items) && items.length > 0) {
        state.recommendations = items;
      }
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      state.busy.recs = false;
      renderPracticeTab();
    }
  }

  /* ────────────────── Immersive Drill Engine ────────────────── */
  function openDrillSession({ title, contextText, sentences, sourceAction }) {
    if (!Array.isArray(sentences) || sentences.length === 0) {
      toast('沒有可用的練習句子，請再試一次。', 'error');
      return;
    }

    stopDrillTimer();
    state.drill = {
      active: true,
      finished: false,
      title,
      contextText: contextText || '',
      sourceAction: sourceAction || null,
      sentences,
      index: 0,
      input: '',
      mistakesThisSentence: 0,
      totalMistakes: 0,
      totalTyped: 0,
      sentenceStartTs: null,
      timerInterval: null,
      wpmHistory: []
    };

    $('mainWorkspace').classList.add('hidden');
    $('navTabs').classList.add('hidden');
    $('drillScreen').classList.remove('hidden');
    $('drillStage').classList.remove('hidden');
    $('drillSummary').classList.add('hidden');

    renderDrillAudioButtons();
    renderDrillView();
    setTimeout(() => speak(getCurrentSentence()?.en), 120);
  }

  function closeDrillSession() {
    stopDrillTimer();
    state.drill.active = false;
    state.drill.finished = false;
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    $('drillScreen').classList.add('hidden');
    $('mainWorkspace').classList.remove('hidden');
    $('navTabs').classList.remove('hidden');
    renderAll();
  }

  function getCurrentSentence() {
    return state.drill.sentences[state.drill.index] || null;
  }

  function startDrillTimer() {
    if (state.drill.sentenceStartTs) return;
    state.drill.sentenceStartTs = Date.now();
    state.drill.timerInterval = setInterval(() => {
      if (!state.drill.sentenceStartTs) return;
      const sec = Math.floor((Date.now() - state.drill.sentenceStartTs) / 1000);
      $('drillTimerChip').textContent = `${sec}s`;
    }, 400);
  }

  function stopDrillTimer() {
    if (state.drill.timerInterval) {
      clearInterval(state.drill.timerInterval);
      state.drill.timerInterval = null;
    }
    const elapsed = state.drill.sentenceStartTs
      ? Math.max(1, Math.round((Date.now() - state.drill.sentenceStartTs) / 1000))
      : null;
    state.drill.sentenceStartTs = null;
    return elapsed;
  }

  function renderDrillAudioButtons() {
    const rate = state.profile?.settings?.speechRate || 0.95;
    const autoSpeak = state.profile?.settings?.autoSpeak ?? true;
    $('btnSpeechRate').textContent = `${rate}x`;
    $('btnToggleSpeak').textContent = autoSpeak ? '開音' : '靜音';
  }

  function renderDrillView() {
    const d = state.drill;
    const item = getCurrentSentence();
    if (!item) return;

    $('drillCounter').textContent = `${d.index + 1} / ${d.sentences.length}`;
    $('drillModeBadge').textContent = d.title || '反射訓練';

    const pct = Math.round(((d.index + (d.input.length / Math.max(1, item.en.length))) / d.sentences.length) * 100);
    $('drillProgressFill').style.width = `${Math.min(100, pct)}%`;

    const mistakeChip = $('drillMistakeChip');
    mistakeChip.textContent = `本題錯誤 ${d.mistakesThisSentence}`;
    mistakeChip.classList.toggle('has-err', d.mistakesThisSentence > 0);

    if (!d.sentenceStartTs) {
      $('drillTimerChip').textContent = '0s';
    }

    const ctxBox = $('drillContextBox');
    if (d.contextText) {
      ctxBox.textContent = d.contextText;
      ctxBox.classList.remove('hidden');
    } else {
      ctxBox.classList.add('hidden');
    }

    // Character-by-character display
    const target = item.en;
    const typed = d.input;
    let html = '';
    for (let i = 0; i < target.length; i++) {
      const ch = target[i];
      const isSpace = ch === ' ';
      let cls = 'char-pending';
      if (i < typed.length) {
        cls = typed[i] === ch ? 'char-correct' : 'char-wrong';
      } else if (i === typed.length) {
        cls = 'char-active';
      }
      html += `<span class="char-box ${cls} ${isSpace ? 'char-space' : ''}">${isSpace ? '&nbsp;' : escapeHtml(ch)}</span>`;
    }
    $('drillSentence').innerHTML = html;
    $('drillTranslation').textContent = item.tw || '';
  }

  async function finishDrillSession() {
    const d = state.drill;
    d.finished = true;
    stopDrillTimer();

    const accuracy = d.totalTyped > 0
      ? Math.max(0, Math.round(((d.totalTyped - d.totalMistakes) / d.totalTyped) * 100))
      : 100;
    const avgWpm = d.wpmHistory.length > 0
      ? Math.round(d.wpmHistory.reduce((a, b) => a + b, 0) / d.wpmHistory.length)
      : 0;

    $('drillStage').classList.add('hidden');
    $('drillSummary').classList.remove('hidden');
    $('drillProgressFill').style.width = '100%';
    $('summaryTitle').textContent = d.totalMistakes === 0 ? '完美全對！語感越來越穩了' : '本輪訓練完成！';
    $('summarySub').textContent = `已完成 ${d.sentences.length} 句「${d.title}」。`;
    $('sumAccuracy').textContent = `${accuracy}%`;
    $('sumWpm').textContent = `${avgWpm}`;
    $('sumMistakes').textContent = `${d.totalMistakes}`;

    try {
      const res = await api('/api/profile/session-complete', {
        method: 'POST',
        body: JSON.stringify({ sentenceCount: d.sentences.length })
      });
      state.profile = { ...res.profile, weakestType: state.profile?.weakestType };
    } catch (_) {}
  }

  function handleDrillKeydown(e) {
    const d = state.drill;
    if (!d.active || d.finished) return;
    if (e.isComposing || e.keyCode === 229) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      closeDrillSession();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      speakNow(getCurrentSentence()?.en);
      return;
    }
    if (e.key === 'Backspace') {
      e.preventDefault();
      d.input = d.input.slice(0, -1);
      renderDrillView();
      return;
    }
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === ' ') e.preventDefault();

    const item = getCurrentSentence();
    if (!item) return;
    const target = item.en;

    if (d.input.length === 0) startDrillTimer();

    if (d.input.length < target.length) {
      const expected = target[d.input.length];
      d.input += e.key;
      d.totalTyped += 1;
      if (e.key !== expected) {
        d.mistakesThisSentence += 1;
        d.totalMistakes += 1;
      }
      renderDrillView();
    }

    if (d.input === target) {
      const elapsed = stopDrillTimer();
      const wpm = calcWpm(target, elapsed);
      if (wpm) {
        d.wpmHistory.push(wpm);
        $('drillWpmChip').textContent = `${wpm} wpm`;
        $('drillWpmChip').classList.remove('hidden');
      }
      speak(target);

      setTimeout(() => {
        if (!state.drill.active) return;
        if (d.index < d.sentences.length - 1) {
          d.index += 1;
          d.input = '';
          d.mistakesThisSentence = 0;
          renderDrillView();
          setTimeout(() => speak(getCurrentSentence()?.en), 120);
        } else {
          finishDrillSession();
        }
      }, 420);
    }
  }

  /* ────────────────── Backup / Restore ────────────────── */
  function exportProfileJson() {
    if (!state.profile) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      userStats: state.profile.userStats,
      grammarErrorLog: state.profile.grammarErrorLog
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fsi-studio-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast('已匯出本機學習備份', 'success');
  }

  async function importProfileJson(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await api('/api/profile/import', {
        method: 'POST',
        body: JSON.stringify(parsed)
      });
      state.profile = res.profile;
      renderAll();
      toast(`已成功匯入，目前共 ${res.count} 筆錯題紀錄`, 'success');
    } catch (err) {
      toast(`匯入失敗：${err.message}`, 'error');
    }
  }

  /* ────────────────── Event Wiring ────────────────── */
  function bindEvents() {
    $('brandBtn').onclick = () => {
      if (state.drill.active) closeDrillSession();
      switchTab('practice');
    };

    $('statusPill').onclick = () => {
      if (state.drill.active) closeDrillSession();
      switchTab('models');
      refreshAll();
    };

    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });

    // Level selector
    document.querySelectorAll('#levelSelector .seg-btn').forEach((btn) => {
      btn.onclick = async () => {
        const level = btn.dataset.level;
        if (!state.profile) return;
        state.profile.settings.level = level;
        renderPracticeTab();
        await api('/api/profile/settings', {
          method: 'PATCH',
          body: JSON.stringify({ level })
        }).catch(() => {});
      };
    });

    // Practice actions
    $('btnSmartStart').onclick = launchSmartDrill;
    $('btnAnalyze').onclick = analyzeFreeSentence;
    $('freeInput').addEventListener('input', () => {
      startFreeTimerIfNeeded();
      renderPracticeTab();
    });
    $('freeInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        analyzeFreeSentence();
      }
    });

    $('btnStartPattern').onclick = () => launchPatternDrill();
    $('patternInput').addEventListener('input', renderPracticeTab);
    $('patternInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        launchPatternDrill();
      }
    });
    $('btnRefreshRecs').onclick = refreshRecommendations;

    // Setup Gate & Engine buttons
    $('btnAutoInstallOllama').onclick = installOllamaAuto;
    $('btnEngineInstall').onclick = installOllamaAuto;
    $('btnRecheckAfterInstall').onclick = refreshAll;
    $('btnStartOllamaGate').onclick = startOllamaEngine;
    $('btnEngineStart').onclick = startOllamaEngine;
    $('btnRefreshStatus').onclick = async () => {
      await refreshAll();
      toast('已更新本機 Ollama 狀態');
    };
    $('btnTestModel').onclick = testActiveModel;
    $('btnCustomPull').onclick = () => {
      const val = $('customPullInput').value.trim();
      if (val) pullModel(val);
    };
    $('customPullInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const val = $('customPullInput').value.trim();
        if (val) pullModel(val);
      }
    });

    // Progress filters & backup
    $('errorFilterSelect').onchange = renderProgressTab;
    $('btnExportJson').onclick = exportProfileJson;
    $('importJsonInput').onchange = async (e) => {
      await importProfileJson(e.target.files?.[0]);
      e.target.value = '';
    };
    $('btnClearErrors').onclick = async () => {
      const ok = await showConfirm('清空錯題紀錄', '確定要清除所有錯題紀錄嗎？（弱點統計與模型設定會保留）', '清空');
      if (!ok) return;
      const res = await api('/api/profile/errors', { method: 'DELETE' });
      state.profile = { ...res.profile, weakestType: state.profile?.weakestType };
      renderAll();
      toast('已清空錯題紀錄');
    };

    // Drill screen controls
    $('btnExitDrill').onclick = closeDrillSession;
    $('btnSummaryHome').onclick = closeDrillSession;
    $('btnDrillAgain').onclick = () => {
      const fn = state.drill.sourceAction;
      closeDrillSession();
      if (fn) fn();
    };
    $('btnReplayAudio').onclick = () => speakNow(getCurrentSentence()?.en);
    $('btnToggleSpeak').onclick = async () => {
      if (!state.profile) return;
      const next = !(state.profile.settings.autoSpeak ?? true);
      state.profile.settings.autoSpeak = next;
      renderDrillAudioButtons();
      await api('/api/profile/settings', {
        method: 'PATCH',
        body: JSON.stringify({ autoSpeak: next })
      }).catch(() => {});
    };
    $('btnSpeechRate').onclick = async () => {
      if (!state.profile) return;
      const curr = state.profile.settings.speechRate || 0.95;
      const idx = SPEECH_RATES.indexOf(curr);
      const next = SPEECH_RATES[(idx + 1) % SPEECH_RATES.length];
      state.profile.settings.speechRate = next;
      renderDrillAudioButtons();
      await api('/api/profile/settings', {
        method: 'PATCH',
        body: JSON.stringify({ speechRate: next })
      }).catch(() => {});
      speakNow(getCurrentSentence()?.en);
    };

    // Event delegation for dynamic buttons
    document.body.addEventListener('click', (e) => {
      const pullBtn = e.target.closest('[data-pull-model]');
      if (pullBtn) {
        pullModel(pullBtn.dataset.pullModel);
        return;
      }
      if (e.target.closest('[data-cancel-pull]')) {
        cancelPull();
        return;
      }
      const selectBtn = e.target.closest('[data-select-model]');
      if (selectBtn) {
        selectModel(selectBtn.dataset.selectModel);
        return;
      }
      const delBtn = e.target.closest('[data-delete-model]');
      if (delBtn) {
        deleteLocalModel(delBtn.dataset.deleteModel);
        return;
      }
      const quickPat = e.target.closest('[data-quick-pattern]');
      if (quickPat) {
        e.stopPropagation();
        const item = state.recommendations[Number(quickPat.dataset.quickPattern)];
        if (item) launchPatternDrill(item.pattern);
        return;
      }
      const recCard = e.target.closest('[data-rec-idx]');
      if (recCard) {
        const item = state.recommendations[Number(recCard.dataset.recIdx)];
        if (item) {
          $('patternInput').value = item.pattern;
          renderPracticeTab();
        }
        return;
      }
      const weakBtn = e.target.closest('[data-drill-weakness]');
      if (weakBtn) {
        launchRemedialDrill({ errorType: weakBtn.dataset.drillWeakness });
        return;
      }
      const remBtn = e.target.closest('[data-remedial-entry]');
      if (remBtn) {
        const id = Number(remBtn.dataset.remedialEntry);
        const entry = state.profile?.grammarErrorLog?.find((x) => Number(x.id) === id);
        if (entry) {
          launchRemedialDrill({
            errorType: entry.errorType,
            originalSentence: entry.original,
            explanation: entry.explanation
          });
        }
      }
    });

    window.addEventListener('keydown', handleDrillKeydown);
  }

  /* ────────────────── Boot ────────────────── */
  async function init() {
    bindEvents();
    await migrateLegacyLocalStorage();
    await refreshAll();
  }

  init();
})();
