/* ===== CYBERTYPE ENGINE ===== */

// ==================== Firebase Setup ====================
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import { getAnalytics, logEvent, isSupported as isAnalyticsSupported } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-analytics.js";
import { getAuth, signInAnonymously, signInWithCustomToken, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { getFirestore, collection, addDoc, getDocs, onSnapshot, query, deleteDoc, doc, setDoc } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const appId = typeof __app_id !== 'undefined' ? __app_id : 'insanetyping';
const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : {
    apiKey: "AIzaSyB_VKvzjewKRCzgtkc0SD9D2tr_xyu2msw",
    authDomain: "insanetyping.firebaseapp.com",
    projectId: "insanetyping",
    storageBucket: "insanetyping.firebasestorage.app",
    messagingSenderId: "594188442477",
    appId: "1:594188442477:web:4ddc89b180953e3b425864",
    measurementId: "G-JDW3DCHTJ8"
};

let app, db, auth, analytics = null, currentUser = null;
let activeTabMode = 'words';
let allScoresCache = [];
let customChallengesCache = [];

// ==================== Settings / Defaults ====================
const DEFAULT_SETTINGS = {
    timerDuration: 30,
    strictMode: false,
    fontSize: 1.25,       // rem
    tapeMode: false,
    smoothCaret: true,
    smoothTapeScroll: true,
    theme: 'cyber-dark',
    customThemes: [],     // array of { name, bg, card, border, neon, purple, pink, yellow, text }
    soundVolume: 0.5
};

let settings = loadSettings();

function loadSettings() {
    try {
        const saved = localStorage.getItem('cybertype-settings');
        if (saved) return { ...DEFAULT_SETTINGS, ...JSON.parse(saved) };
    } catch (e) {}
    return { ...DEFAULT_SETTINGS };
}

function saveSettings() {
    try { localStorage.setItem('cybertype-settings', JSON.stringify(settings)); } catch(e) {}
    applySettings();
}

function applySettings() {
    const root = document.documentElement;

    // Theme
    if (settings.theme.startsWith('custom:')) {
        const customName = settings.theme.replace('custom:', '');
        const ct = settings.customThemes.find(t => t.name === customName);
        if (ct) {
            root.removeAttribute('data-theme');
            root.style.setProperty('--bg', ct.bg);
            root.style.setProperty('--card', ct.card);
            root.style.setProperty('--border', ct.border);
            root.style.setProperty('--neon', ct.neon);
            root.style.setProperty('--purple', ct.purple);
            root.style.setProperty('--pink', ct.pink);
            root.style.setProperty('--yellow', ct.yellow);
            root.style.setProperty('--text', ct.text);
        }
    } else {
        root.setAttribute('data-theme', settings.theme);
        // remove inline overrides
        ['--bg','--card','--border','--neon','--purple','--pink','--yellow','--text'].forEach(p => root.style.removeProperty(p));
    }

    // Font size
    root.style.setProperty('--font-size', settings.fontSize + 'rem');

    // Smooth caret speed
    root.style.setProperty('--caret-speed', settings.smoothCaret ? '0.08s' : '0s');
    root.style.setProperty('--tape-speed', settings.smoothTapeScroll ? '0.15s' : '0s');
}

// ==================== Audio (MechVibes-style sound pack) ====================
let audioCtx = null;
let soundBuffer = null;   // decoded AudioBuffer of the full sound.ogg sprite
let soundConfig = null;   // parsed config.json with per-key timing definitions
let soundLoaded = false;
let soundLoading = false;

// A fallback key code that covers generic key presses (KeyA is a typical alpha key)
const FALLBACK_KEY = 'KeyA';

async function loadSoundPack() {
    if (soundLoading || soundLoaded) return;
    soundLoading = true;
    try {
        if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();

        // Load config
        const configResp = await fetch('sounds/keyboard/config.json');
        soundConfig = await configResp.json();

        // Load and decode the OGG audio sprite
        const audioResp = await fetch('sounds/keyboard/sound.ogg');
        const arrayBuf = await audioResp.arrayBuffer();
        soundBuffer = await audioCtx.decodeAudioData(arrayBuf);

        soundLoaded = true;
        console.log('[Sound] Loaded MechVibes pack:', soundConfig.name);
    } catch (err) {
        console.warn('[Sound] Failed to load sound pack:', err);
        soundLoaded = false;
    } finally {
        soundLoading = false;
    }
}

// Play the correct slice of the OGG sprite for a given key code
function playSoundForKey(keyCode) {
    if (settings.soundVolume <= 0) return;
    if (!soundLoaded || !soundBuffer || !soundConfig) return;
    if (!audioCtx) return;

    const trigger = () => {
        // Look up the key definition; fall back to a generic key sound
        const def = soundConfig.definitions[keyCode] || soundConfig.definitions[FALLBACK_KEY];
        if (!def || !def.timing || !def.timing.length) return;

        // Pick a random timing variant if multiple are defined
        const timingPair = def.timing[Math.floor(Math.random() * def.timing.length)];
        const startSec = Math.max(0, timingPair[0] / 1000);
        const rawDuration = (timingPair[1] - timingPair[0]) / 1000;
        if (rawDuration <= 0) return;
        const durationSec = Math.min(rawDuration, soundBuffer.duration - startSec);
        if (durationSec <= 0) return;

        // Create a buffer source and play the slice
        const source = audioCtx.createBufferSource();
        source.buffer = soundBuffer;

        // Volume control + tiny fade-in/out envelope to prevent slice-boundary clicks/pops
        const now = audioCtx.currentTime;
        const vol = Math.max(0.0001, settings.soundVolume);
        const fadeIn = Math.min(0.002, durationSec * 0.1);
        const fadeOut = Math.min(0.008, durationSec * 0.25);

        const gainNode = audioCtx.createGain();
        gainNode.gain.setValueAtTime(0.0001, now);
        gainNode.gain.linearRampToValueAtTime(vol, now + fadeIn);
        gainNode.gain.setValueAtTime(vol, now + Math.max(fadeIn, durationSec - fadeOut));
        gainNode.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

        source.connect(gainNode).connect(audioCtx.destination);
        source.start(now, startSec, durationSec);
    };

    // Resume audio context if suspended (browser autoplay policy)
    if (audioCtx.state === 'suspended') {
        audioCtx.resume().then(trigger).catch(() => {});
    } else {
        trigger();
    }
}

// Map a typed character to a keyboard event code for sound lookup
function charToKeyCode(char) {
    if (char === ' ') return 'Space';
    if (char === '\t') return 'Tab';
    if (char === '\n' || char === '\r') return 'Enter';

    // Letters
    const upper = char.toUpperCase();
    if (upper >= 'A' && upper <= 'Z') return 'Key' + upper;

    // Digits
    if (char >= '0' && char <= '9') return 'Digit' + char;

    // Common punctuation
    const punctMap = {
        '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight',
        '\\': 'Backslash', ';': 'Semicolon', "'": 'Quote', ',': 'Comma',
        '.': 'Period', '/': 'Slash', '`': 'Backquote',
        '!': 'Digit1', '@': 'Digit2', '#': 'Digit3', '$': 'Digit4',
        '%': 'Digit5', '^': 'Digit6', '&': 'Digit7', '*': 'Digit8',
        '(': 'Digit9', ')': 'Digit0', '_': 'Minus', '+': 'Equal',
        '{': 'BracketLeft', '}': 'BracketRight', '|': 'Backslash',
        ':': 'Semicolon', '"': 'Quote', '<': 'Comma', '>': 'Period',
        '?': 'Slash', '~': 'Backquote'
    };
    return punctMap[char] || FALLBACK_KEY;
}

function playKeySound(char) {
    const keyCode = char ? charToKeyCode(char) : FALLBACK_KEY;
    playSoundForKey(keyCode);
}

function playErrorSound(char) {
    // For errors, play the same key sound (the mechanical click is the same)
    playKeySound(char);
}

// Eagerly load the sound pack on startup
loadSoundPack();

// ==================== Word Banks ====================
const baseWordBanks = {
    words: ["matrix", "cyber", "neural", "protocol", "quantum", "firewall", "binary", "syntax", "packet", "kernel", "gateway", "crypto", "server", "router", "cloud", "socket", "daemon", "buffer", "compile", "script", "terminal", "string", "vector", "beacon", "deploy", "token", "debug", "hash", "proxy", "cache", "thread", "module", "lambda", "node", "index", "schema", "query", "stack", "heap", "array"],
    code: ["const", "function", "return", "async", "await", "import", "export", "class", "extends", "constructor", "console.log()", "document.getElementById()", "window.onload", "JSON.parse()", "fetch()", "try { } catch (e) { }", "Array.from()", "Object.keys()", "Promise.all()", "setInterval()", "addEventListener()"],
    sentences: [
        "The quick brown fox jumps over the lazy dog near the digital firewall.",
        "In a world governed by algorithms, precision typing is the ultimate defense.",
        "Secure transmissions require encrypted keys and verified neural links.",
        "Speed without accuracy leaves vulnerabilities in your digital footprint.",
        "Execute the master script and initialize the quantum server cluster immediately."
    ]
};

// ==================== Game State ====================
let currentMode = 'words';
let targetChars = [];   // array of characters
let charStates = [];    // 'correct' | 'incorrect' | null per char
let currentIndex = 0;
let startTime = null;
let timerInterval = null;
let timeLeft = 30;
let totalTypedChars = 0;
let correctTypedChars = 0;
let errorsCount = 0;
let gameActive = false;
let finalStats = { wpm: 0, accuracy: 100, score: 0 };
let currentSubpage = 'typing'; // 'typing' | 'leaderboard' | 'settings'
let caretElement = null;

// ==================== DOM References ====================
const $ = id => document.getElementById(id);

// ==================== Firebase Init ====================
function trackEvent(eventName, params = {}) {
    if (analytics) {
        try { logEvent(analytics, eventName, params); } catch (e) {}
    }
}

try {
    app = initializeApp(firebaseConfig);
    db = getFirestore(app);
    auth = getAuth(app);
    isAnalyticsSupported().then((supported) => {
        if (supported) analytics = getAnalytics(app);
    }).catch(() => {});

    const initAuth = async () => {
        try {
            if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
                await signInWithCustomToken(auth, __initial_auth_token);
            } else {
                await signInAnonymously(auth);
            }
        } catch (e) {
            await signInAnonymously(auth);
        }
    };
    initAuth();

    onAuthStateChanged(auth, (user) => {
        if (user) {
            currentUser = user;
            const badgeEl = $('display-user-id');
            if (badgeEl) badgeEl.textContent = user.uid.substring(0, 8);
            $('user-badge')?.classList.remove('hidden');
            setupRealtimeData();
        }
    });
} catch (err) {
    console.warn("Firebase initialization bypassed or offline mode:", err);
    const uid = $('display-user-id');
    if (uid) uid.textContent = 'GuestAgent';
    $('user-badge')?.classList.remove('hidden');
    loadMockData();
}

// ==================== Subpage Navigation ====================
function switchSubpage(page) {
    currentSubpage = page;
    ['typing', 'leaderboard', 'settings'].forEach(p => {
        const el = $(`subpage-${p}`);
        const tab = $(`tab-subpage-${p}`);
        if (el) el.classList.toggle('hidden', p !== page);
        if (tab) tab.classList.toggle('active', p === page);
    });

    // If switching to typing and a game view is open, refresh prompt layout (e.g. tapeMode/fontSize changed)
    if (page === 'typing') {
        const gameView = $('view-game');
        if (gameView && !gameView.classList.contains('hidden') && targetChars.length > 0) {
            renderPrompt();
        }
    }
    // If switching to leaderboard, refresh
    if (page === 'leaderboard') {
        renderLeaderboardUI(allScoresCache);
    }
    // If switching to settings, populate controls
    if (page === 'settings') {
        populateSettingsUI();
    }
}
window.switchSubpage = switchSubpage;

// ==================== View Management ====================
function showView(viewId) {
    ['view-home', 'view-game', 'view-gameover'].forEach(id => {
        const el = $(id);
        if (el) el.classList.toggle('hidden', id !== viewId);
    });
}

window.selectMode = function(mode) {
    currentMode = mode;
    $('current-mode-label').textContent = mode;
    showView('view-game');
    initGameSession();
    trackEvent('game_start', { mode });
};

window.quitGame = function() {
    clearInterval(timerInterval);
    gameActive = false;
    showView('view-home');
};

window.returnHome = function() {
    showView('view-home');
};

window.restartGame = function() {
    showView('view-game');
    initGameSession();
};

// ==================== Game Session ====================
function initGameSession() {
    clearInterval(timerInterval);
    gameActive = false;
    timeLeft = settings.timerDuration || 30;
    currentIndex = 0;
    totalTypedChars = 0;
    correctTypedChars = 0;
    errorsCount = 0;
    startTime = null;

    $('stat-time').textContent = timeLeft;
    $('stat-wpm').textContent = '0';
    $('stat-acc').textContent = '100%';

    const overlay = $('focus-prompt');
    if (overlay) {
        overlay.classList.remove('dismissed');
    }

    // Build word list
    let bank = [...(baseWordBanks[currentMode] || [])];
    const customForMode = customChallengesCache.filter(c => c.mode === currentMode);
    customForMode.forEach(c => {
        if (currentMode === 'words') {
            bank.push(...c.text.split(',').map(w => w.trim()).filter(Boolean));
        } else {
            bank.push(c.text);
        }
    });

    let rawList = [...bank].sort(() => Math.random() - 0.5);

    let textString;
    if (currentMode === 'sentences' || currentMode === 'code') {
        textString = rawList[0] || "Default typing prompt test.";
    } else {
        // For words mode, join with spaces — ensure we get enough words
        const words = rawList.slice(0, 40);
        textString = words.join(' ');
    }

    targetChars = textString.split('');
    charStates = new Array(targetChars.length).fill(null);
    renderPrompt();

    const input = $('hidden-input');
    if (input) input.value = '';
}

function createCharSpan(char, idx) {
    const span = document.createElement('span');
    let cls = 'char';
    if (idx === currentIndex) cls += ' current';
    if (charStates[idx] === 'correct') cls += ' correct';
    else if (charStates[idx] === 'incorrect') cls += ' incorrect';
    span.className = cls;
    if (char === ' ') {
        span.innerHTML = '&nbsp;';
        span.classList.add('space-char');
    } else {
        span.textContent = char;
    }
    span.dataset.idx = idx;
    return span;
}

function renderPrompt() {
    const display = $('prompt-display');
    display.innerHTML = '';
    display.scrollTop = 0;

    // Remove old caret
    if (caretElement) { caretElement.remove(); caretElement = null; }

    caretElement = document.createElement('div');
    caretElement.className = 'caret' + (settings.smoothCaret ? ' smooth' : '') + ' blink';

    if (settings.tapeMode) {
        display.classList.add('tape-mode');
        const inner = document.createElement('span');
        inner.className = 'tape-inner' + (settings.smoothTapeScroll ? ' smooth' : '');
        inner.id = 'tape-inner';

        targetChars.forEach((char, idx) => {
            inner.appendChild(createCharSpan(char, idx));
        });

        inner.appendChild(caretElement);
        display.appendChild(inner);
    } else {
        display.classList.remove('tape-mode');

        // Group non-space characters into .word wrappers so words never break mid-word
        let currentWord = null;
        targetChars.forEach((char, idx) => {
            if (char === ' ') {
                if (currentWord) {
                    display.appendChild(currentWord);
                    currentWord = null;
                }
                display.appendChild(createCharSpan(char, idx));
            } else {
                if (!currentWord) {
                    currentWord = document.createElement('span');
                    currentWord.className = 'word';
                }
                currentWord.appendChild(createCharSpan(char, idx));
            }
        });
        if (currentWord) {
            display.appendChild(currentWord);
        }

        display.appendChild(caretElement);
    }

    // Position caret
    requestAnimationFrame(() => updateCaretPosition());
}

function updateCaretPosition() {
    if (!caretElement) return;
    const display = $('prompt-display');
    const chars = display.querySelectorAll('.char');

    let targetEl;
    if (currentIndex < chars.length) {
        targetEl = chars[currentIndex];
    } else if (chars.length > 0) {
        targetEl = chars[chars.length - 1];
    }

    if (targetEl) {
        let left, top;
        if (settings.tapeMode) {
            // Caret is inside #tape-inner, so offsetLeft/offsetTop are local to #tape-inner
            left = currentIndex >= chars.length
                ? targetEl.offsetLeft + targetEl.offsetWidth
                : targetEl.offsetLeft;
            top = targetEl.offsetTop;

            // Scroll #tape-inner horizontally using offsetLeft (unaffected by CSS transform)
            const inner = $('tape-inner');
            if (inner) {
                const center = display.clientWidth / 3;
                const scrollX = Math.max(0, left - center);
                inner.style.transform = `translateX(-${scrollX}px)`;
            }
        } else {
            // Normal mode: caret is inside #prompt-display (position: relative)
            const displayRect = display.getBoundingClientRect();
            const charRect = targetEl.getBoundingClientRect();
            left = (currentIndex >= chars.length ? charRect.right : charRect.left) - displayRect.left;
            top = charRect.top - displayRect.top + display.scrollTop;

            // Keep current line scrolled into view
            const lineHeight = charRect.height || 32;
            if (top > display.scrollTop + display.clientHeight - lineHeight * 1.2) {
                display.scrollTop = Math.max(0, top - lineHeight);
            }
        }

        caretElement.style.left = left + 'px';
        caretElement.style.top = top + 'px';
        caretElement.style.height = (targetEl.offsetHeight || 28) + 'px';
    }
}

// ==================== Input Handling ====================
window.focusInput = function() {
    const input = $('hidden-input');
    if (input) input.focus();
    const overlay = $('focus-prompt');
    if (overlay) overlay.classList.add('dismissed');
};

document.addEventListener('DOMContentLoaded', () => {
    applySettings();

    const input = $('hidden-input');
    if (!input) return;

    input.addEventListener('focus', () => {
        const overlay = $('focus-prompt');
        if (overlay) overlay.classList.add('dismissed');
    });

    input.addEventListener('blur', () => {
        if (gameActive) {
            const overlay = $('focus-prompt');
            if (overlay) overlay.classList.remove('dismissed');
        }
    });

    input.addEventListener('input', (e) => {
        if (!gameActive && timeLeft === (settings.timerDuration || 30)) {
            startGameTimer();
        }

        const typedValue = e.target.value;
        if (!typedValue) return;

        const charTyped = typedValue[typedValue.length - 1];
        e.target.value = '';

        if (currentIndex >= targetChars.length) return;

        const expectedChar = targetChars[currentIndex];
        const display = $('prompt-display');
        const chars = display.querySelectorAll('.char');

        totalTypedChars++;

        // Remove blink while typing
        if (caretElement) caretElement.classList.remove('blink');
        clearTimeout(window._caretBlinkTimeout);
        window._caretBlinkTimeout = setTimeout(() => {
            if (caretElement) caretElement.classList.add('blink');
        }, 500);

        if (charTyped === expectedChar) {
            correctTypedChars++;
            charStates[currentIndex] = 'correct';
            chars[currentIndex].classList.remove('current');
            chars[currentIndex].classList.add('correct');
            playKeySound(charTyped);
        } else {
            errorsCount++;
            charStates[currentIndex] = 'incorrect';
            chars[currentIndex].classList.remove('current');
            chars[currentIndex].classList.add('incorrect');
            playErrorSound(charTyped);
        }

        currentIndex++;

        if (currentIndex < targetChars.length) {
            chars[currentIndex].classList.add('current');
        } else {
            endGameSession();
            return;
        }

        updateLiveStats();
        requestAnimationFrame(() => updateCaretPosition());
    });

    // Backspace support inside the hidden input
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && currentIndex > 0) {
            e.preventDefault();
            const display = $('prompt-display');
            const chars = display.querySelectorAll('.char');
            if (currentIndex < chars.length) {
                chars[currentIndex].classList.remove('current');
            }
            currentIndex--;
            const prevState = charStates[currentIndex];
            if (prevState === 'correct') {
                correctTypedChars = Math.max(0, correctTypedChars - 1);
            }
            charStates[currentIndex] = null;
            chars[currentIndex].classList.remove('correct', 'incorrect');
            chars[currentIndex].classList.add('current');
            playSoundForKey('Backspace');
            updateLiveStats();
            requestAnimationFrame(() => updateCaretPosition());
        }
    });

    // Tab key for quick reset
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
            const gameView = $('view-game');
            if (gameView && !gameView.classList.contains('hidden')) {
                e.preventDefault();
                initGameSession();
                const inp = $('hidden-input');
                if (inp) inp.focus();
                const overlay = $('focus-prompt');
                if (overlay) overlay.classList.add('dismissed');
            }
        }
        if (e.key === 'Escape') {
            const gameView = $('view-game');
            if (gameView && !gameView.classList.contains('hidden')) {
                window.quitGame();
            }
        }
    });
});

// ==================== Timer & Stats ====================
function startGameTimer() {
    gameActive = true;
    startTime = Date.now();
    timerInterval = setInterval(() => {
        timeLeft--;
        $('stat-time').textContent = timeLeft;
        updateLiveStats();
        if (timeLeft <= 0) {
            clearInterval(timerInterval);
            endGameSession();
        }
    }, 1000);
}

function updateLiveStats() {
    if (!startTime) return;
    const elapsedMs = Date.now() - startTime;
    const elapsedMinutes = elapsedMs / 60000;
    if (elapsedMinutes <= 0) return;

    // WPM: standard method — count correctly typed characters / 5 / elapsed minutes
    const grossWords = correctTypedChars / 5;
    const currentWpm = Math.round(grossWords / elapsedMinutes);
    const accuracy = totalTypedChars > 0 ? Math.round((correctTypedChars / totalTypedChars) * 100) : 100;

    $('stat-wpm').textContent = Math.max(0, currentWpm);
    $('stat-acc').textContent = accuracy + '%';
}

function endGameSession() {
    gameActive = false;
    clearInterval(timerInterval);

    const elapsedMs = startTime ? (Date.now() - startTime) : 30000;
    const elapsedMinutes = Math.max(0.01, elapsedMs / 60000);

    // Final WPM: net WPM = (all typed chars / 5 - errors) / time, floor 0
    const grossWords = totalTypedChars / 5;
    const netWords = Math.max(0, grossWords - errorsCount) ;
    const finalWpm = Math.round((correctTypedChars / 5) / elapsedMinutes);
    const finalAcc = totalTypedChars > 0 ? Math.round((correctTypedChars / totalTypedChars) * 100) : 100;
    const modeMultiplier = currentMode === 'code' ? 1.5 : currentMode === 'sentences' ? 1.3 : 1.0;
    const calculatedScore = Math.round(finalWpm * (finalAcc / 100) * modeMultiplier);

    finalStats = { wpm: Math.max(0, finalWpm), accuracy: finalAcc, score: calculatedScore };
    trackEvent('game_complete', { mode: currentMode, ...finalStats });

    $('go-wpm').textContent = finalStats.wpm;
    $('go-acc').textContent = finalAcc + '%';
    $('go-score').textContent = calculatedScore;

    showView('view-gameover');
}

// ==================== Score Submission ====================
window.submitScore = async function(e) {
    e.preventDefault();
    const agentName = $('agent-name-input').value.trim();
    if (!agentName) return;

    const submitBtn = $('submit-btn');
    submitBtn.disabled = true;
    submitBtn.textContent = 'TRANSMITTING...';

    const scoreData = {
        name: agentName,
        wpm: finalStats.wpm,
        accuracy: finalStats.accuracy,
        score: finalStats.score,
        mode: currentMode,
        userId: currentUser ? currentUser.uid : 'guest',
        timestamp: Date.now()
    };

    try {
        if (db && currentUser) {
            await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'scores'), scoreData);
        } else {
            allScoresCache.push(scoreData);
            renderLeaderboardUI(allScoresCache);
        }
        trackEvent('score_submitted', { mode: currentMode, wpm: finalStats.wpm, accuracy: finalStats.accuracy, score: finalStats.score });
        showToast('Score successfully locked in global ledger!');
        setTimeout(() => {
            switchSubpage('leaderboard');
            returnHome();
        }, 1000);
    } catch (err) {
        console.error("Error saving score:", err);
        showToast('Transmission error. Stored locally.', true);
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'TRANSMIT TO GLOBAL RANK';
    }
};

// ==================== Realtime Data ====================
function setupRealtimeData() {
    if (!db) return;
    try {
        onSnapshot(query(collection(db, 'artifacts', appId, 'public', 'data', 'scores')), (snapshot) => {
            const scores = [];
            snapshot.forEach((d) => scores.push({ id: d.id, ...d.data() }));
            allScoresCache = scores;
            renderLeaderboardUI(scores);
            renderHomePreview(scores);
            renderAdminScores(scores);
        }, (error) => console.warn("Scores sync error:", error));

        onSnapshot(query(collection(db, 'artifacts', appId, 'public', 'data', 'challenges')), (snapshot) => {
            const challenges = [];
            snapshot.forEach((d) => challenges.push({ id: d.id, ...d.data() }));
            customChallengesCache = challenges;
            renderCustomChallenges(challenges);
        }, (error) => console.warn("Challenges sync error:", error));
    } catch (e) {
        loadMockData();
    }
}

function loadMockData() {
    allScoresCache = [
        { id: '1', name: 'CyberNinja', wpm: 112, accuracy: 98, score: 1350, mode: 'words', timestamp: Date.now() - 100000 },
        { id: '2', name: 'NullPointer', wpm: 95, accuracy: 96, score: 1200, mode: 'code', timestamp: Date.now() - 200000 },
        { id: '3', name: 'MatrixGhost', wpm: 88, accuracy: 99, score: 1100, mode: 'sentences', timestamp: Date.now() - 300000 }
    ];
    customChallengesCache = [];
    renderLeaderboardUI(allScoresCache);
    renderHomePreview(allScoresCache);
    renderAdminScores(allScoresCache);
    renderCustomChallenges(customChallengesCache);
}

// ==================== Leaderboard ====================
window.openLeaderboardModal = function() {
    switchSubpage('leaderboard');
};

window.closeLeaderboardModal = function() {
    const modal = $('leaderboard-modal');
    if (modal) { modal.classList.add('hidden'); }
};

window.switchLeaderboardTab = function(mode) {
    activeTabMode = mode;
    ['words', 'code', 'sentences'].forEach(m => {
        const btn = $(`lb-tab-${m}`);
        if (btn) {
            btn.classList.toggle('active', m === mode);
        }
    });
    renderLeaderboardUI(allScoresCache);
};

function renderLeaderboardUI(scores) {
    const container = $('leaderboard-list');
    if (!container) return;
    const filtered = scores.filter(s => (s.mode || 'words') === activeTabMode);
    filtered.sort((a, b) => b.score - a.score);

    if (filtered.length === 0) {
        container.innerHTML = `<div style="text-align:center;padding:2rem;color:var(--text-muted);font-family:'Fira Code',monospace;font-size:0.85rem;">No transmissions recorded for ${activeTabMode} yet. Be the first!</div>`;
        return;
    }

    container.innerHTML = filtered.map((s, index) => {
        const rankClass = index === 0 ? 'gold' : index === 1 ? 'silver' : index === 2 ? 'bronze' : 'normal';
        return `
            <div class="lb-row ${rankClass}">
                <div style="display:flex;align-items:center;gap:0.75rem">
                    <span style="width:1.5rem;text-align:center;font-weight:700;font-size:0.85rem">#${index + 1}</span>
                    <div>
                        <h4 style="font-weight:700;color:white;font-size:0.85rem">${escapeHtml(s.name)}</h4>
                        <span style="font-size:0.6rem;color:var(--text-dim)">ACC: ${s.accuracy}%</span>
                    </div>
                </div>
                <div style="text-align:right">
                    <span style="display:block;font-size:0.85rem;font-weight:700;color:var(--neon)">${s.wpm} WPM</span>
                    <span style="font-size:0.6rem;color:var(--yellow)">Score: ${s.score}</span>
                </div>
            </div>`;
    }).join('');
}

function renderHomePreview(scores) {
    const container = $('home-leaderboard-preview');
    if (!container) return;
    const sorted = [...scores].sort((a, b) => b.score - a.score).slice(0, 3);

    if (sorted.length === 0) {
        container.innerHTML = `<div style="text-align:center;padding:0.75rem;color:var(--text-muted);font-family:'Fira Code',monospace;font-size:0.75rem">No global scores yet.</div>`;
        return;
    }

    container.innerHTML = sorted.map((s, idx) => `
        <div class="preview-row">
            <div style="display:flex;align-items:center;gap:0.5rem">
                <span style="color:var(--neon);font-weight:700">#${idx + 1}</span>
                <span style="color:white;font-weight:500">${escapeHtml(s.name)}</span>
                <span style="font-size:0.6rem;padding:0.125rem 0.375rem;border-radius:0.25rem;background:var(--border);color:var(--text-dim);text-transform:uppercase">${s.mode || 'words'}</span>
            </div>
            <div style="display:flex;gap:0.75rem">
                <span style="color:var(--neon);font-weight:700">${s.wpm} WPM</span>
                <span style="color:var(--yellow)">${s.score} pts</span>
            </div>
        </div>
    `).join('');
}

// ==================== Admin ====================
window.openAdminModal = function() {
    const modal = $('admin-modal');
    if (modal) { modal.classList.remove('hidden'); }
    renderAdminScores(allScoresCache);
    renderCustomChallenges(customChallengesCache);
};

window.closeAdminModal = function() {
    const modal = $('admin-modal');
    if (modal) { modal.classList.add('hidden'); }
};

window.switchAdminTab = function(tabName) {
    ['challenges', 'scores', 'settings'].forEach(t => {
        const btn = $(`admin-tab-${t}`);
        const content = $(`admin-content-${t}`);
        if (btn) {
            if (t === tabName) {
                btn.classList.add('active-purple');
                btn.classList.remove('modal-tab');
                btn.className = 'modal-tab active-purple';
            } else {
                btn.className = 'modal-tab';
            }
        }
        if (content) content.classList.toggle('hidden', t !== tabName);
    });
};

window.addNewChallenge = async function(e) {
    e.preventDefault();
    const mode = $('new-challenge-mode').value;
    const text = $('new-challenge-text').value.trim();
    if (!text) return;

    const challengeData = { mode, text, createdAt: Date.now() };

    try {
        if (db && currentUser) {
            await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'challenges'), challengeData);
        } else {
            customChallengesCache.push({ id: 'local_' + Date.now(), ...challengeData });
            renderCustomChallenges(customChallengesCache);
        }
        $('new-challenge-text').value = '';
        showToast('Custom challenge successfully deployed!');
    } catch (err) {
        console.error("Error adding challenge:", err);
        showToast('Failed to deploy challenge.', true);
    }
};

window.deleteChallenge = async function(id) {
    try {
        if (db && currentUser && !id.startsWith('local_')) {
            await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'challenges', id));
        } else {
            customChallengesCache = customChallengesCache.filter(c => c.id !== id);
            renderCustomChallenges(customChallengesCache);
        }
        showToast('Challenge removed.');
    } catch (err) {
        console.error("Error deleting challenge:", err);
        showToast('Failed to remove challenge.', true);
    }
};

window.deleteScoreRecord = async function(id) {
    try {
        if (db && currentUser && !id.startsWith('local_')) {
            await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'scores', id));
        } else {
            allScoresCache = allScoresCache.filter(s => s.id !== id);
            renderLeaderboardUI(allScoresCache);
            renderAdminScores(allScoresCache);
        }
        showToast('Score entry deleted from ledger.');
    } catch (err) {
        console.error("Error deleting score:", err);
        showToast('Failed to delete score.', true);
    }
};

window.resetLeaderboard = async function() {
    if (!confirm('Are you sure you want to wipe all scores from the global ledger?')) return;
    try {
        if (db && currentUser) {
            for (const s of allScoresCache) {
                if (s.id && !s.id.startsWith('local_')) {
                    await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'scores', s.id));
                }
            }
        }
        allScoresCache = [];
        renderLeaderboardUI([]);
        renderAdminScores([]);
        renderHomePreview([]);
        showToast('Global leaderboard wiped.');
    } catch (err) {
        console.error("Error resetting leaderboard:", err);
        showToast('Failed to reset ledger.', true);
    }
};

window.saveGameConfig = function() {
    const timerVal = parseInt($('config-timer').value);
    settings.timerDuration = timerVal;
    saveSettings();
    showToast('Game configuration saved successfully!');
};

function renderCustomChallenges(challenges) {
    const container = $('custom-challenges-list');
    if (!container) return;
    if (challenges.length === 0) {
        container.innerHTML = `<div style="font-size:0.75rem;color:var(--text-muted);font-family:'Fira Code',monospace;font-style:italic">No custom challenges added yet.</div>`;
        return;
    }
    container.innerHTML = challenges.map(c => `
        <div class="challenge-row">
            <div style="max-width:320px">
                <span class="mode-badge purple" style="font-size:0.6rem">${c.mode}</span>
                <p style="color:white;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:0.25rem">${escapeHtml(c.text)}</p>
            </div>
            <button onclick="deleteChallenge('${c.id}')" class="btn-danger" style="padding:0.25rem 0.5rem"><i class="fa-solid fa-trash-can"></i></button>
        </div>
    `).join('');
}

function renderAdminScores(scores) {
    const container = $('admin-scores-list');
    if (!container) return;
    if (scores.length === 0) {
        container.innerHTML = `<div style="text-align:center;padding:1rem;color:var(--text-muted);font-family:'Fira Code',monospace;font-size:0.75rem">No scores in ledger.</div>`;
        return;
    }
    const sorted = [...scores].sort((a, b) => b.score - a.score);
    container.innerHTML = sorted.map(s => `
        <div class="admin-score-row">
            <div style="display:flex;align-items:center;gap:0.75rem">
                <div>
                    <span style="color:white;font-weight:700">${escapeHtml(s.name)}</span>
                    <span style="color:var(--text-dim);font-size:0.6rem;margin-left:0.5rem">${s.wpm} WPM (${s.mode || 'words'})</span>
                </div>
            </div>
            <button onclick="deleteScoreRecord('${s.id || Math.random()}')" class="btn-danger"><i class="fa-solid fa-trash-can"></i> Delete</button>
        </div>
    `).join('');
}

// ==================== Settings UI ====================
function populateSettingsUI() {
    // Font size
    const fontSizeSelect = $('setting-font-size');
    if (fontSizeSelect) fontSizeSelect.value = String(settings.fontSize);

    // Tape mode
    const tapeModeToggle = $('setting-tape-mode');
    if (tapeModeToggle) tapeModeToggle.classList.toggle('on', settings.tapeMode);

    // Smooth caret
    const smoothCaretToggle = $('setting-smooth-caret');
    if (smoothCaretToggle) smoothCaretToggle.classList.toggle('on', settings.smoothCaret);

    // Smooth tape scroll
    const smoothTapeToggle = $('setting-smooth-tape');
    if (smoothTapeToggle) smoothTapeToggle.classList.toggle('on', settings.smoothTapeScroll);

    // Theme
    const themeSelect = $('setting-theme');
    if (themeSelect) {
        // Clear custom options first
        const existing = themeSelect.querySelectorAll('option[data-custom]');
        existing.forEach(o => o.remove());

        // Add custom themes
        settings.customThemes.forEach(ct => {
            const opt = document.createElement('option');
            opt.value = 'custom:' + ct.name;
            opt.textContent = ct.name + ' (Custom)';
            opt.dataset.custom = 'true';
            themeSelect.appendChild(opt);
        });

        themeSelect.value = settings.theme;
    }

    // Volume
    const volumeRange = $('setting-volume');
    const volumeValue = $('volume-value');
    if (volumeRange) volumeRange.value = settings.soundVolume;
    if (volumeValue) volumeValue.textContent = Math.round(settings.soundVolume * 100) + '%';

    // Render custom themes list
    renderCustomThemesList();
}

function renderCustomThemesList() {
    const container = $('custom-themes-list');
    if (!container) return;

    if (settings.customThemes.length === 0) {
        container.innerHTML = `<div style="font-size:0.7rem;color:var(--text-muted);font-family:'Fira Code',monospace;font-style:italic;padding:0.5rem">No custom themes created yet.</div>`;
        return;
    }

    container.innerHTML = settings.customThemes.map((ct, idx) => `
        <div class="custom-theme-row">
            <div style="display:flex;gap:0.375rem">
                <div style="width:18px;height:18px;border-radius:4px;background:${ct.bg};border:1px solid var(--border)"></div>
                <div style="width:18px;height:18px;border-radius:4px;background:${ct.neon};border:1px solid var(--border)"></div>
                <div style="width:18px;height:18px;border-radius:4px;background:${ct.purple};border:1px solid var(--border)"></div>
            </div>
            <span style="flex:1;font-family:'Fira Code',monospace;font-size:0.75rem;color:white;font-weight:600">${escapeHtml(ct.name)}</span>
            <button onclick="openThemeEditor(${idx})" class="btn-secondary" style="padding:0.2rem 0.5rem;font-size:0.65rem;flex:0"><i class="fa-solid fa-pen"></i></button>
            <button onclick="deleteCustomTheme(${idx})" class="btn-danger" style="padding:0.2rem 0.5rem;font-size:0.65rem"><i class="fa-solid fa-trash-can"></i></button>
        </div>
    `).join('');
}

// Setting event handlers
window.onSettingFontSize = function(val) {
    settings.fontSize = parseFloat(val);
    saveSettings();
};

window.onSettingToggle = function(id, settingKey) {
    const el = $(id);
    if (!el) return;
    settings[settingKey] = !settings[settingKey];
    el.classList.toggle('on', settings[settingKey]);
    saveSettings();
};

window.onSettingTheme = function(val) {
    settings.theme = val;
    saveSettings();
};

window.onSettingVolume = function(val) {
    settings.soundVolume = parseFloat(val);
    const volumeValue = $('volume-value');
    if (volumeValue) volumeValue.textContent = Math.round(settings.soundVolume * 100) + '%';
    saveSettings();
};

window.addCustomTheme = function() {
    const name = prompt('Enter theme name:');
    if (!name || !name.trim()) return;

    const newTheme = {
        name: name.trim(),
        bg: '#0a0a0f',
        card: '#12121f',
        border: '#2a2a40',
        neon: '#00ffcc',
        purple: '#b026ff',
        pink: '#ff007f',
        yellow: '#fcee0a',
        text: '#f3f4f6'
    };

    settings.customThemes.push(newTheme);
    saveSettings();
    populateSettingsUI();
    showToast('Custom theme created! Edit its colors below.');
};

window.deleteCustomTheme = function(idx) {
    const theme = settings.customThemes[idx];
    if (!theme) return;
    if (settings.theme === 'custom:' + theme.name) {
        settings.theme = 'cyber-dark';
    }
    settings.customThemes.splice(idx, 1);
    saveSettings();
    populateSettingsUI();
    showToast('Custom theme deleted.');
};

window.editCustomThemeColor = function(idx, prop, value) {
    if (settings.customThemes[idx]) {
        settings.customThemes[idx][prop] = value;
        saveSettings();
        // If this is the active theme, re-apply
        if (settings.theme === 'custom:' + settings.customThemes[idx].name) {
            applySettings();
        }
    }
};

window.openThemeEditor = function(idx) {
    const ct = settings.customThemes[idx];
    if (!ct) return;

    const editorContainer = $('theme-editor-container');
    if (!editorContainer) return;

    const colorProps = [
        { key: 'bg', label: 'Background' },
        { key: 'card', label: 'Card' },
        { key: 'border', label: 'Border' },
        { key: 'neon', label: 'Accent (Neon)' },
        { key: 'purple', label: 'Purple' },
        { key: 'pink', label: 'Pink' },
        { key: 'yellow', label: 'Yellow' },
        { key: 'text', label: 'Text' }
    ];

    editorContainer.innerHTML = `
        <div style="margin-top:0.75rem;padding:1rem;background:var(--bg);border:1px solid var(--border);border-radius:0.75rem">
            <h5 style="font-family:'Fira Code',monospace;font-size:0.75rem;font-weight:700;color:white;margin-bottom:0.75rem">Editing: ${escapeHtml(ct.name)}</h5>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.5rem">
                ${colorProps.map(p => `
                    <div style="display:flex;align-items:center;gap:0.5rem">
                        <input type="color" value="${ct[p.key]}" onchange="editCustomThemeColor(${idx},'${p.key}',this.value)"
                            class="color-swatch" style="width:28px;height:28px;border:none;cursor:pointer;background:none">
                        <span style="font-family:'Fira Code',monospace;font-size:0.65rem;color:var(--text-dim)">${p.label}</span>
                    </div>
                `).join('')}
            </div>
        </div>
    `;
};

// ==================== Utility ====================
function showToast(message, isError = false) {
    const toast = $('toast');
    const toastMsg = $('toast-message');
    if (!toast || !toastMsg) return;
    toastMsg.textContent = message;
    toast.className = 'toast show' + (isError ? ' error' : '');
    setTimeout(() => {
        toast.className = 'toast';
    }, 3500);
}

function escapeHtml(text) {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
    return text.replace(/[&<>"']/g, function(m) { return map[m]; });
}
