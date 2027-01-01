const { createApp, ref, computed, onMounted, onUnmounted, nextTick } = Vue;

const STORAGE_KEYS = {
    stats: 'fsi_user_model',
    errorLog: 'fsi_grammar_error_log'
};
const VALID_ERROR_TYPES = ['tense', 'word_order', 'preposition', 'article', 'vocabulary'];

function defaultStats() {
    return {
        tense:       { attempts:0, errors:0 },
        word_order:  { attempts:0, errors:0 },
        preposition: { attempts:0, errors:0 },
        article:     { attempts:0, errors:0 },
        vocabulary:  { attempts:0, errors:0 }
    };
}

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
    if (t === 'none' || t === 'no_error' || t === 'correct') return 'none';
    if (VALID_ERROR_TYPES.includes(t)) return t;
    if (t.includes('tense') || t.includes('verb')) return 'tense';
    if (t.includes('order') || t.includes('syntax')) return 'word_order';
    if (t.includes('prep')) return 'preposition';
    if (t.includes('article')) return 'article';
    return 'vocabulary';
}

createApp({
    setup() {
        /* ─── Core state ─────────────────────────────────── */
        const apiUrl          = ref('http://127.0.0.1:11434');
        const modelName       = ref('');
        const customModelName = ref('');
        const availableModels = ref([]);
        const apiStatus       = ref(false);
        const recommendations = ref([
            { tag:'Conversation', pattern:'I was wondering if I could [verb].', note:'Polite request' },
            { tag:'Work',         pattern:'We need to focus on [topic].',       note:'Meeting focus'  }
        ]);

        const baseSentence      = ref('I usually [activity] after work.');
        const freeInputSentence = ref('');
        const analysisResult    = ref(null);
        const analysisErrorMsg  = ref('');
        const userStats         = ref(defaultStats());

        const isStarted               = ref(false);
        const loadingError            = ref(false);
        const loadingRemedial         = ref(false);
        const loadingPattern          = ref(false);
        const loadingRec              = ref(false);
        const sentences               = ref([]);
        const currentIndex            = ref(0);
        const userInput               = ref('');
        const currentContext          = ref(null);
        const typingMistakesThisDrill = ref(0);
        const sessionMistakes         = ref(0);
        const currentLevel            = ref('Simple');
        const levels = { Simple:'Substitution', Morphology:'Grammar', Transformation:'Syntax' };

        const activeModel = computed(() =>
            modelName.value === 'custom' ? customModelName.value : modelName.value);

        const currentSentence = computed(() => {
            if (sentences.value.length > 0 && sentences.value[currentIndex.value])
                return sentences.value[currentIndex.value].en || '';
            return '';
        });

        const currentTranslation = computed(() => {
            const item = sentences.value[currentIndex.value];
            return item ? (item.tw || item.translation || '') : '';
        });

        /* ─── Free-input timing ──────────────────────────── */
        const freeInputStartTs = ref(null);
        const liveInputSec     = ref(0);
        const liveInputWpm     = ref(null);
        let   freeInputTimer   = null;

        function onFreeInputFocus() {
            if (!freeInputSentence.value.trim()) {
                freeInputStartTs.value = null;
                liveInputSec.value = 0;
                liveInputWpm.value = null;
            }
        }

        function onFreeInputActivity() {
            if (!freeInputStartTs.value && freeInputSentence.value.trim()) {
                freeInputStartTs.value = Date.now();
                if (freeInputTimer) clearInterval(freeInputTimer);
                freeInputTimer = setInterval(() => {
                    if (!freeInputStartTs.value) return;
                    const sec = Math.floor((Date.now() - freeInputStartTs.value) / 1000);
                    liveInputSec.value = sec;
                    liveInputWpm.value = calcWpm(freeInputSentence.value, sec);
                }, 500);
            }
        }

        function stopFreeInputTimer() {
            if (freeInputTimer) { clearInterval(freeInputTimer); freeInputTimer = null; }
            const sec = freeInputStartTs.value
                ? Math.round((Date.now() - freeInputStartTs.value) / 1000) : null;
            freeInputStartTs.value = null;
            liveInputSec.value = 0;
            liveInputWpm.value = null;
            return sec;
        }

        /* ─── Drill timing ───────────────────────────────── */
        let   drillSentenceStart = null;
        let   drillLiveTimer     = null;
        const drillLiveSec       = ref(0);
        const lastSentenceWpm    = ref(null);

        function startDrillTimer() {
            drillSentenceStart = Date.now();
            drillLiveSec.value = 0;
            if (drillLiveTimer) clearInterval(drillLiveTimer);
            drillLiveTimer = setInterval(() => {
                if (drillSentenceStart)
                    drillLiveSec.value = Math.floor((Date.now() - drillSentenceStart) / 1000);
            }, 500);
        }

        function stopDrillTimer() {
            if (drillLiveTimer) { clearInterval(drillLiveTimer); drillLiveTimer = null; }
            const elapsed = drillSentenceStart
                ? Math.round((Date.now() - drillSentenceStart) / 1000) : null;
            drillSentenceStart = null;
            return elapsed;
        }

        function calcWpm(sentence, seconds) {
            if (!sentence || !seconds || seconds < 1) return null;
            const words = sentence.trim().split(/\s+/).length;
            return Math.round((words / seconds) * 60);
        }

        /* ─── Grammar / Vocab error log ──────────────────── */
        const grammarErrorLog = ref([]);
        const showErrorLog    = ref(false);
        const expandedId      = ref(null);
        let   idSeq           = 0;

        const errorSummary = computed(() => {
            const s = {};
            grammarErrorLog.value.forEach(e => { s[e.errorType] = (s[e.errorType] || 0) + 1; });
            return s;
        });

        function wordDiff(original, corrected) {
            const ow = normalizeText(original).split(/\s+/).filter(Boolean);
            const cw = normalizeText(corrected).split(/\s+/).filter(Boolean);
            const m = ow.length, n = cw.length;
            const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

            for (let i = m - 1; i >= 0; i--) {
                for (let j = n - 1; j >= 0; j--) {
                    dp[i][j] = ow[i] === cw[j]
                        ? dp[i + 1][j + 1] + 1
                        : Math.max(dp[i + 1][j], dp[i][j + 1]);
                }
            }

            const tokens = [];
            let i = 0, j = 0;
            while (i < m && j < n) {
                if (ow[i] === cw[j]) {
                    tokens.push({ type:'ok', word: ow[i], corrWord: cw[j] });
                    i++; j++;
                } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                    tokens.push({ type:'del', word: ow[i], corrWord:'' });
                    i++;
                } else {
                    tokens.push({ type:'ins', word:'', corrWord: cw[j] });
                    j++;
                }
            }
            while (i < m) { tokens.push({ type:'del', word: ow[i++], corrWord:'' }); }
            while (j < n) { tokens.push({ type:'ins', word:'', corrWord: cw[j++] }); }
            return tokens;
        }

        function logGrammarError({ source, errorType, original, corrected, explanation, durationSec, wpm }) {
            const now = new Date();
            const timeStr = now.toLocaleTimeString('zh-TW',
                { hour:'2-digit', minute:'2-digit', second:'2-digit' });
            grammarErrorLog.value.push({
                id:          ++idSeq,
                time:        timeStr,
                source,
                errorType,
                original:    original    || '',
                corrected:   corrected   || '',
                explanation: explanation || '',
                diff:        wordDiff(original, corrected),
                durationSec: durationSec ?? null,
                wpm:         wpm         ?? null
            });
            if (grammarErrorLog.value.length > 200) grammarErrorLog.value.shift();
            saveErrorLog();
        }

        function toggleExpand(id) {
            expandedId.value = expandedId.value === id ? null : id;
        }

        function clearErrorLog() {
            if (confirm('清除所有文法 / 單字錯誤紀錄？')) {
                grammarErrorLog.value = [];
                expandedId.value = null;
                localStorage.removeItem(STORAGE_KEYS.errorLog);
            }
        }

        function saveErrorLog() {
            localStorage.setItem(STORAGE_KEYS.errorLog,
                JSON.stringify(grammarErrorLog.value.slice(-200)));
        }

        function loadErrorLog() {
            const saved = localStorage.getItem(STORAGE_KEYS.errorLog);
            if (!saved) return;
            try {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed)) {
                    grammarErrorLog.value = parsed;
                    idSeq = grammarErrorLog.value.reduce((m, e) => Math.max(m, e.id || 0), 0);
                }
            } catch(_) {}
        }

        function exportErrorLog() {
            const payload = {
                exportedAt: new Date().toISOString(),
                userStats: userStats.value,
                grammarErrorLog: grammarErrorLog.value
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `fsi-drill-backup-${new Date().toISOString().slice(0,10)}.json`;
            a.click();
            URL.revokeObjectURL(url);
        }

        function importErrorLog(event) {
            const file = event.target.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const data = JSON.parse(reader.result);
                    const incoming = Array.isArray(data) ? data : data.grammarErrorLog;
                    if (!Array.isArray(incoming)) throw new Error('格式不符');
                    grammarErrorLog.value = incoming.slice(-200);
                    idSeq = grammarErrorLog.value.reduce((m, e) => Math.max(m, e.id || 0), 0);
                    saveErrorLog();
                    if (data.userStats && typeof data.userStats === 'object') {
                        const merged = defaultStats();
                        for (const k of VALID_ERROR_TYPES) {
                            if (data.userStats[k]) {
                                merged[k] = {
                                    attempts: Number(data.userStats[k].attempts) || 0,
                                    errors:   Number(data.userStats[k].errors)   || 0
                                };
                            }
                        }
                        userStats.value = merged;
                        saveStats();
                    }
                    showErrorLog.value = true;
                    alert(`已成功匯入 ${grammarErrorLog.value.length} 筆紀錄。`);
                } catch(e) {
                    alert('匯入失敗：' + e.message);
                } finally {
                    event.target.value = '';
                }
            };
            reader.readAsText(file);
        }

        /* ─── JSON helpers ───────────────────────────────── */
        function _unwrap(result) {
            if (Array.isArray(result)) return result;
            if (result && typeof result === 'object') {
                for (const key of Object.keys(result)) {
                    if (Array.isArray(result[key]) && result[key].length > 0) return result[key];
                }
                const vals = Object.values(result);
                if (vals.length > 1 && vals.every(v => v && typeof v === 'object' && ('en' in v || 'tw' in v)))
                    return vals;
                return result;
            }
            return null;
        }

        function extractJSON(rawText) {
            if (typeof rawText !== 'string' || !rawText) return null;
            let text = rawText
                .replace(/<think>[\s\S]*?<\/think>/g, '')
                .replace(/```(?:json)?([\s\S]*?)```/g, '$1')
                .replace(/`{1,3}json\s*/g, '')
                .replace(/`{1,3}/g, '')
                .trim();
            try { return _unwrap(JSON.parse(text)); } catch(_) {}

            const arrStart = text.indexOf('[');
            if (arrStart !== -1) {
                let depth = 0, end = -1;
                for (let i = arrStart; i < text.length; i++) {
                    if (text[i] === '[') depth++;
                    else if (text[i] === ']') { depth--; if (depth === 0) { end = i; break; } }
                }
                if (end !== -1) {
                    try { const r = JSON.parse(text.slice(arrStart, end+1)); if (Array.isArray(r)) return r; }
                    catch(e) { console.warn('JSON array parse 失敗:', e.message); }
                }
            }

            const objStart = text.indexOf('{');
            if (objStart !== -1) {
                let depth = 0, end = -1;
                for (let i = objStart; i < text.length; i++) {
                    if (text[i] === '{') depth++;
                    else if (text[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
                }
                if (end !== -1) {
                    try { return _unwrap(JSON.parse(text.slice(objStart, end+1))); }
                    catch(e) { console.error('JSON object parse 失敗:', e.message); }
                }
            }
            return null;
        }

        /* ─── API ────────────────────────────────────────── */
        async function fetchModels() {
            try {
                const res  = await fetch(`${apiUrl.value}/api/tags`);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                availableModels.value = data.models || [];
                apiStatus.value = true;
                if (availableModels.value.length > 0 && !modelName.value)
                    modelName.value = availableModels.value[0].name;
            } catch(e) { apiStatus.value = false; }
        }

        async function fetchRecommendations() {
            if (!apiStatus.value || !activeModel.value) return;
            loadingRec.value = true;
            try {
                const res = await fetch(`${apiUrl.value}/api/generate`, {
                    method:'POST', headers:{'Content-Type':'application/json'},
                    body: JSON.stringify({
                        model: activeModel.value,
                        prompt:`Generate 4 English sentence patterns for FSI language drill at ${currentLevel.value} (${levels[currentLevel.value]}) level.
Return ONLY a JSON array. Each item must have: "tag", "pattern" (with [blank]), "note".
Example: [{"tag":"Work","pattern":"We need to [verb] the [noun].","note":"Action focus"}]`,
                        format:'json', stream:false
                    })
                });
                if (res.ok) {
                    const data = await res.json();
                    if (data?.response) {
                        const parsed = extractJSON(data.response);
                        const list = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : null);
                        if (list && list.length > 0) recommendations.value = list;
                    }
                }
            } catch(e) { console.error('fetchRecommendations 失敗:', e); }
            finally { loadingRec.value = false; }
        }

        function speak(text) {
            if (!text || !window.speechSynthesis) return;
            window.speechSynthesis.cancel();
            const u = new SpeechSynthesisUtterance(text);
            u.lang = 'en-US'; u.rate = 0.9;
            window.speechSynthesis.speak(u);
        }

        function startDrillSession(dataList, context = null) {
            const validData = (Array.isArray(dataList) ? dataList : [dataList])
                .filter(item => item && (item.en || item.tw || item.translation))
                .map(item => ({
                    ...item,
                    en: normalizeText(item.en),
                    tw: (item.tw || item.translation || '').trim()
                }))
                .filter(item => item.en.length > 0);

            if (validData.length === 0) {
                alert('沒有可用的練習句子，請重新產生。');
                return;
            }

            isStarted.value = false;
            sentences.value = [];
            userInput.value = '';
            typingMistakesThisDrill.value = 0;
            sessionMistakes.value = 0;
            lastSentenceWpm.value = null;
            stopDrillTimer();
            drillLiveSec.value = 0;

            nextTick(() => {
                sentences.value      = validData;
                currentIndex.value   = 0;
                isStarted.value      = true;
                currentContext.value = context;
                setTimeout(() => {
                    if (currentSentence.value) speak(currentSentence.value);
                }, 100);
            });
        }

        async function generatePatternDrills() {
            if (!baseSentence.value || !activeModel.value) return;
            loadingPattern.value = true;
            try {
                const pattern = baseSentence.value;
                const levelDesc = levels[currentLevel.value];
                const prompt =
`Generate 5 English sentences at ${currentLevel.value} (${levelDesc}) difficulty by drilling this pattern: "${pattern}".
Use natural ASCII punctuation only (no smart quotes or em-dashes).
Reply with ONLY a JSON object containing key "items" as an array of 5 objects with "en" and "tw" (Traditional Chinese).

Example output:
{"items":[
  {"en": "I usually read a book after work.", "tw": "我通常下班後看書。"},
  {"en": "I usually go for a run after work.", "tw": "我通常下班後去跑步。"}
]}

Now generate 5 items for: "${pattern}"`;

                const res = await fetch(`${apiUrl.value}/api/generate`, {
                    method:'POST', headers:{'Content-Type':'application/json'},
                    body: JSON.stringify({
                        model: activeModel.value, prompt, format:'json', stream:false,
                        options:{ temperature:0.5, num_predict:700 }
                    })
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data   = await res.json();
                const parsed = extractJSON(data.response || '');
                if (parsed) {
                    const finalData = (Array.isArray(parsed) ? parsed : [parsed])
                        .filter(item => item && (item.en || item.tw));
                    if (finalData.length > 0) startDrillSession(finalData);
                    else alert('模型回傳內容為空，請換個句型再試。');
                } else {
                    alert('模型回傳格式無法解析，請再試一次。');
                }
            } catch(e) {
                console.error('generatePatternDrills 失敗:', e);
                alert('連線或處理失敗: ' + e.message);
            } finally { loadingPattern.value = false; }
        }

        async function startRemedialDrill(result) {
            if (!result || !activeModel.value || !apiStatus.value) return;
            loadingRemedial.value = true;
            try {
                const res = await fetch(`${apiUrl.value}/api/generate`, {
                    method:'POST', headers:{'Content-Type':'application/json'},
                    body: JSON.stringify({
                        model: activeModel.value,
                        prompt:`Create 3 remedial English typing exercises for error type "${result.error_type}" at ${currentLevel.value} level.
Use natural ASCII punctuation only.
Return ONLY JSON: {"items":[{"en":"...","tw":"Traditional Chinese translation"}]}`,
                        format:'json', stream:false
                    })
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                const parsed = extractJSON(data.response || '');
                if (parsed) startDrillSession(parsed, result);
                else alert('補強題格式無法解析，請再試一次。');
            } catch(e) {
                console.error('Remedial drill failed:', e);
                alert('補強題產生失敗：' + e.message);
            } finally {
                loadingRemedial.value = false;
            }
        }

        async function analyzeError() {
            if (!freeInputSentence.value.trim() || !activeModel.value) return;

            const durationSec = stopFreeInputTimer();
            const wpm         = calcWpm(freeInputSentence.value, durationSec);

            analysisErrorMsg.value = '';
            analysisResult.value   = null;
            loadingError.value     = true;
            try {
                const res = await fetch(`${apiUrl.value}/api/generate`, {
                    method:'POST', headers:{'Content-Type':'application/json'},
                    body: JSON.stringify({
                        model: activeModel.value,
                        prompt:`Analyze the English sentence for grammar or vocabulary errors. Return ONLY a JSON object with these exact keys:
- "error_type": one of "tense", "word_order", "preposition", "article", "vocabulary", or "none"
- "correct_sentence": corrected version (same as input if no error)
- "explanation": brief explanation in Traditional Chinese

Input sentence: "${freeInputSentence.value}"`,
                        format:'json', stream:false
                    })
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                const parsed = extractJSON(data?.response || '');
                if (!parsed || typeof parsed !== 'object') {
                    throw new Error('模型回傳格式無法解析，請再試一次。');
                }

                const normalizedType = normalizeErrorType(parsed.error_type);
                const normalizedResult = {
                    error_type: normalizedType,
                    correct_sentence: normalizeText(parsed.correct_sentence || freeInputSentence.value),
                    explanation: parsed.explanation || '已完成分析。'
                };
                analysisResult.value = normalizedResult;

                for (const key of VALID_ERROR_TYPES) {
                    userStats.value[key].attempts++;
                }

                if (normalizedType !== 'none') {
                    userStats.value[normalizedType].errors++;
                    logGrammarError({
                        source:      normalizedType === 'vocabulary' ? 'vocabulary' : 'grammar',
                        errorType:   normalizedType,
                        original:    freeInputSentence.value,
                        corrected:   normalizedResult.correct_sentence,
                        explanation: normalizedResult.explanation,
                        durationSec,
                        wpm
                    });
                    showErrorLog.value = true;
                }
                saveStats();
            } catch(e) {
                console.error('analyzeError 失敗:', e);
                analysisErrorMsg.value = '分析失敗：' + e.message;
            } finally {
                loadingError.value = false;
            }
        }

        /* ─── Drill keyboard ─────────────────────────────── */
        function getCharClass(index) {
            if (index < userInput.value.length)
                return userInput.value[index] === currentSentence.value[index]
                    ? 'char-correct font-bold' : 'char-wrong';
            return index === userInput.value.length ? 'cursor-active opacity-100' : 'opacity-40';
        }

        function handleKeyDown(e) {
            if (!isStarted.value) return;
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === 'Backspace') { userInput.value = userInput.value.slice(0, -1); return; }
            if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.key === ' ') e.preventDefault();

            if (userInput.value.length === 0) startDrillTimer();

            const target = currentSentence.value;
            if (userInput.value.length < target.length) {
                const targetChar = target[userInput.value.length];
                userInput.value += e.key;
                if (e.key !== targetChar) {
                    typingMistakesThisDrill.value++;
                    sessionMistakes.value++;
                }
            }

            if (userInput.value === target) {
                const elapsed = stopDrillTimer();
                lastSentenceWpm.value = calcWpm(target, elapsed);
                speak(target);

                setTimeout(() => {
                    if (currentIndex.value < sentences.value.length - 1) {
                        currentIndex.value++;
                        userInput.value = '';
                        typingMistakesThisDrill.value = 0;
                        drillLiveSec.value = 0;
                        nextTick(() => {
                            if (currentSentence.value) speak(currentSentence.value);
                        });
                    } else {
                        const msg = sessionMistakes.value === 0
                            ? '🎉 訓練完成！完美作答，零錯誤！'
                            : `🎉 訓練完成！本次累積錯誤：${sessionMistakes.value} 次`;
                        alert(msg);
                        reset();
                    }
                }, 500);
            }
        }

        function reset() {
            stopDrillTimer();
            isStarted.value               = false;
            sentences.value               = [];
            userInput.value               = '';
            currentContext.value          = null;
            analysisResult.value          = null;
            analysisErrorMsg.value        = '';
            sessionMistakes.value         = 0;
            typingMistakesThisDrill.value = 0;
            drillLiveSec.value            = 0;
            lastSentenceWpm.value         = null;
            if (window.speechSynthesis) window.speechSynthesis.cancel();
        }

        /* ─── Stats ──────────────────────────────────────── */
        function loadStats() {
            const s = localStorage.getItem(STORAGE_KEYS.stats);
            if (!s) return;
            try {
                const parsed = JSON.parse(s);
                const merged = defaultStats();
                for (const key of VALID_ERROR_TYPES) {
                    if (parsed && parsed[key]) {
                        merged[key] = {
                            attempts: Number(parsed[key].attempts) || 0,
                            errors:   Number(parsed[key].errors)   || 0
                        };
                    }
                }
                userStats.value = merged;
            } catch(_) {}
        }

        function saveStats() {
            localStorage.setItem(STORAGE_KEYS.stats, JSON.stringify(userStats.value));
        }

        function clearHistory() {
            if (confirm('清除本工具的使用者資料（含弱點統計與錯誤紀錄）？')) {
                localStorage.removeItem(STORAGE_KEYS.stats);
                localStorage.removeItem(STORAGE_KEYS.errorLog);
                userStats.value = defaultStats();
                grammarErrorLog.value = [];
                expandedId.value = null;
                analysisResult.value = null;
                analysisErrorMsg.value = '';
            }
        }

        function calculateErrorRate(type)  { const s = userStats.value[type]; return s.attempts > 0 ? Math.round(s.errors / s.attempts * 100) : 0; }
        function getErrorRateColor(type)   { const r = calculateErrorRate(type); return r > 40 ? 'text-red-400' : r > 15 ? 'text-yellow-400' : 'text-green-400'; }
        function getErrorRateBgColor(type) { const r = calculateErrorRate(type); return r > 40 ? 'bg-red-500/50' : r > 15 ? 'bg-yellow-500/50' : 'bg-green-500/50'; }

        /* ─── Lifecycle ──────────────────────────────────── */
        onMounted(() => {
            window.addEventListener('keydown', handleKeyDown);
            fetchModels();
            loadStats();
            loadErrorLog();
        });

        onUnmounted(() => {
            window.removeEventListener('keydown', handleKeyDown);
            if (freeInputTimer) clearInterval(freeInputTimer);
            stopDrillTimer();
        });

        return {
            apiUrl, modelName, customModelName, availableModels, apiStatus, recommendations,
            baseSentence, freeInputSentence, analysisResult, analysisErrorMsg, isStarted,
            loadingError, loadingRemedial, loadingPattern, loadingRec,
            sentences, currentIndex, userInput, currentContext,
            currentSentence, currentTranslation,
            currentLevel, levels, activeModel, userStats,
            typingMistakesThisDrill, sessionMistakes,
            freeInputStartTs, liveInputSec, liveInputWpm,
            drillLiveSec, lastSentenceWpm,
            onFreeInputFocus, onFreeInputActivity,
            grammarErrorLog, showErrorLog, expandedId, errorSummary,
            toggleExpand, clearErrorLog, exportErrorLog, importErrorLog,
            calculateErrorRate, getErrorRateColor, getErrorRateBgColor,
            clearHistory, analyzeError, startRemedialDrill, generatePatternDrills,
            getCharClass, reset, fetchRecommendations, fetchModels
        };
    }
}).mount('#app');
