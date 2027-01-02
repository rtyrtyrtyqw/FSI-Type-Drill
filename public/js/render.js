import { ERROR_LABELS, state, $, escapeHtml, formatBytesMB } from './state.js';

export function renderPullProgressHtml(p) {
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

export function renderDiffHtml(diff, original, corrected) {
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

export function renderTopStatus() {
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

export function renderSetupGate() {
  const sys = state.system;
  if (!sys) return;

  const needsSetup = !sys.ready;
  $('setupGate').classList.toggle('hidden', !needsSetup || state.activeTab === 'models');
  if (!needsSetup) return;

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

export function renderPracticeTab() {
  const sys = state.system;
  const prof = state.profile;
  if (!sys || !prof) return;

  const ready = sys.ready && !state.pulling;

  const level = prof.settings.level || 'Simple';
  document.querySelectorAll('#levelSelector .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.level === level);
  });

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

export function renderProgressTab() {
  const prof = state.profile;
  const sys = state.system;
  if (!prof || !sys) return;

  $('kpiSessions').textContent = prof.sessionsCompleted || 0;
  $('kpiSentences').textContent = prof.totalSentencesDrilled || 0;
  $('kpiStreak').textContent = prof.streakDays || 0;
  $('kpiErrors').textContent = prof.grammarErrorLog?.length || 0;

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
          <button class="btn btn-ghost btn-sm" data-remedial-entry="${escapeHtml(String(entry.id))}" ${!ready ? 'disabled' : ''}>再練 3 題</button>
        </div>
        ${renderDiffHtml(entry.diff, entry.original, entry.corrected)}
        <div class="card-sub">${escapeHtml(entry.explanation || '')}</div>
      </div>
    `)
    .join('');
}

export function renderModelsTab() {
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

  const banner = $('modelsPullBanner');
  if (state.pulling) {
    banner.classList.remove('hidden');
    banner.innerHTML = renderPullProgressHtml(state.pulling);
  } else {
    banner.classList.add('hidden');
  }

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

export function renderAll() {
  renderTopStatus();
  renderSetupGate();
  renderPracticeTab();
  renderProgressTab();
  renderModelsTab();
}
