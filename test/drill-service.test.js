const test = require('node:test');
const assert = require('node:assert/strict');
const drill = require('../lib/drill-service');

test('extractJSON strips think blocks, markdown fences, and unwraps nested arrays', () => {
  const withThink = `<think>Let me check grammar</think>\n\`\`\`json\n{"items":[{"en":"Hello world.","tw":"哈囉世界。"}]}\n\`\`\``;
  const parsed = drill.extractJSON(withThink);
  assert.ok(Array.isArray(parsed));
  assert.equal(parsed[0].en, 'Hello world.');

  const embeddedObj = 'Here is the result: {"error_type":"tense","correct_sentence":"I went.","explanation":"過去式"} Hope this helps!';
  const obj = drill.extractJSON(embeddedObj);
  assert.equal(obj.error_type, 'tense');
  assert.equal(obj.correct_sentence, 'I went.');

  assert.equal(drill.extractJSON('not valid json at all'), null);
});

test('normalizeErrorType maps variants to valid categories', () => {
  assert.equal(drill.normalizeErrorType('none'), 'none');
  assert.equal(drill.normalizeErrorType('no_error'), 'none');
  assert.equal(drill.normalizeErrorType('verb-tense'), 'tense');
  assert.equal(drill.normalizeErrorType('syntax order'), 'word_order');
  assert.equal(drill.normalizeErrorType('prepositions'), 'preposition');
  assert.equal(drill.normalizeErrorType('articles'), 'article');
  assert.equal(drill.normalizeErrorType('word choice'), 'vocabulary');
});

test('wordDiff produces exact del/ins/ok token sequence', () => {
  const diff = drill.wordDiff('I go to school yesterday.', 'I went to school yesterday.');
  assert.deepEqual(
    diff.filter((t) => t.type !== 'ok'),
    [
      { type: 'del', word: 'go', corrWord: '' },
      { type: 'ins', word: '', corrWord: 'went' }
    ]
  );
});

test('analyzeSentence parses mocked Ollama JSON response and computes diff', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({
      response: JSON.stringify({
        error_type: 'tense',
        correct_sentence: 'I went to school yesterday.',
        explanation: 'yesterday 表示過去時間，動詞應改為過去式 went。'
      })
    })
  });

  try {
    const res = await drill.analyzeSentence({
      host: 'http://127.0.0.1:11434',
      model: 'gemma3:4b',
      sentence: 'I go to school yesterday.'
    });
    assert.equal(res.error_type, 'tense');
    assert.equal(res.error_label, '時態');
    assert.equal(res.correct_sentence, 'I went to school yesterday.');
    assert.ok(res.diff.some((t) => t.type === 'del' && t.word === 'go'));
    assert.ok(res.diff.some((t) => t.type === 'ins' && t.corrWord === 'went'));
  } finally {
    global.fetch = originalFetch;
  }
});

test('analyzeSentence normalizes unchanged correction back to none', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({
      response: JSON.stringify({
        error_type: 'tense',
        correct_sentence: 'I went home.',
        explanation: '其實沒有錯誤。'
      })
    })
  });

  try {
    const res = await drill.analyzeSentence({
      host: 'http://127.0.0.1:11434',
      model: 'gemma3:4b',
      sentence: 'I went home.'
    });
    assert.equal(res.error_type, 'none');
  } finally {
    global.fetch = originalFetch;
  }
});
