import {
  ERROR_LABELS,
  SPEECH_RATES,
  state,
  $,
  escapeHtml,
  toast,
  showConfirm,
  calcWpm,
  speakNow
} from './state.js';
import { api, consumeSsePost } from './api.js';
import {
  renderAll,
  renderTopStatus,
  renderPracticeTab,
  renderProgressTab,
  renderDiffHtml,
  renderPullProgressHtml
} from './render.js';
import {
  openDrillSession,
  closeDrillSession,
  getCurrentSentence,
  renderDrillAudioButtons,
  handleDrillKeydown
} from './drill-engine.js';

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  ['practice', 'progress', 'models'].forEach((name) => {
    $(`tab-${name}`).classList.toggle('hidden', name !== tab);
  });
}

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
    console.error('[init] 載入狀態失敗:', err);
    toast(`無法連線至本機伺服器：${err.message}`, 'error');
  }
}

async function migrateLegacyLocalStorage() {
  try {
    if (localStorage.getItem('fsi_v2_migrated')) return;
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
  } catch (err) {
    console.error('[migration] 舊版 localStorage 資料遷移失敗:', err);
    toast(`舊版學習紀錄自動遷移失敗（${err.message}），您仍可在「學習進度」手動匯入備份。`, 'error');
  }
}

/* ────────────────── Ollama Management ────────────────── */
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
    console.error('[ollama] 模型部署失敗:', err);
    state.pulling = null;
    toast(`部署失敗：${err.message}`, 'error');
    await refreshAll();
  }
}

async function cancelPull() {
  try {
    await api('/api/ollama/pull/cancel', { method: 'POST' });
  } catch (err) {
    console.error('[ollama] 取消下載失敗:', err);
    toast(`無法取消下載：${err.message}`, 'error');
  }
}

async function startOllamaEngine() {
  toast('正在啟動本機 Ollama 引擎…');
  try {
    const res = await api('/api/ollama/start', { method: 'POST' });
    toast(res.alreadyRunning ? 'Ollama 引擎已在運行中' : 'Ollama 引擎已啟動！', 'success');
    await refreshAll();
  } catch (err) {
    console.error('[ollama] 啟動失敗:', err);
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
    console.error('[ollama] 自動安裝失敗:', err);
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
    console.error('[settings] 切換模型失敗:', err);
    toast(`切換模型失敗：${err.message}`, 'error');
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
    console.error('[ollama] 移除模型失敗:', err);
    toast(`移除模型失敗：${err.message}`, 'error');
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
    console.error('[ollama] 模型測試失敗:', err);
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
    console.error('[drill] 批改失敗:', err);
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
    console.error('[drill] 智慧出題失敗:', err);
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
    console.error('[drill] 句型出題失敗:', err);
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
    console.error('[drill] 補強題產生失敗:', err);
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
    console.error('[drill] 更新推薦句型失敗:', err);
    toast(err.message, 'error');
  } finally {
    state.busy.recs = false;
    renderPracticeTab();
  }
}

/* ────────────────── Settings Persistence (No Silent Failures) ────────────────── */
async function updateSetting(patch, onRollback) {
  try {
    const res = await api('/api/profile/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch)
    });
    if (state.profile && res.settings) {
      state.profile.settings = res.settings;
    }
    return true;
  } catch (err) {
    console.error('[settings] 儲存設定失敗:', err);
    if (onRollback) onRollback();
    toast(`設定儲存失敗：${err.message}`, 'error');
    return false;
  }
}

/* ────────────────── Backup / Restore ────────────────── */
function exportProfileJson() {
  if (!state.profile) return;
  try {
    const payload = {
      version: state.profile.version || 2,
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
  } catch (err) {
    console.error('[backup] 匯出失敗:', err);
    toast(`匯出失敗：${err.message}`, 'error');
  }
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
    console.error('[backup] 匯入失敗:', err);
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

  document.querySelectorAll('#levelSelector .seg-btn').forEach((btn) => {
    btn.onclick = async () => {
      const nextLevel = btn.dataset.level;
      if (!state.profile) return;
      const prevLevel = state.profile.settings.level;
      state.profile.settings.level = nextLevel;
      renderPracticeTab();
      await updateSetting({ level: nextLevel }, () => {
        state.profile.settings.level = prevLevel;
        renderPracticeTab();
      });
    };
  });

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

  $('errorFilterSelect').onchange = renderProgressTab;
  $('btnExportJson').onclick = exportProfileJson;
  $('importJsonInput').onchange = async (e) => {
    await importProfileJson(e.target.files?.[0]);
    e.target.value = '';
  };
  $('btnClearErrors').onclick = async () => {
    const ok = await showConfirm('清空錯題紀錄', '確定要清除所有錯題紀錄嗎？（弱點統計與模型設定會保留）', '清空');
    if (!ok) return;
    try {
      const res = await api('/api/profile/errors', { method: 'DELETE' });
      state.profile = res.profile;
      renderAll();
      toast('已清空錯題紀錄');
    } catch (err) {
      console.error('[profile] 清空錯題失敗:', err);
      toast(`清空錯題失敗：${err.message}`, 'error');
    }
  };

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
    const prev = state.profile.settings.autoSpeak ?? true;
    const next = !prev;
    state.profile.settings.autoSpeak = next;
    renderDrillAudioButtons();
    await updateSetting({ autoSpeak: next }, () => {
      state.profile.settings.autoSpeak = prev;
      renderDrillAudioButtons();
    });
  };

  $('btnSpeechRate').onclick = async () => {
    if (!state.profile) return;
    const prev = state.profile.settings.speechRate || 0.95;
    const idx = SPEECH_RATES.indexOf(prev);
    const next = SPEECH_RATES[(idx + 1) % SPEECH_RATES.length];
    state.profile.settings.speechRate = next;
    renderDrillAudioButtons();
    const ok = await updateSetting({ speechRate: next }, () => {
      state.profile.settings.speechRate = prev;
      renderDrillAudioButtons();
    });
    if (ok) speakNow(getCurrentSentence()?.en);
  };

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
      const id = String(remBtn.dataset.remedialEntry);
      const entry = state.profile?.grammarErrorLog?.find((x) => String(x.id) === id);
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

async function init() {
  bindEvents();
  await migrateLegacyLocalStorage();
  await refreshAll();
}

init();
