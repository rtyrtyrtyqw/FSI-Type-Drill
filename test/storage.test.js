const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const storage = require('../lib/storage');

test('formatLocalDate uses local calendar date rather than UTC date', () => {
  // Local 2027-01-02 00:15:00 in local timezone must always format as 2027-01-02
  const localJustAfterMidnight = new Date(2027, 0, 2, 0, 15, 0);
  assert.equal(storage.formatLocalDate(localJustAfterMidnight), '2027-01-02');
});

test('calendarDayDiff and applyPracticeStreak handle consecutive, same-day, and gap days', () => {
  assert.equal(storage.calendarDayDiff('2027-01-01', '2027-01-02'), 1);
  assert.equal(storage.calendarDayDiff('2027-01-31', '2027-02-01'), 1);
  assert.equal(storage.calendarDayDiff('2027-01-01', '2027-01-04'), 3);

  const profile = storage.defaultProfile();
  // Day 1 at 23:55 local time
  storage.applyPracticeStreak(profile, new Date(2027, 0, 1, 23, 55, 0));
  assert.equal(profile.streakDays, 1);
  assert.equal(profile.lastPracticeDate, '2027-01-01');

  // Same day again
  storage.applyPracticeStreak(profile, new Date(2027, 0, 1, 23, 59, 0));
  assert.equal(profile.streakDays, 1);

  // Day 2 at 00:05 local time (would still be Jan 1 in UTC for UTC+8!)
  storage.applyPracticeStreak(profile, new Date(2027, 0, 2, 0, 5, 0));
  assert.equal(profile.streakDays, 2);
  assert.equal(profile.lastPracticeDate, '2027-01-02');

  // Gap of 2 days resets streak to 1
  storage.applyPracticeStreak(profile, new Date(2027, 0, 5, 9, 0, 0));
  assert.equal(profile.streakDays, 1);
  assert.equal(profile.lastPracticeDate, '2027-01-05');
});

test('migrateProfile upgrades legacy data, deduplicates IDs, and bounds invalid settings', () => {
  const migrated = storage.migrateProfile({
    settings: { level: 'InvalidLevel', speechRate: 99, autoSpeak: 'invalid' },
    userStats: { tense: { attempts: 12, errors: 4 } },
    grammarErrorLog: [
      { id: 'dup', errorType: 'tense', original: 'A', corrected: 'B' },
      { id: 'dup', errorType: 'article', original: 'C', corrected: 'D' }
    ]
  });

  assert.equal(migrated.version, storage.SCHEMA_VERSION);
  assert.equal(migrated.settings.level, 'Simple');
  assert.equal(migrated.settings.speechRate, 0.95);
  assert.equal(migrated.settings.autoSpeak, true);
  assert.equal(migrated.grammarErrorLog.length, 2);
  assert.notEqual(migrated.grammarErrorLog[0].id, migrated.grammarErrorLog[1].id);
});

test('createStorage writes atomic backup and recovers automatically from corrupted primary file', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsi-storage-test-'));
  try {
    const store = storage.createStorage(tmpDir);
    store.updateProfile((p) => {
      p.sessionsCompleted = 7;
      p.userStats.tense = { attempts: 10, errors: 5 };
      return p;
    });
    // Second write creates profile.json.bak from the first valid save
    store.updateProfile((p) => {
      p.sessionsCompleted = 8;
      return p;
    });
    assert.ok(fs.existsSync(store.BACKUP_PATH));

    // Corrupt primary profile.json
    fs.writeFileSync(store.PROFILE_PATH, '{corrupted json', 'utf8');
    const recovered = store.loadProfile();
    assert.equal(recovered.sessionsCompleted, 7);
    assert.equal(recovered.userStats.tense.errors, 5);
  } finally {
    for (const f of fs.readdirSync(tmpDir)) {
      fs.unlinkSync(path.join(tmpDir, f));
    }
    fs.rmdirSync(tmpDir);
  }
});

test('getWeakestErrorType identifies the highest weighted weakness', () => {
  const stats = storage.defaultStats();
  assert.equal(storage.getWeakestErrorType(stats), null);
  stats.tense = { attempts: 10, errors: 2 };
  stats.preposition = { attempts: 10, errors: 6 };
  assert.equal(storage.getWeakestErrorType(stats), 'preposition');
});
