const { DEFAULT_OLLAMA_HOST } = require('./ollama-manager');
const { VALID_ERROR_TYPES } = require('./storage');

const LEVELS = {
  Simple: {
    id: 'Simple',
    label: '基礎代換',
    shortDesc: '替換關鍵字，建立語感反射',
    promptDesc: 'Simple Substitution (keep sentence structure identical, vary vocabulary naturally)'
  },
  Morphology: {
    id: 'Morphology',
    label: '詞形文法',
    shortDesc: '練習時態、單複數與介系詞變化',
    promptDesc: 'Morphology & Grammar (vary tense, subject-verb agreement, pronouns, and prepositions)'
  },
  Transformation: {
    id: 'Transformation',
    label: '進階轉換',
    shortDesc: '疑問、否定、被動與複合句重組',
    promptDesc: 'Syntax Transformation (questions, negatives, conditionals, and clause restructuring)'
  }
};

const ERROR_TYPE_META = {
  tense: { label: '時態', hint: '過去式、現在完成式與未來式搭配' },
  word_order: { label: '語序', hint: '英文主詞、動詞、副詞與修飾語位置' },
  preposition: { label: '介系詞', hint: 'in / on / at / for / to 等搭配用法' },
  article: { label: '冠詞', hint: 'a / an / the 與不可數名詞用法' },
  vocabulary: { label: '單字用法', hint: '詞性選擇、固定搭配與精準用字' }
};

const DEFAULT_RECOMMENDATIONS = [
  { tag: '日常對話', pattern: 'I was wondering if I could [verb].', note: '禮貌請求' },
  { tag: '職場溝通', pattern: 'We need to focus on [topic] before [time].', note: '會議聚焦' },
  { tag: '生活習慣', pattern: 'I usually [activity] after work.', note: '日常作息' },
  { tag: '表達看法', pattern: 'It makes sense to [verb] when [situation].', note: '理性建議' }
];

function normalizeText(str) {
  return String(str || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeErrorType(rawType) {
  const t = String(rawType || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (t === 'none' || t === 'no_error' || t === 'correct' || t === 'ok') return 'none';
  if (VALID_ERROR_TYPES.includes(t)) return t;
  if (t.includes('tense') || t.includes('verb')) return 'tense';
  if (t.includes('order') || t.includes('syntax') || t.includes('structure')) return 'word_order';
  if (t.includes('prep')) return 'preposition';
  if (t.includes('article') || t.includes('determiner')) return 'article';
  return 'vocabulary';
}

function wordDiff(original, corrected) {
  const ow = normalizeText(original).split(/\s+/).filter(Boolean);
  const cw = normalizeText(corrected).split(/\s+/).filter(Boolean);
  const m = ow.length;
  const n = cw.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = ow[i] === cw[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const tokens = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (ow[i] === cw[j]) {
      tokens.push({ type: 'ok', word: ow[i], corrWord: cw[j] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      tokens.push({ type: 'del', word: ow[i], corrWord: '' });
      i++;
    } else {
      tokens.push({ type: 'ins', word: '', corrWord: cw[j] });
      j++;
    }
  }
  while (i < m) tokens.push({ type: 'del', word: ow[i++], corrWord: '' });
  while (j < n) tokens.push({ type: 'ins', word: '', corrWord: cw[j++] });
  return tokens;
}

function unwrapJson(result) {
  if (Array.isArray(result)) return result;
  if (result && typeof result === 'object') {
    for (const key of Object.keys(result)) {
      if (Array.isArray(result[key]) && result[key].length > 0) return result[key];
    }
    const vals = Object.values(result);
    if (vals.length > 1 && vals.every((v) => v && typeof v === 'object' && ('en' in v || 'tw' in v))) {
      return vals;
    }
    return result;
  }
  return null;
}

function extractJSON(rawText) {
  if (typeof rawText !== 'string' || !rawText) return null;
  const text = rawText
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/```(?:json)?([\s\S]*?)```/g, '$1')
    .replace(/`{1,3}json\s*/g, '')
    .replace(/`{1,3}/g, '')
    .trim();

  try {
    return unwrapJson(JSON.parse(text));
  } catch (_) {}

  const arrStart = text.indexOf('[');
  if (arrStart !== -1) {
    let depth = 0;
    let end = -1;
    for (let i = arrStart; i < text.length; i++) {
      if (text[i] === '[') depth++;
      else if (text[i] === ']') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end !== -1) {
      try {
        const parsed = JSON.parse(text.slice(arrStart, end + 1));
        if (Array.isArray(parsed)) return parsed;
      } catch (_) {}
    }
  }

  const objStart = text.indexOf('{');
  if (objStart !== -1) {
    let depth = 0;
    let end = -1;
    for (let i = objStart; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end !== -1) {
      try {
        return unwrapJson(JSON.parse(text.slice(objStart, end + 1)));
      } catch (_) {}
    }
  }
  return null;
}

async function callOllamaGenerate({ host = DEFAULT_OLLAMA_HOST, model, prompt, options = {} }) {
  if (!model) {
    throw new Error('尚未選擇本機 AI 模型，請先至「本機模型」部署或選取模型。');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90000);
  try {
    const res = await fetch(`${host}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt,
        format: 'json',
        stream: false,
        options: {
          temperature: 0.45,
          num_predict: 800,
          ...options
        }
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Ollama 回應錯誤 (HTTP ${res.status}): ${txt || '請確認模型已完整下載'}`);
    }

    const data = await res.json();
    const parsed = extractJSON(data?.response || '');
    if (!parsed) {
      throw new Error('AI 回傳格式無法解析，請再試一次或切換較穩定的模型（推薦 qwen2.5）。');
    }
    return parsed;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('模型回應逾時（超過 90 秒），建議切換較輕量的模型（如 qwen2.5:3b）。');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeDrillItems(parsed) {
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list
    .filter((item) => item && (item.en || item.sentence))
    .map((item) => ({
      en: normalizeText(item.en || item.sentence),
      tw: String(item.tw || item.translation || item.zh || '').trim()
    }))
    .filter((item) => item.en.length > 0);
}

async function analyzeSentence({ host, model, sentence }) {
  const cleanInput = normalizeText(sentence);
  if (!cleanInput) throw new Error('請先輸入英文句子');

  const prompt = `You are a friendly, precise English grammar tutor for Traditional Chinese speakers.
Analyze the following English sentence for grammar, word order, tense, preposition, article, or vocabulary errors.
Return ONLY a JSON object with these exact keys:
- "error_type": one of "tense", "word_order", "preposition", "article", "vocabulary", or "none"
- "correct_sentence": the natural, corrected English sentence using ASCII punctuation only (identical to input if no error)
- "explanation": concise, helpful explanation in Traditional Chinese (Taiwan usage, 1-2 sentences)

Input sentence: "${cleanInput}"`;

  const parsed = await callOllamaGenerate({
    host,
    model,
    prompt,
    options: { temperature: 0.2, num_predict: 450 }
  });

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('批改結果格式異常，請再試一次。');
  }

  let errorType = normalizeErrorType(parsed.error_type);
  const correctSentence = normalizeText(parsed.correct_sentence || cleanInput);

  // If the model says there's an error but didn't actually change anything, treat carefully
  if (errorType !== 'none' && correctSentence.toLowerCase() === cleanInput.toLowerCase()) {
    errorType = 'none';
  }

  return {
    original: cleanInput,
    error_type: errorType,
    error_label: errorType === 'none' ? '無錯誤' : (ERROR_TYPE_META[errorType]?.label || errorType),
    correct_sentence: correctSentence,
    explanation: String(parsed.explanation || (errorType === 'none' ? '這句英文文法自然正確！' : '已為您修正句中錯誤。')).trim(),
    diff: wordDiff(cleanInput, correctSentence)
  };
}

async function generatePatternDrills({ host, model, pattern, level = 'Simple', count = 5 }) {
  const cleanPattern = normalizeText(pattern);
  if (!cleanPattern) throw new Error('請輸入要練習的句型');
  const lvl = LEVELS[level] || LEVELS.Simple;

  const prompt = `Generate ${count} natural English FSI typing-drill sentences at "${lvl.id}" (${lvl.promptDesc}) level based on this pattern: "${cleanPattern}".
Rules:
- Keep each sentence practical, natural, and 6-15 words long.
- Use standard ASCII punctuation only (no curly quotes, no em-dashes).
- Provide accurate Traditional Chinese (Taiwan) translation for each sentence.
- Return ONLY a JSON object: {"items":[{"en":"...","tw":"..."}]}`;

  const parsed = await callOllamaGenerate({
    host,
    model,
    prompt,
    options: { temperature: 0.55, num_predict: 750 }
  });

  const items = normalizeDrillItems(parsed).slice(0, count);
  if (items.length === 0) {
    throw new Error('模型未產生有效練習句，請再試一次。');
  }
  return items;
}

async function generateRemedialDrills({ host, model, errorType, originalSentence, explanation, level = 'Simple', count = 3 }) {
  const meta = ERROR_TYPE_META[errorType] || { label: errorType, hint: 'English grammar accuracy' };
  const lvl = LEVELS[level] || LEVELS.Simple;

  const prompt = `Create ${count} focused FSI remedial English typing exercises targeting "${errorType}" (${meta.hint}) at "${lvl.id}" level.
${originalSentence ? `Learner previously struggled with: "${normalizeText(originalSentence)}".` : ''}
${explanation ? `Teaching point: ${explanation}` : ''}
Rules:
- Each sentence should reinforce correct "${errorType}" usage in realistic everyday English.
- Use standard ASCII punctuation only (no curly quotes or em-dashes).
- Include natural Traditional Chinese (Taiwan) translation.
- Return ONLY JSON: {"items":[{"en":"...","tw":"..."}]}`;

  const parsed = await callOllamaGenerate({
    host,
    model,
    prompt,
    options: { temperature: 0.45, num_predict: 600 }
  });

  const items = normalizeDrillItems(parsed).slice(0, count);
  if (items.length === 0) {
    throw new Error('補強題產生失敗，請再試一次。');
  }
  return items;
}

async function generateRecommendations({ host, model, level = 'Simple', weakestType = null }) {
  const lvl = LEVELS[level] || LEVELS.Simple;
  const focusHint = weakestType && ERROR_TYPE_META[weakestType]
    ? `Prioritize patterns that help practice "${weakestType}" (${ERROR_TYPE_META[weakestType].hint}).`
    : 'Cover useful everyday conversation and work scenarios.';

  const prompt = `Generate 4 practical English sentence patterns for FSI drill at "${lvl.id}" level.
${focusHint}
Return ONLY JSON: {"items":[{"tag":"短分類(2-4字繁中)","pattern":"English pattern with [blank]","note":"簡短說明(4-8字繁中)"}]}`;

  const parsed = await callOllamaGenerate({
    host,
    model,
    prompt,
    options: { temperature: 0.65, num_predict: 500 }
  });

  const list = Array.isArray(parsed) ? parsed : [parsed];
  const valid = list
    .filter((x) => x && x.pattern)
    .map((x) => ({
      tag: String(x.tag || '實用句型').trim(),
      pattern: normalizeText(x.pattern),
      note: String(x.note || '句型練習').trim()
    }))
    .slice(0, 4);

  return valid.length > 0 ? valid : DEFAULT_RECOMMENDATIONS;
}

async function generateSmartDrill({ host, model, level = 'Simple', weakestType = null }) {
  if (weakestType && ERROR_TYPE_META[weakestType]) {
    const items = await generateRemedialDrills({
      host,
      model,
      errorType: weakestType,
      level,
      count: 5
    });
    return {
      mode: 'weakness',
      title: `弱點專攻：${ERROR_TYPE_META[weakestType].label}`,
      subtitle: `系統偵測到您近期在「${ERROR_TYPE_META[weakestType].label}」最常出錯，自動為您設計 5 句反射訓練。`,
      error_type: weakestType,
      items
    };
  }

  const pick = DEFAULT_RECOMMENDATIONS[Math.floor(Math.random() * DEFAULT_RECOMMENDATIONS.length)];
  const items = await generatePatternDrills({
    host,
    model,
    pattern: pick.pattern,
    level,
    count: 5
  });
  return {
    mode: 'daily',
    title: `每日一句：${pick.tag}`,
    subtitle: `${pick.note} — ${pick.pattern}`,
    error_type: null,
    items
  };
}

module.exports = {
  LEVELS,
  ERROR_TYPE_META,
  DEFAULT_RECOMMENDATIONS,
  normalizeText,
  normalizeErrorType,
  extractJSON,
  wordDiff,
  analyzeSentence,
  generatePatternDrills,
  generateRemedialDrills,
  generateRecommendations,
  generateSmartDrill
};
