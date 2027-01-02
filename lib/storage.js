const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA_VERSION = 2;
const DEFAULT_DATA_DIR = path.join(__dirname, '..', 'data');
const VALID_ERROR_TYPES = ['tense', 'word_order', 'preposition', 'article', 'vocabulary'];
const MAX_ERROR_LOG_ENTRIES = 300;

function defaultStats() {
  return {
    tense: { attempts: 0, errors: 0 },
    word_order: { attempts: 0, errors: 0 },
    preposition: { attempts: 0, errors: 0 },
    article: { attempts: 0, errors: 0 },
    vocabulary: { attempts: 0, errors: 0 }
  };
}

function defaultProfile() {
  return {
    version: SCHEMA_VERSION,
    settings: {
      activeModel: '',
      level: 'Simple',
      autoSpeak: true,
      speechRate: 0.95,
      ollamaHost: 'http://127.0.0.1:11434'
    },
    userStats: defaultStats(),
    grammarErrorLog: [],
    sessionsCompleted: 0,
    totalSentencesDrilled: 0,
    streakDays: 0,
    lastPracticeDate: null,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Formats a Date into local calendar YYYY-MM-DD (never UTC ISO slice),
 * preventing midnight streak drift in non-UTC timezones such as Taiwan (UTC+8).
 */
function formatLocalDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Computes exact whole-day difference between two YYYY-MM-DD calendar strings
 * using UTC midnight of the date tuples (immune to DST and local offset shifts).
 */
function calendarDayDiff(fromYmd, toYmd) {
  const parse = (s) => {
    if (typeof s !== 'string') return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
    if (!match) return null;
    return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  };
  const a = parse(fromYmd);
  const b = parse(toYmd);
  if (a === null || b === null) return null;
  return Math.round((b - a) / 86400000);
}

/**
 * Updates streakDays & lastPracticeDate using local calendar dates.
 */
function applyPracticeStreak(profile, now = new Date()) {
  const today = formatLocalDate(now);
  if (profile.lastPracticeDate === today) {
    if (!profile.streakDays || profile.streakDays < 1) {
      profile.streakDays = 1;
    }
    return profile;
  }

  const diff = profile.lastPracticeDate
    ? calendarDayDiff(profile.lastPracticeDate, today)
    : null;

  if (diff === 1) {
    profile.streakDays = (Number(profile.streakDays) || 0) + 1;
  } else if (diff === null || diff > 1) {
    profile.streakDays = 1;
  }
  // If diff < 0 (clock moved backwards), keep existing streak without corrupting it
  if (diff === null || diff >= 0) {
    profile.lastPracticeDate = today;
  }
  return profile;
}

function generateEntryId() {
  return crypto.randomUUID();
}

function sanitizeStats(raw) {
  const merged = defaultStats();
  if (raw && typeof raw === 'object') {
    for (const key of VALID_ERROR_TYPES) {
      if (raw[key] && typeof raw[key] === 'object') {
        const attempts = Math.max(0, Math.min(1_000_000, Math.floor(Number(raw[key].attempts) || 0)));
        const errors = Math.max(0, Math.min(1_000_000, Math.floor(Number(raw[key].errors) || 0)));
        merged[key] = { attempts, errors };
      }
    }
  }
  return merged;
}

function sanitizeErrorEntry(item, fallbackDiffFn) {
  const original = String(item?.original ?? '').slice(0, 500);
  const corrected = String(item?.corrected ?? '').slice(0, 500);
  const explanation = String(item?.explanation ?? '').slice(0, 1000);
  const rawType = String(item?.errorType ?? 'vocabulary').trim().toLowerCase();
  const errorType = VALID_ERROR_TYPES.includes(rawType) ? rawType : 'vocabulary';
  const source = item?.source === 'vocabulary' || errorType === 'vocabulary' ? 'vocabulary' : 'grammar';

  const rawDuration = item?.durationSec;
  const durationSec =
    rawDuration === null || rawDuration === undefined || rawDuration === ''
      ? null
      : Math.max(0, Math.min(3600, Math.round(Number(rawDuration) || 0)));

  const rawWpm = item?.wpm;
  const wpm =
    rawWpm === null || rawWpm === undefined || rawWpm === ''
      ? null
      : Math.max(0, Math.min(400, Math.round(Number(rawWpm) || 0)));

  let diff = [];
  if (Array.isArray(item?.diff)) {
    diff = item.diff
      .filter((t) => t && typeof t === 'object' && ['ok', 'del', 'ins'].includes(t.type))
      .slice(0, 200)
      .map((t) => ({
        type: t.type,
        word: String(t.word ?? '').slice(0, 120),
        corrWord: String(t.corrWord ?? '').slice(0, 120)
      }));
  } else if (typeof fallbackDiffFn === 'function') {
    diff = fallbackDiffFn(original, corrected);
  }

  return {
    id: item?.id ? String(item.id).slice(0, 64) : generateEntryId(),
    time: String(item?.time || new Date().toLocaleTimeString('zh-TW', { hour12: false })).slice(0, 40),
    source,
    errorType,
    original,
    corrected,
    explanation,
    diff,
    durationSec,
    wpm
  };
}

/**
 * Migrates older profile schemas (v1 or unversioned) to current SCHEMA_VERSION
 * and guarantees unique IDs and safe bounds.
 */
function migrateProfile(raw) {
  const base = defaultProfile();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }

  const seenIds = new Set();
  const rawLogs = Array.isArray(raw.grammarErrorLog) ? raw.grammarErrorLog : [];
  const migratedLogs = rawLogs.slice(-MAX_ERROR_LOG_ENTRIES).map((item) => {
    const clean = sanitizeErrorEntry(item);
    if (seenIds.has(clean.id)) {
      clean.id = generateEntryId();
    }
    seenIds.add(clean.id);
    return clean;
  });

  const mergedSettings = { ...base.settings, ...(raw.settings && typeof raw.settings === 'object' ? raw.settings : {}) };
  if (!['Simple', 'Morphology', 'Transformation'].includes(mergedSettings.level)) {
    mergedSettings.level = base.settings.level;
  }
  const sr = Number(mergedSettings.speechRate);
  mergedSettings.speechRate = Number.isFinite(sr) && sr >= 0.5 && sr <= 2.0 ? sr : base.settings.speechRate;
  mergedSettings.autoSpeak = typeof mergedSettings.autoSpeak === 'boolean' ? mergedSettings.autoSpeak : true;
  mergedSettings.activeModel = typeof mergedSettings.activeModel === 'string' ? mergedSettings.activeModel.trim().slice(0, 128) : '';

  return {
    ...base,
    version: SCHEMA_VERSION,
    settings: mergedSettings,
    userStats: sanitizeStats(raw.userStats),
    grammarErrorLog: migratedLogs,
    sessionsCompleted: Math.max(0, Math.floor(Number(raw.sessionsCompleted) || 0)),
    totalSentencesDrilled: Math.max(0, Math.floor(Number(raw.totalSentencesDrilled) || 0)),
    streakDays: Math.max(0, Math.floor(Number(raw.streakDays) || 0)),
    lastPracticeDate: typeof raw.lastPracticeDate === 'string' ? raw.lastPracticeDate : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : base.updatedAt
  };
}

function getWeakestErrorType(userStats) {
  let weakest = null;
  let highestScore = -1;
  for (const key of VALID_ERROR_TYPES) {
    const s = userStats?.[key];
    if (!s || s.errors <= 0) continue;
    const rate = s.attempts > 0 ? s.errors / s.attempts : 0;
    const score = rate * 100 + Math.min(s.errors, 10) * 2;
    if (score > highestScore) {
      highestScore = score;
      weakest = key;
    }
  }
  return weakest;
}

function createStorage(dataDir = DEFAULT_DATA_DIR) {
  const profilePath = path.join(dataDir, 'profile.json');
  const backupPath = path.join(dataDir, 'profile.json.bak');

  function ensureDataDir() {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
  }

  function tryReadJson(filePath) {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return migrateProfile(parsed);
  }

  function saveProfile(profile) {
    ensureDataDir();
    const payload = {
      ...migrateProfile(profile),
      updatedAt: new Date().toISOString()
    };
    const serialized = JSON.stringify(payload, null, 2);
    const tmpPath = `${profilePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;

    // Keep an atomic backup of the last valid profile before replacing
    if (fs.existsSync(profilePath)) {
      try {
        fs.copyFileSync(profilePath, backupPath);
      } catch (err) {
        console.warn('[storage] Backup copy failed:', err.message);
      }
    }

    fs.writeFileSync(tmpPath, serialized, 'utf8');
    fs.renameSync(tmpPath, profilePath);
    return payload;
  }

  function loadProfile() {
    ensureDataDir();
    try {
      const primary = tryReadJson(profilePath);
      if (primary) return primary;
    } catch (err) {
      console.warn('[storage] Primary profile.json corrupted, trying backup:', err.message);
      try {
        const recovered = tryReadJson(backupPath);
        if (recovered) {
          console.warn('[storage] Recovered profile from profile.json.bak');
          return saveProfile(recovered);
        }
      } catch (bakErr) {
        console.warn('[storage] Backup profile.json.bak also unreadable:', bakErr.message);
      }
    }
    const fresh = defaultProfile();
    return saveProfile(fresh);
  }

  function updateProfile(mutator) {
    const current = loadProfile();
    const next = mutator(current) || current;
    return saveProfile(next);
  }

  return {
    DATA_DIR: dataDir,
    PROFILE_PATH: profilePath,
    BACKUP_PATH: backupPath,
    loadProfile,
    saveProfile,
    updateProfile
  };
}

const defaultStore = createStorage(DEFAULT_DATA_DIR);

module.exports = {
  SCHEMA_VERSION,
  VALID_ERROR_TYPES,
  MAX_ERROR_LOG_ENTRIES,
  DATA_DIR: defaultStore.DATA_DIR,
  PROFILE_PATH: defaultStore.PROFILE_PATH,
  BACKUP_PATH: defaultStore.BACKUP_PATH,
  defaultStats,
  defaultProfile,
  formatLocalDate,
  calendarDayDiff,
  applyPracticeStreak,
  generateEntryId,
  sanitizeStats,
  sanitizeErrorEntry,
  migrateProfile,
  getWeakestErrorType,
  createStorage,
  loadProfile: defaultStore.loadProfile,
  saveProfile: defaultStore.saveProfile,
  updateProfile: defaultStore.updateProfile
};
