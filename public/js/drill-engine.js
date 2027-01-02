import { state, $, escapeHtml, toast, calcWpm, speak, speakNow } from './state.js';
import { api } from './api.js';
import { renderAll } from './render.js';

export function getCurrentSentence() {
  return state.drill.sentences[state.drill.index] || null;
}

export function stopDrillTimer() {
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

function clearTransitionTimer() {
  if (state.drill.transitionTimer) {
    clearTimeout(state.drill.transitionTimer);
    state.drill.transitionTimer = null;
  }
  state.drill.transitioning = false;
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

export function renderDrillAudioButtons() {
  const rate = state.profile?.settings?.speechRate || 0.95;
  const autoSpeak = state.profile?.settings?.autoSpeak ?? true;
  $('btnSpeechRate').textContent = `${rate}x`;
  $('btnToggleSpeak').textContent = autoSpeak ? '開音' : '靜音';
}

export function renderDrillView() {
  const d = state.drill;
  const item = getCurrentSentence();
  if (!item) return;

  $('drillCounter').textContent = `${d.index + 1} / ${d.sentences.length}`;
  $('drillModeBadge').textContent = d.title || '反射訓練';

  const pct = Math.round(
    ((d.index + d.input.length / Math.max(1, item.en.length)) / d.sentences.length) * 100
  );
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

export function openDrillSession({ title, contextText, sentences, sourceAction }) {
  if (!Array.isArray(sentences) || sentences.length === 0) {
    toast('沒有可用的練習句子，請再試一次。', 'error');
    return;
  }

  stopDrillTimer();
  clearTransitionTimer();

  state.drill = {
    active: true,
    finished: false,
    transitioning: false,
    transitionTimer: null,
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
  $('drillWpmChip').classList.add('hidden');

  renderDrillAudioButtons();
  renderDrillView();
  setTimeout(() => {
    if (state.drill.active && !state.drill.finished) {
      speak(getCurrentSentence()?.en);
    }
  }, 120);
}

export function closeDrillSession() {
  stopDrillTimer();
  clearTransitionTimer();
  state.drill.active = false;
  state.drill.finished = false;
  if (window.speechSynthesis) window.speechSynthesis.cancel();
  $('drillScreen').classList.add('hidden');
  $('mainWorkspace').classList.remove('hidden');
  $('navTabs').classList.remove('hidden');
  renderAll();
}

async function finishDrillSession() {
  const d = state.drill;
  d.finished = true;
  d.transitioning = false;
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
    state.profile = res.profile;
  } catch (err) {
    console.error('[drill] 同步訓練完成紀錄失敗:', err);
    toast(`訓練已完成，但本機紀錄同步失敗：${err.message}`, 'error');
  }
}

export function handleDrillKeydown(e) {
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

  // Prevent rapid keystrokes during the 420ms sentence-complete transition from double-scheduling
  if (d.transitioning) {
    if (e.key === ' ' || e.key === 'Backspace') e.preventDefault();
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
    d.transitioning = true;
    const elapsed = stopDrillTimer();
    const wpm = calcWpm(target, elapsed);
    if (wpm) {
      d.wpmHistory.push(wpm);
      $('drillWpmChip').textContent = `${wpm} wpm`;
      $('drillWpmChip').classList.remove('hidden');
    }
    speak(target);

    d.transitionTimer = setTimeout(() => {
      d.transitionTimer = null;
      if (!state.drill.active) return;
      if (d.index < d.sentences.length - 1) {
        d.index += 1;
        d.input = '';
        d.mistakesThisSentence = 0;
        d.transitioning = false;
        renderDrillView();
        setTimeout(() => {
          if (state.drill.active && !state.drill.finished) {
            speak(getCurrentSentence()?.en);
          }
        }, 120);
      } else {
        finishDrillSession();
      }
    }, 420);
  }
}
