const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('../lib/validation');

test('validateLevel accepts valid levels and rejects invalid values', () => {
  assert.equal(v.validateLevel('Simple'), 'Simple');
  assert.equal(v.validateLevel('Morphology'), 'Morphology');
  assert.equal(v.validateLevel('Transformation'), 'Transformation');
  assert.equal(v.validateLevel(undefined, { optional: true }), undefined);
  assert.throws(() => v.validateLevel('Hard'), v.ValidationError);
  assert.throws(() => v.validateLevel(123), v.ValidationError);
});

test('validateCount enforces integer bounds', () => {
  assert.equal(v.validateCount(undefined, { fallback: 5 }), 5);
  assert.equal(v.validateCount(3, { min: 1, max: 10 }), 3);
  assert.throws(() => v.validateCount(-1, { min: 1, max: 10 }), v.ValidationError);
  assert.throws(() => v.validateCount(0, { min: 1, max: 10 }), v.ValidationError);
  assert.throws(() => v.validateCount(99, { min: 1, max: 10 }), v.ValidationError);
  assert.throws(() => v.validateCount(2.5, { min: 1, max: 10 }), v.ValidationError);
});

test('validateOllamaHost validates protocol and strips trailing slash', () => {
  assert.equal(v.validateOllamaHost('http://127.0.0.1:11434/'), 'http://127.0.0.1:11434');
  assert.equal(v.validateOllamaHost('https://ollama.local:8443/api/'), 'https://ollama.local:8443/api');
  assert.throws(() => v.validateOllamaHost('file:///etc/passwd'), v.ValidationError);
  assert.throws(() => v.validateOllamaHost('javascript:alert(1)'), v.ValidationError);
  assert.throws(() => v.validateOllamaHost('not-a-url'), v.ValidationError);
  assert.throws(() => v.validateOllamaHost(''), v.ValidationError);
});

test('validateSettingsPatch validates all supported fields', () => {
  const clean = v.validateSettingsPatch({
    level: 'Morphology',
    autoSpeak: false,
    speechRate: 1.15,
    activeModel: 'qwen2.5:7b',
    ollamaHost: 'http://127.0.0.1:11434/'
  });
  assert.deepEqual(clean, {
    level: 'Morphology',
    autoSpeak: false,
    speechRate: 1.15,
    activeModel: 'qwen2.5:7b',
    ollamaHost: 'http://127.0.0.1:11434'
  });

  assert.throws(() => v.validateSettingsPatch({ speechRate: 5 }), v.ValidationError);
  assert.throws(() => v.validateSettingsPatch({ autoSpeak: 'yes' }), v.ValidationError);
  assert.throws(() => v.validateSettingsPatch({ activeModel: 'bad model name' }), v.ValidationError);
});

test('validateImportPayload rejects malformed payloads and oversized arrays', () => {
  assert.throws(() => v.validateImportPayload({}), v.ValidationError);
  assert.throws(() => v.validateImportPayload({ grammarErrorLog: 'not-array' }), v.ValidationError);
  assert.throws(() => v.validateImportPayload({ grammarErrorLog: [123] }), v.ValidationError);
  assert.throws(() => v.validateImportPayload({ userStats: { tense: { attempts: -5, errors: 0 } } }), v.ValidationError);

  const valid = v.validateImportPayload({
    userStats: { tense: { attempts: 10, errors: 3 } },
    grammarErrorLog: [{ original: 'I go yesterday.', corrected: 'I went yesterday.', errorType: 'tense' }]
  });
  assert.equal(valid.incomingLog.length, 1);
});
