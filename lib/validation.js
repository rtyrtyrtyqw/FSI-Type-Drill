const { VALID_ERROR_TYPES } = require('./storage');

const VALID_LEVELS = new Set(['Simple', 'Morphology', 'Transformation']);
const MAX_TEXT_LEN = 500;
const MAX_MODEL_NAME_LEN = 128;
const MAX_IMPORT_ENTRIES = 500;

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
  }
}

function assertPlainObject(value, label = '請求資料') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError(`${label}格式必須為 JSON 物件`);
  }
  return value;
}

function validateLevel(level, { optional = false } = {}) {
  if (level === undefined || level === null || level === '') {
    if (optional) return undefined;
    throw new ValidationError('請指定練習難度（Simple / Morphology / Transformation）');
  }
  if (typeof level !== 'string' || !VALID_LEVELS.has(level)) {
    throw new ValidationError(`不支援的練習難度：${String(level)}（僅允許 Simple、Morphology、Transformation）`);
  }
  return level;
}

function validateCount(count, { min = 1, max = 15, fallback = 5 } = {}) {
  if (count === undefined || count === null || count === '') {
    return fallback;
  }
  const n = Number(count);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ValidationError(`題數必須為 ${min} 到 ${max} 之間的整數`);
  }
  return n;
}

function validateSpeechRate(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n) || n < 0.5 || n > 2.0) {
    throw new ValidationError('語速必須介於 0.5 到 2.0 之間');
  }
  return Math.round(n * 100) / 100;
}

function validateOllamaHost(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new ValidationError('Ollama 位址不可為空');
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 256) {
    throw new ValidationError('Ollama 位址長度過長');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    throw new ValidationError('Ollama 位址格式無效，請輸入完整的 http:// 或 https:// 網址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ValidationError('Ollama 位址僅支援 http:// 或 https:// 協定');
  }
  if (!parsed.hostname) {
    throw new ValidationError('Ollama 位址缺少主機名稱');
  }
  // Normalize without trailing slash
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

function validateModelName(rawName, { optional = false } = {}) {
  if (rawName === undefined || rawName === null || rawName === '') {
    if (optional) return '';
    throw new ValidationError('請指定模型名稱');
  }
  if (typeof rawName !== 'string') {
    throw new ValidationError('模型名稱必須為字串');
  }
  const trimmed = rawName.trim();
  if (!trimmed) {
    if (optional) return '';
    throw new ValidationError('模型名稱不可為空');
  }
  if (trimmed.length > MAX_MODEL_NAME_LEN) {
    throw new ValidationError(`模型名稱不可超過 ${MAX_MODEL_NAME_LEN} 字元`);
  }
  if (/[\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw new ValidationError('模型名稱不可包含空白或控制字元');
  }
  return trimmed;
}

function validateTextInput(rawText, label, { maxLen = MAX_TEXT_LEN, optional = false } = {}) {
  if (rawText === undefined || rawText === null) {
    if (optional) return '';
    throw new ValidationError(`請輸入${label}`);
  }
  if (typeof rawText !== 'string') {
    throw new ValidationError(`${label}必須為文字`);
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    if (optional) return '';
    throw new ValidationError(`${label}不可為空`);
  }
  if (trimmed.length > maxLen) {
    throw new ValidationError(`${label}不可超過 ${maxLen} 字元`);
  }
  return trimmed;
}

function validateOptionalMetric(value, label, { min = 0, max = 3600 } = {}) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ValidationError(`${label}必須介於 ${min} 到 ${max} 之間`);
  }
  return Math.round(n);
}

function validateErrorType(rawType) {
  if (typeof rawType !== 'string' || !VALID_ERROR_TYPES.includes(rawType.trim())) {
    throw new ValidationError(`無效的錯誤類型（允許值：${VALID_ERROR_TYPES.join(', ')}）`);
  }
  return rawType.trim();
}

function validateSettingsPatch(body) {
  const obj = assertPlainObject(body, '設定更新資料');
  const clean = {};

  if (obj.activeModel !== undefined) {
    clean.activeModel = validateModelName(obj.activeModel, { optional: true });
  }
  if (obj.level !== undefined) {
    clean.level = validateLevel(obj.level);
  }
  if (obj.autoSpeak !== undefined) {
    if (typeof obj.autoSpeak !== 'boolean') {
      throw new ValidationError('autoSpeak 必須為布林值');
    }
    clean.autoSpeak = obj.autoSpeak;
  }
  if (obj.speechRate !== undefined) {
    clean.speechRate = validateSpeechRate(obj.speechRate);
  }
  if (obj.ollamaHost !== undefined) {
    clean.ollamaHost = validateOllamaHost(obj.ollamaHost);
  }
  return clean;
}

function validateSessionComplete(body) {
  const obj = assertPlainObject(body, '訓練結算資料');
  const sentenceCount = validateCount(obj.sentenceCount, { min: 0, max: 100, fallback: 0 });
  return { sentenceCount };
}

function validateImportPayload(body) {
  if (!body || (typeof body !== 'object' && !Array.isArray(body))) {
    throw new ValidationError('匯入資料格式必須為 JSON 物件或陣列');
  }
  const incomingLog = Array.isArray(body) ? body : body.grammarErrorLog;
  const incomingStats = Array.isArray(body) ? undefined : body.userStats;
  const replace = Array.isArray(body) ? false : Boolean(body.replace);

  if (incomingLog === undefined && incomingStats === undefined) {
    throw new ValidationError('匯入檔案缺少 grammarErrorLog 或 userStats 欄位');
  }
  if (incomingLog !== undefined && !Array.isArray(incomingLog)) {
    throw new ValidationError('grammarErrorLog 必須為陣列');
  }
  if (incomingLog && incomingLog.length > MAX_IMPORT_ENTRIES) {
    throw new ValidationError(`單次匯入不可超過 ${MAX_IMPORT_ENTRIES} 筆錯題紀錄`);
  }
  if (incomingStats !== undefined && (!incomingStats || typeof incomingStats !== 'object' || Array.isArray(incomingStats))) {
    throw new ValidationError('userStats 必須為物件');
  }

  // Validate individual stats entries if present
  if (incomingStats) {
    for (const key of VALID_ERROR_TYPES) {
      if (incomingStats[key] !== undefined) {
        const s = incomingStats[key];
        if (!s || typeof s !== 'object' || Array.isArray(s)) {
          throw new ValidationError(`userStats.${key} 格式無效`);
        }
        const attempts = Number(s.attempts);
        const errors = Number(s.errors);
        if (!Number.isFinite(attempts) || attempts < 0 || attempts > 1_000_000) {
          throw new ValidationError(`userStats.${key}.attempts 數值無效`);
        }
        if (!Number.isFinite(errors) || errors < 0 || errors > 1_000_000) {
          throw new ValidationError(`userStats.${key}.errors 數值無效`);
        }
      }
    }
  }

  // Validate individual error log entries if present
  if (incomingLog) {
    for (let i = 0; i < incomingLog.length; i++) {
      const item = incomingLog[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new ValidationError(`第 ${i + 1} 筆錯題紀錄格式無效`);
      }
      if (item.original !== undefined && typeof item.original !== 'string') {
        throw new ValidationError(`第 ${i + 1} 筆錯題的 original 必須為文字`);
      }
      if (item.corrected !== undefined && typeof item.corrected !== 'string') {
        throw new ValidationError(`第 ${i + 1} 筆錯題的 corrected 必須為文字`);
      }
      if (item.explanation !== undefined && typeof item.explanation !== 'string') {
        throw new ValidationError(`第 ${i + 1} 筆錯題的 explanation 必須為文字`);
      }
    }
  }

  return { incomingLog, incomingStats, replace };
}

module.exports = {
  VALID_LEVELS,
  ValidationError,
  assertPlainObject,
  validateLevel,
  validateCount,
  validateSpeechRate,
  validateOllamaHost,
  validateModelName,
  validateTextInput,
  validateOptionalMetric,
  validateErrorType,
  validateSettingsPatch,
  validateSessionComplete,
  validateImportPayload
};
