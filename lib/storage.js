const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const PROFILE_PATH = path.join(DATA_DIR, 'profile.json');

const VALID_ERROR_TYPES = ['tense', 'word_order', 'preposition', 'article', 'vocabulary'];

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
    version: 2,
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

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function sanitizeStats(raw) {
  const merged = defaultStats();
  if (raw && typeof raw === 'object') {
    for (const key of VALID_ERROR_TYPES) {
      if (raw[key] && typeof raw[key] === 'object') {
        merged[key] = {
          attempts: Math.max(0, Number(raw[key].attempts) || 0),
          errors: Math.max(0, Number(raw[key].errors) || 0)
        };
      }
    }
  }
  return merged;
}

function loadProfile() {
  ensureDataDir();
  if (!fs.existsSync(PROFILE_PATH)) {
    const fresh = defaultProfile();
    saveProfile(fresh);
    return fresh;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(PROFILE_PATH, 'utf8'));
    const base = defaultProfile();
    return {
      ...base,
      ...parsed,
      settings: {
        ...base.settings,
        ...(parsed.settings || {})
      },
      userStats: sanitizeStats(parsed.userStats),
      grammarErrorLog: Array.isArray(parsed.grammarErrorLog)
        ? parsed.grammarErrorLog.slice(-300)
        : []
    };
  } catch (err) {
    console.warn('[storage] Failed to read profile.json, resetting to defaults:', err.message);
    const fresh = defaultProfile();
    saveProfile(fresh);
    return fresh;
  }
}

function saveProfile(profile) {
  ensureDataDir();
  const payload = {
    ...profile,
    userStats: sanitizeStats(profile.userStats),
    grammarErrorLog: Array.isArray(profile.grammarErrorLog)
      ? profile.grammarErrorLog.slice(-300)
      : [],
    updatedAt: new Date().toISOString()
  };
  const tmpPath = `${PROFILE_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpPath, PROFILE_PATH);
  return payload;
}

function updateProfile(mutator) {
  const current = loadProfile();
  const next = mutator(current) || current;
  return saveProfile(next);
}

function getWeakestErrorType(userStats) {
  let weakest = null;
  let highestScore = -1;
  for (const key of VALID_ERROR_TYPES) {
    const s = userStats[key];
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

module.exports = {
  VALID_ERROR_TYPES,
  DATA_DIR,
  PROFILE_PATH,
  defaultStats,
  defaultProfile,
  sanitizeStats,
  loadProfile,
  saveProfile,
  updateProfile,
  getWeakestErrorType
};
