export const ERROR_LABELS = {
  tense: '時態',
  word_order: '語序',
  preposition: '介系詞',
  article: '冠詞',
  vocabulary: '單字用法'
};

export const DEFAULT_RECS = [
  { tag: '日常對話', pattern: 'I was wondering if I could [verb].', note: '禮貌請求' },
  { tag: '職場溝通', pattern: 'We need to focus on [topic] before [time].', note: '會議聚焦' },
  { tag: '生活習慣', pattern: 'I usually [activity] after work.', note: '日常作息' },
  { tag: '表達看法', pattern: 'It makes sense to [verb] when [situation].', note: '理性建議' }
];

export const SPEECH_RATES = [0.8, 0.95, 1.15];

export const state = {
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
    transitioning: false,
    transitionTimer: null,
    title: '',
    contextText: '',
    sourceAction: null,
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

export const $ = (id) => document.getElementById(id);

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function toast(message, type = 'info') {
  const container = $('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    el.style.transition = 'all 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, 3600);
}

export function showConfirm(title, message, confirmText = '確定') {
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

export function calcWpm(sentence, seconds) {
  if (!sentence || !seconds || seconds < 1) return null;
  const words = sentence.trim().split(/\s+/).filter(Boolean).length;
  return Math.round((words / seconds) * 60);
}

export function formatBytesMB(bytes) {
  if (!bytes) return '0 MB';
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  return `${Math.round(bytes / 1e6)} MB`;
}

export function speakNow(text) {
  if (!text || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-US';
  u.rate = state.profile?.settings?.speechRate || 0.95;
  window.speechSynthesis.speak(u);
}

export function speak(text) {
  if (!text || !window.speechSynthesis) return;
  const autoSpeak = state.profile?.settings?.autoSpeak ?? true;
  if (!autoSpeak) return;
  speakNow(text);
}
