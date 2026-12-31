import {
  getTodayStr,
  formatDateJa,
  getWeekdayJa,
  shiftDateStr,
  journalPathForDate,
  parseDailyMarkdown,
  serializeDailyMarkdown,
  renderSimpleMarkdown,
  escapeHtml
} from './markdown.js';
import { DiaryStorage, loadSettings, saveSettings, compressImageFile } from './storage.js';
import {
  chatWithPartner,
  polishRoughNote,
  summarizeChatToDiary,
  generateMonthlySummary,
  testGeminiConnection,
  fetchAvailableModels,
  generateProfileUpdateFromDiaries,
  extractInsightFromImage,
  transcribeAudioToDiary
} from './ai.js';
import {
  loadLockConfig,
  saveLockConfig,
  hashPasscode,
  verifyPasscode,
  isBiometricAvailable,
  registerBiometric,
  authenticateBiometric
} from './lock.js';

const $ = (id) => document.getElementById(id);

const storage = new DiaryStorage();

const state = {
  currentDate: getTodayStr(),
  entry: {
    date: getTodayStr(),
    weekday: getWeekdayJa(getTodayStr()),
    mood: '',
    energy: null,
    tags: [],
    summary: '',
    photos: [],
    body: ''
  },
  dirty: false,
  calYear: Number(getTodayStr().slice(0, 4)),
  calMonth: Number(getTodayStr().slice(5, 7)),
  pickerYear: Number(getTodayStr().slice(0, 4)),
  pickerMonth: Number(getTodayStr().slice(5, 7)),
  pickerOpen: false,
  aiMode: 'auto',
  voiceChatMode: false,
  isSpeaking: false,
  speechSessionId: 0,
  speechPauseTimer: null,
  autoListenTimer: null,
  chatHistory: [],
  chatBusy: false,
  activeProfileDoc: 'profile/me.md',
  profileUndoSnapshot: null,
  recognition: null,
  voiceTarget: null,
  mediaRecorder: null,
  mediaStream: null,
  audioChunks: [],
  audioTimerId: null,
  audioStartedAt: 0,
  audioCanceled: false,
  lockPinInput: '',
  isLocked: false,
  hiddenAt: 0
};

// ==================== PRIVACY LOCK (FACE ID & PASSCODE) ====================
function renderPinDots() {
  const dots = document.querySelectorAll('#lock-pin-dots .pin-dot');
  dots.forEach((d, idx) => {
    d.classList.toggle('filled', idx < state.lockPinInput.length);
  });
}

function showLockOverlay() {
  const cfg = loadLockConfig();
  if (!cfg.enabled) return;
  stopVoiceInput();
  stopSpeaking(false);
  if (document.activeElement && document.activeElement.blur) {
    document.activeElement.blur();
  }
  state.isLocked = true;
  state.lockPinInput = '';
  renderPinDots();

  const sub = $('lock-subtitle');
  sub.classList.remove('error');
  sub.textContent = cfg.credentialId
    ? 'Face ID または 4桁パスコードで解除'
    : '4桁パスコードを入力してください';

  $('btn-unlock-biometric').classList.toggle('hidden', !cfg.credentialId);
  $('lock-overlay').classList.remove('hidden');
}

function hideLockOverlay() {
  state.isLocked = false;
  state.lockPinInput = '';
  renderPinDots();
  $('lock-overlay').classList.add('hidden');
}

async function handlePinDigit(digit) {
  if (!state.isLocked || state.lockPinInput.length >= 4) return;
  state.lockPinInput += String(digit);
  renderPinDots();

  if (state.lockPinInput.length === 4) {
    const code = state.lockPinInput;
    const ok = await verifyPasscode(code);
    if (ok) {
      hideLockOverlay();
    } else {
      const dots = $('lock-pin-dots');
      const sub = $('lock-subtitle');
      sub.textContent = 'パスコードが違います';
      sub.classList.add('error');
      dots.classList.remove('shake');
      void dots.offsetWidth;
      dots.classList.add('shake');
      setTimeout(() => {
        state.lockPinInput = '';
        renderPinDots();
      }, 320);
    }
  }
}

async function handleBiometricUnlock() {
  const btn = $('btn-unlock-biometric');
  const sub = $('lock-subtitle');
  btn.disabled = true;
  sub.classList.remove('error');
  sub.textContent = 'Face ID / 生体認証を確認しています…';
  try {
    const ok = await authenticateBiometric();
    if (ok) {
      hideLockOverlay();
    } else {
      sub.textContent = '認証できませんでした。パスコードで解除できます。';
      sub.classList.add('error');
    }
  } catch (err) {
    sub.textContent = 'キャンセルされました。もう一度押すかパスコードを入力してください。';
    sub.classList.add('error');
  } finally {
    btn.disabled = false;
  }
}

async function refreshLockSettingsUI() {
  const cfg = loadLockConfig();
  const bioAvail = await isBiometricAvailable();

  const statusEl = $('lock-settings-status');
  const noteEl = $('lock-settings-note');
  const quickBtn = $('btn-quick-lock');

  $('setting-autolock-sec').value = String(cfg.autoLockSec);

  if (cfg.enabled) {
    statusEl.textContent = cfg.credentialId
      ? '現在：ロック ON（パスコード ＋ Face ID / 生体認証）'
      : '現在：ロック ON（パスコードのみ）';
    $('btn-enable-lock').textContent = 'パスコードを変更';
    $('btn-disable-lock').classList.remove('hidden');
    $('btn-lock-now').classList.remove('hidden');
    quickBtn.classList.remove('hidden');

    const bioBtn = $('btn-register-biometric');
    bioBtn.classList.remove('hidden');
    bioBtn.textContent = cfg.credentialId
      ? '🔐 Face ID / 生体認証を再登録'
      : '🔐 Face ID / 生体認証を登録';

    if (!bioAvail) {
      noteEl.textContent = '※Face ID登録はiPhoneの公開URL（https://gafooopp.github.io/diary-app/）から開いたときに利用できます。';
    } else if (!cfg.credentialId) {
      noteEl.textContent = '「🔐 Face ID / 生体認証を登録」を押すと、次からFace IDで一瞬で開けるようになります。';
    } else {
      noteEl.textContent = 'Face ID / 生体認証が登録済みです。';
    }
  } else {
    statusEl.textContent = '現在：ロック OFF';
    $('btn-enable-lock').textContent = 'パスコードを設定してON';
    $('btn-register-biometric').classList.add('hidden');
    $('btn-disable-lock').classList.add('hidden');
    $('btn-lock-now').classList.add('hidden');
    quickBtn.classList.add('hidden');
    noteEl.textContent = 'まず4桁パスコードを設定すると、続けてFace IDも登録できるようになります。';
  }
}

// ==================== TOAST ====================
let toastTimer = null;
function showToast(msg, duration = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
}

// ==================== TABS ====================
function switchTab(tabName) {
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));
  const panel = $(`tab-${tabName}`);
  const nav = document.querySelector(`.nav-item[data-tab="${tabName}"]`);
  if (panel) panel.classList.add('active');
  if (nav) nav.classList.add('active');

  if (tabName !== 'coach') {
    stopVoiceInput();
    stopSpeaking();
  }

  if (tabName === 'history') {
    renderCalendar();
    renderTimeline();
    renderMonthlySummary();
  } else if (tabName === 'profile') {
    loadProfileDoc(state.activeProfileDoc);
  } else if (tabName === 'settings') {
    populateVoiceSelect();
  }
}

// ==================== WRITE TAB ====================
function updateYearBadge() {
  const startYear = 2026;
  const curYear = Number(state.currentDate.slice(0, 4));
  const nth = Math.max(1, curYear - startYear + 1);
  $('year-progress-label').textContent = `人生のジャーナル · ${nth}年目 (${curYear}〜)`;
}

async function switchWriteDate(dateStr, closePicker = false) {
  if (!dateStr) return;
  if (state.dirty && dateStr !== state.currentDate) {
    const hasContent =
      $('entry-body').value.trim() ||
      state.entry.photos.length > 0 ||
      state.entry.mood;
    if (hasContent) {
      await saveCurrentEntry();
    }
  }
  await loadEntryForDate(dateStr);
  state.pickerYear = Number(dateStr.slice(0, 4));
  state.pickerMonth = Number(dateStr.slice(5, 7));
  if (closePicker) {
    toggleWriteDatePicker(false);
  } else if (state.pickerOpen) {
    renderWriteDatePicker();
  }
}

function populateWritePickerSelects() {
  const ySel = $('picker-year-select');
  const mSel = $('picker-month-select');
  const nowY = Number(getTodayStr().slice(0, 4));
  const minY = Math.min(2000, state.pickerYear);
  const maxY = Math.max(nowY + 1, state.pickerYear);

  ySel.innerHTML = '';
  for (let y = maxY; y >= minY; y--) {
    const opt = document.createElement('option');
    opt.value = String(y);
    opt.textContent = `${y}年`;
    ySel.appendChild(opt);
  }
  ySel.value = String(state.pickerYear);

  if (mSel.options.length === 0) {
    for (let m = 1; m <= 12; m++) {
      const opt = document.createElement('option');
      opt.value = String(m);
      opt.textContent = `${m}月`;
      mSel.appendChild(opt);
    }
  }
  mSel.value = String(state.pickerMonth);
}

function renderWriteDatePicker() {
  populateWritePickerSelects();
  const y = state.pickerYear;
  const m = state.pickerMonth;
  const ymStr = `${y}-${String(m).padStart(2, '0')}`;

  const entryDates = new Set(
    getAllJournalEntries()
      .filter((e) => e.date.startsWith(ymStr))
      .map((e) => e.date)
  );

  const grid = $('write-picker-grid');
  grid.innerHTML = '';

  const firstDow = new Date(y, m - 1, 1).getDay();
  const daysInMonth = new Date(y, m, 0).getDate();
  const today = getTodayStr();

  for (let i = 0; i < firstDow; i++) {
    const empty = document.createElement('div');
    empty.className = 'cal-cell empty';
    grid.appendChild(empty);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = `${ymStr}-${String(day).padStart(2, '0')}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cal-cell';
    if (dateStr === today) btn.classList.add('today');
    if (entryDates.has(dateStr)) btn.classList.add('has-entry');
    if (dateStr === state.currentDate) btn.classList.add('selected');

    btn.innerHTML = `<span>${day}</span>${entryDates.has(dateStr) ? '<span class="cal-dot"></span>' : ''}`;
    btn.addEventListener('click', () => switchWriteDate(dateStr, true));
    grid.appendChild(btn);
  }
}

function toggleWriteDatePicker(forceState = null) {
  const next = forceState === null ? !state.pickerOpen : Boolean(forceState);
  state.pickerOpen = next;
  const drawer = $('write-date-picker');
  const trigger = $('btn-date-display');
  drawer.classList.toggle('hidden', !next);
  trigger.setAttribute('aria-expanded', String(next));
  if (next) {
    state.pickerYear = Number(state.currentDate.slice(0, 4));
    state.pickerMonth = Number(state.currentDate.slice(5, 7));
    renderWriteDatePicker();
  }
}

async function loadEntryForDate(dateStr) {
  state.currentDate = dateStr;
  $('entry-date-input').value = dateStr;
  $('display-date-main').textContent = formatDateJa(dateStr);

  const today = getTodayStr();
  const wd = getWeekdayJa(dateStr);
  const rel = dateStr === today ? '今日' : dateStr === shiftDateStr(today, -1) ? '昨日' : '';
  $('display-date-meta').textContent = rel ? `${wd}曜日 · ${rel}` : `${wd}曜日`;
  updateYearBadge();

  const path = journalPathForDate(dateStr);
  const raw = storage.getFile(path);
  state.entry = raw
    ? parseDailyMarkdown(raw, dateStr)
    : {
        date: dateStr,
        weekday: wd,
        mood: '',
        energy: null,
        tags: [],
        summary: '',
        photos: [],
        body: ''
      };

  $('entry-body').value = state.entry.body;
  $('entry-summary').value = state.entry.summary;
  renderMoodAndEnergy();
  renderActiveTags();
  await renderEntryPhotos();
  renderOnThisDay(dateStr);

  state.dirty = false;
  setSaveIndicator(raw ? '保存済み' : '未記録', Boolean(raw));
}

function setSaveIndicator(text, isSaved = false) {
  const el = $('save-indicator');
  el.textContent = text;
  el.classList.toggle('saved', isSaved);
}

function markDirty() {
  state.dirty = true;
  setSaveIndicator('未保存の変更あり', false);
}

function renderMoodAndEnergy() {
  document.querySelectorAll('#mood-chips .chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mood === state.entry.mood);
  });
  document.querySelectorAll('#energy-dots .energy-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.energy) === state.entry.energy);
  });
}

function renderActiveTags() {
  const container = $('active-tags');
  container.innerHTML = '';
  for (const tag of state.entry.tags) {
    const span = document.createElement('span');
    span.className = 'tag-badge';
    span.innerHTML = `#${escapeHtml(tag)} <button type="button" aria-label="削除">×</button>`;
    span.querySelector('button').addEventListener('click', () => {
      state.entry.tags = state.entry.tags.filter((t) => t !== tag);
      renderActiveTags();
      markDirty();
    });
    container.appendChild(span);
  }
}

function addTag(rawTag) {
  const tag = rawTag.replace(/^#/, '').trim();
  if (!tag || state.entry.tags.includes(tag)) return;
  state.entry.tags.push(tag);
  renderActiveTags();
  markDirty();
}

async function renderEntryPhotos() {
  const grid = $('entry-photos-grid');
  grid.innerHTML = '';
  if (!state.entry.photos || state.entry.photos.length === 0) {
    grid.classList.add('hidden');
    return;
  }
  grid.classList.remove('hidden');

  for (const photoPath of state.entry.photos) {
    const wrap = document.createElement('div');
    wrap.className = 'photo-thumb';
    const img = document.createElement('img');
    img.alt = '日記の写真';
    img.src = (await storage.resolvePhotoUrl(photoPath)) || '';
    img.addEventListener('click', () => openPhotoModal(img.src));

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'photo-remove-btn';
    del.textContent = '×';
    del.title = 'この写真を外す';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      state.entry.photos = state.entry.photos.filter((p) => p !== photoPath);
      renderEntryPhotos();
      markDirty();
    });

    wrap.appendChild(img);
    wrap.appendChild(del);
    grid.appendChild(wrap);
  }
}

function openPhotoModal(src) {
  if (!src) return;
  $('photo-modal-img').src = src;
  $('photo-modal').classList.remove('hidden');
}

function closePhotoModal() {
  $('photo-modal').classList.add('hidden');
  $('photo-modal-img').src = '';
}

function renderOnThisDay(dateStr) {
  const mmdd = dateStr.slice(5); // MM-DD
  const curYear = dateStr.slice(0, 4);
  const matches = storage
    .listFiles('journal/')
    .filter((f) => {
      const m = f.path.match(/journal\/(\d{4})\/\d{2}\/\d{4}-(\d{2}-\d{2})\.md$/);
      return m && m[2] === mmdd && m[1] !== curYear;
    })
    .sort((a, b) => b.path.localeCompare(a.path));

  const card = $('on-this-day-card');
  const list = $('on-this-day-list');
  if (matches.length === 0) {
    card.classList.add('hidden');
    return;
  }

  card.classList.remove('hidden');
  list.innerHTML = '';
  for (const item of matches) {
    const m = item.path.match(/(\d{4}-\d{2}-\d{2})\.md$/);
    const parsed = parseDailyMarkdown(item.content, m ? m[1] : '');
    const yearsAgo = Number(curYear) - Number(parsed.date.slice(0, 4));
    const label = yearsAgo > 0 ? `${yearsAgo}年前の今日` : `${parsed.date}`;

    const div = document.createElement('div');
    div.className = 'on-this-day-item';
    div.innerHTML = `
      <div class="timeline-meta">
        <span class="timeline-date">${escapeHtml(parsed.date)}（${escapeHtml(label)}）</span>
        <span class="timeline-mood">${escapeHtml(parsed.mood || '')}</span>
      </div>
      <p class="timeline-excerpt">${escapeHtml(parsed.summary || parsed.body.slice(0, 110))}</p>
    `;
    div.addEventListener('click', () => loadEntryForDate(parsed.date));
    list.appendChild(div);
  }
}

async function saveCurrentEntry() {
  state.entry.date = state.currentDate;
  state.entry.weekday = getWeekdayJa(state.currentDate);
  state.entry.body = $('entry-body').value.trim();
  state.entry.summary = $('entry-summary').value.trim();

  if (!state.entry.body && state.entry.photos.length === 0 && !state.entry.mood) {
    showToast('何か一言でも書いてから保存してみてください');
    return;
  }

  const path = journalPathForDate(state.currentDate);
  const md = serializeDailyMarkdown(state.entry);
  const btn = $('btn-save-entry');
  btn.disabled = true;
  setSaveIndicator('保存中…', false);

  try {
    await storage.writeFile(path, md);
    state.dirty = false;
    setSaveIndicator('保存しました', true);
    showToast(`${formatDateJa(state.currentDate)} の日記を保存しました`);
  } catch (err) {
    setSaveIndicator('保存エラー', false);
    showToast(`保存に失敗しました: ${err.message}`, 4000);
  } finally {
    btn.disabled = false;
  }
}

// ==================== VOICE INPUT & NATURAL SPEECH (TTS) ====================
function getRankedJapaneseVoices() {
  if (!('speechSynthesis' in window)) return [];
  const voices = window.speechSynthesis.getVoices() || [];
  const jaVoices = voices.filter((v) => v.lang && v.lang.toLowerCase().startsWith('ja'));

  const scoreVoice = (v) => {
    const n = (v.name || '').toLowerCase();
    let score = 0;
    if (n.includes('natural')) score += 100;
    if (n.includes('online')) score += 60;
    if (n.includes('nanami')) score += 50;
    if (n.includes('keita')) score += 45;
    if (n.includes('google')) score += 40;
    if (n.includes('o-ren') || n.includes('kyoko') || n.includes('siri') || n.includes('hattori')) score += 35;
    if (n.includes('enhanced') || n.includes('premium')) score += 30;
    if (n.includes('haruka') || n.includes('ayumi') || n.includes('ichiro')) score -= 10;
    return score;
  };

  return jaVoices.sort((a, b) => scoreVoice(b) - scoreVoice(a));
}

function pickJapaneseVoice() {
  const ranked = getRankedJapaneseVoices();
  if (ranked.length === 0) return null;
  const savedName = loadSettings().voiceName;
  if (savedName) {
    const exact = ranked.find((v) => v.name === savedName);
    if (exact) return exact;
  }
  return ranked[0];
}

function populateVoiceSelect() {
  const sel = $('setting-voice-name');
  if (!sel) return;
  const saved = loadSettings().voiceName;
  const ranked = getRankedJapaneseVoices();
  sel.innerHTML = '<option value="">自動（一番自然な日本語音声を優先）</option>';
  for (const v of ranked) {
    const opt = document.createElement('option');
    opt.value = v.name;
    const tag = /natural|online|google|enhanced|premium/i.test(v.name) ? ' ★自然' : '';
    opt.textContent = `${v.name}${tag}`;
    sel.appendChild(opt);
  }
  if (saved && ranked.some((v) => v.name === saved)) {
    sel.value = saved;
  } else {
    sel.value = '';
  }
}

function updateVoiceDock(mode, text = '') {
  const dock = $('voice-dock');
  const dot = $('voice-dock-dot');
  const label = $('voice-dock-text');
  const stopBtn = $('btn-stop-speaking');
  const talkBtn = $('btn-voice-bargein');

  if (!dock) return;

  if (mode === 'hidden') {
    dock.classList.add('hidden');
    dock.classList.remove('listening');
    return;
  }

  dock.classList.remove('hidden');
  dock.classList.toggle('listening', mode === 'listening');
  dot.className = 'pulse-dot ' + (mode === 'listening' ? 'listen-dot' : mode === 'idle' ? 'idle-dot' : 'ai-dot');
  label.textContent = text;

  if (mode === 'speaking') {
    stopBtn.classList.remove('hidden');
    stopBtn.textContent = '⏹️ 読み上げを止める';
    talkBtn.classList.remove('hidden');
    talkBtn.textContent = '🎙️ 遮って話す';
  } else if (mode === 'listening') {
    stopBtn.classList.remove('hidden');
    stopBtn.textContent = '⏹️ 聞くのを止める';
    talkBtn.classList.add('hidden');
  } else if (mode === 'thinking') {
    stopBtn.classList.add('hidden');
    talkBtn.classList.add('hidden');
  } else {
    // idle in voice chat mode
    stopBtn.classList.add('hidden');
    talkBtn.classList.remove('hidden');
    talkBtn.textContent = '🎙️ いま話す';
  }
}

function cleanTextForSpeech(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/(\d{4})-0?(\d{1,2})-0?(\d{1,2})/g, '$1年$2月$3日')
    .replace(/[#*_`~>|]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[🌙✨🔥☕🌫️🫧🌧️✦🧭💬📊📝🎙️🔊⏹️📷📅⚙️✍️📦☁️]/gu, '')
    .replace(/[（(][^）)]{0,12}[）)]/g, (m) => m.replace(/[（()）]/g, ''))
    .replace(/\n+/g, '。')
    .replace(/。{2,}/g, '。')
    .trim();
}

function splitIntoSpeechChunks(text) {
  const cleaned = cleanTextForSpeech(text);
  if (!cleaned) return [];
  const rawParts = cleaned.match(/[^。！？!?]+[。！？!?]?/g) || [cleaned];
  const chunks = [];
  for (const part of rawParts) {
    const s = part.trim();
    if (!s) continue;
    if (s.length > 90 && s.includes('、')) {
      const subs = s.match(/[^、]+、?/g) || [s];
      let buf = '';
      for (const sub of subs) {
        if ((buf + sub).length > 80 && buf) {
          chunks.push(buf.trim());
          buf = sub;
        } else {
          buf += sub;
        }
      }
      if (buf.trim()) chunks.push(buf.trim());
    } else {
      chunks.push(s);
    }
  }
  return chunks;
}

function stopSpeaking(keepIdleDock = true) {
  state.speechSessionId += 1;
  state.isSpeaking = false;
  clearTimeout(state.speechPauseTimer);
  clearTimeout(state.autoListenTimer);
  if ('speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch {}
  }
  if (state.voiceChatMode && keepIdleDock && !state.recognition && !state.chatBusy) {
    updateVoiceDock('idle', '待機中 · 「いま話す」を押すと続きを話せます');
  } else if (!state.voiceChatMode && !state.recognition) {
    updateVoiceDock('hidden');
  }
}

function speakText(text, { onComplete } = {}) {
  if (!('speechSynthesis' in window)) {
    showToast('このブラウザでは音声読み上げが利用できません');
    return;
  }
  const chunks = splitIntoSpeechChunks(text);
  if (chunks.length === 0) return;

  stopSpeaking(false);
  const sessionId = state.speechSessionId;
  state.isSpeaking = true;

  const voice = pickJapaneseVoice();
  const rate = loadSettings().voiceRate || 1.0;

  updateVoiceDock('speaking', 'AIが話しています…（いつでも止められます）');

  let idx = 0;
  const speakNext = () => {
    if (sessionId !== state.speechSessionId) return;
    if (idx >= chunks.length) {
      state.isSpeaking = false;
      if (typeof onComplete === 'function') {
        onComplete();
      } else if (state.voiceChatMode) {
        updateVoiceDock('idle', '待機中 · 「いま話す」を押すと続きを話せます');
      } else {
        updateVoiceDock('hidden');
      }
      return;
    }

    const utter = new SpeechSynthesisUtterance(chunks[idx]);
    utter.lang = 'ja-JP';
    utter.rate = rate;
    utter.pitch = 1.0;
    if (voice) utter.voice = voice;

    utter.onend = () => {
      if (sessionId !== state.speechSessionId) return;
      idx += 1;
      state.speechPauseTimer = setTimeout(speakNext, 140);
    };

    utter.onerror = (e) => {
      if (sessionId !== state.speechSessionId) return;
      if (e.error === 'interrupted' || e.error === 'canceled') return;
      state.isSpeaking = false;
      if (state.voiceChatMode) {
        updateVoiceDock('idle', '読み上げを中断しました');
      } else {
        updateVoiceDock('hidden');
      }
    };

    window.speechSynthesis.speak(utter);
  };

  speakNext();
}

function startVoiceConversationListen() {
  if (!state.voiceChatMode) return;
  if (!$('tab-coach').classList.contains('active')) return;
  if (state.chatBusy || state.recognition) return;
  toggleVoiceInput('chat');
}

function toggleVoiceInput(target) {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    showToast('このブラウザでは音声認識APIが非対応です。iPhoneキーボード右下のマイクボタンから音声入力できます。', 4500);
    return;
  }

  if (state.recognition) {
    stopVoiceInput();
    return;
  }

  stopSpeaking(false);

  const rec = new SpeechRecognition();
  rec.lang = 'ja-JP';
  const autoSendChat = target === 'chat' && state.voiceChatMode;
  rec.continuous = !autoSendChat;
  rec.interimResults = true;
  state.recognition = rec;
  state.voiceTarget = target;

  let collectedFinal = '';
  let manuallyStopped = false;
  rec._markManualStop = () => { manuallyStopped = true; };

  if (target === 'editor') {
    $('btn-voice-input').classList.add('recording');
    $('voice-label').textContent = '録音中';
    $('voice-live-banner').classList.remove('hidden');
    $('voice-interim-text').textContent = '聞いています… そのまま話しかけてください';
  } else {
    $('btn-chat-voice').classList.add('recording');
    $('btn-chat-voice').textContent = '⏹️';
    updateVoiceDock(
      'listening',
      autoSendChat
        ? '聞いています… そのまま話しかけてください'
        : '音声入力中… 話しかけてください'
    );
  }

  rec.onresult = (event) => {
    let interim = '';
    let finalText = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const t = event.results[i][0].transcript;
      if (event.results[i].isFinal) finalText += t;
      else interim += t;
    }

    if (target === 'editor') {
      if (interim) $('voice-interim-text').textContent = interim;
      if (finalText) {
        const ta = $('entry-body');
        const sep = ta.value && !ta.value.endsWith('\n') ? '\n' : '';
        ta.value = ta.value + sep + finalText.trim();
        markDirty();
      }
    } else {
      const preview = (collectedFinal + interim).trim();
      if (preview) updateVoiceDock('listening', `「${preview}」`);
      if (finalText) {
        collectedFinal += finalText.trim() + ' ';
        if (!autoSendChat) {
          const ci = $('chat-input');
          ci.value = (ci.value ? ci.value + ' ' : '') + finalText.trim();
          autoResizeChatInput();
        }
      }
    }
  };

  rec.onerror = (e) => {
    const errCode = e.error;
    stopVoiceInput(true);
    if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
      showToast('マイクの使用を許可すると音声会話ができます', 4000);
    } else if (errCode === 'no-speech' && state.voiceChatMode) {
      updateVoiceDock('idle', '声が聞き取れませんでした · 「いま話す」で再開できます');
    } else if (errCode !== 'aborted' && errCode !== 'no-speech') {
      showToast(`音声入力を終了しました (${errCode})`);
    }
  };

  rec.onend = () => {
    const spoken = collectedFinal.trim();
    stopVoiceInput(true);
    if (autoSendChat && spoken && !manuallyStopped) {
      sendChatMessage(spoken);
    } else if (state.voiceChatMode && !state.chatBusy && !state.isSpeaking) {
      updateVoiceDock('idle', '待機中 · 「いま話す」を押すと会話できます');
    }
  };

  try {
    rec.start();
  } catch {
    stopVoiceInput(true);
  }
}

function stopVoiceInput(fromEndEvent = false) {
  if (state.recognition) {
    const r = state.recognition;
    state.recognition = null;
    if (!fromEndEvent && r._markManualStop) r._markManualStop();
    try { r.stop(); } catch {}
  }
  $('btn-voice-input').classList.remove('recording');
  $('voice-label').textContent = '口述';
  $('voice-live-banner').classList.add('hidden');
  $('btn-chat-voice').classList.remove('recording');
  $('btn-chat-voice').textContent = '🎙️';
  if (!state.isSpeaking && !state.chatBusy) {
    if (state.voiceChatMode) {
      updateVoiceDock('idle', '待機中 · 「いま話す」を押すと会話できます');
    } else {
      updateVoiceDock('hidden');
    }
  }
}

// ==================== #7: GEMINI AUDIO RECORDING DIARY ====================
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('音声データの変換に失敗しました'));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const idx = dataUrl.indexOf(',');
      resolve(idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl);
    };
    reader.readAsDataURL(blob);
  });
}

function formatElapsed(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function cleanupAudioRecorderUI() {
  clearInterval(state.audioTimerId);
  state.audioTimerId = null;
  if (state.mediaStream) {
    state.mediaStream.getTracks().forEach((t) => t.stop());
    state.mediaStream = null;
  }
  state.mediaRecorder = null;
  $('btn-audio-diary').classList.remove('recording');
  $('audio-diary-label').textContent = '録音日記';
  $('audio-record-banner').classList.add('hidden');
}

async function startAudioDiaryRecording() {
  if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
    finishAudioDiaryRecording();
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    showToast('このブラウザでは録音機能に対応していません。「口述」をお試しください。', 4000);
    return;
  }

  stopVoiceInput();
  stopSpeaking(false);

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
    const supportedMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const recorder = supportedMime
      ? new MediaRecorder(stream, { mimeType: supportedMime })
      : new MediaRecorder(stream);

    state.mediaStream = stream;
    state.mediaRecorder = recorder;
    state.audioChunks = [];
    state.audioCanceled = false;
    state.audioStartedAt = Date.now();

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) state.audioChunks.push(ev.data);
    };

    recorder.onstop = async () => {
      const canceled = state.audioCanceled;
      const chunks = state.audioChunks.slice();
      const recMime = recorder.mimeType || supportedMime || 'audio/webm';
      cleanupAudioRecorderUI();

      if (canceled || chunks.length === 0) return;

      const blob = new Blob(chunks, { type: recMime });
      showToast('Geminiが録音を聞き取って日記にまとめています…', 5000);
      $('btn-audio-diary').disabled = true;

      try {
        const audioBase64 = await blobToBase64(blob);
        const res = await transcribeAudioToDiary({
          audioBase64,
          mimeType: recMime,
          dateStr: state.currentDate
        });

        const ta = $('entry-body');
        const existing = ta.value.trim();
        if (res.body) {
          ta.value = existing ? `${existing}\n\n${res.body}` : res.body;
        }
        if (res.summary && !$('entry-summary').value.trim()) {
          $('entry-summary').value = res.summary;
        }
        if (res.mood && !state.entry.mood) {
          state.entry.mood = res.mood;
          renderMoodAndEnergy();
        }
        if (Array.isArray(res.tags)) {
          res.tags.forEach(addTag);
        }
        markDirty();
        showToast('録音から日記を作成しました！確認して「保存する」を押してください', 4500);
      } catch (err) {
        if (err.message === 'NO_API_KEY') {
          showToast('「設定」タブでGemini APIキーを登録してください', 3500);
          switchTab('settings');
        } else {
          showToast(`録音日記エラー: ${err.message}`, 4500);
        }
      } finally {
        $('btn-audio-diary').disabled = false;
      }
    };

    recorder.start(500);
    $('btn-audio-diary').classList.add('recording');
    $('audio-diary-label').textContent = '録音中';
    $('audio-record-timer').textContent = '00:00';
    $('audio-record-banner').classList.remove('hidden');

    state.audioTimerId = setInterval(() => {
      const sec = Math.floor((Date.now() - state.audioStartedAt) / 1000);
      $('audio-record-timer').textContent = formatElapsed(sec);
    }, 500);
  } catch (err) {
    cleanupAudioRecorderUI();
    showToast(`マイクの起動に失敗しました: ${err.message}`, 4000);
  }
}

function finishAudioDiaryRecording() {
  if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
    state.audioCanceled = false;
    state.mediaRecorder.stop();
  }
}

function cancelAudioDiaryRecording() {
  if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
    state.audioCanceled = true;
    state.mediaRecorder.stop();
    showToast('録音をキャンセルしました');
  } else {
    cleanupAudioRecorderUI();
  }
}

// ==================== AI POLISH ====================
async function handleAiPolish() {
  const note = $('entry-body').value.trim();
  if (!note) {
    showToast('先にメモや一言を入力してください');
    return;
  }
  const btn = $('btn-ai-polish');
  btn.disabled = true;
  showToast('AIがメモを読みやすく整えています…');
  try {
    const res = await polishRoughNote({ note, dateStr: state.currentDate });
    if (res.body) $('entry-body').value = res.body;
    if (res.summary && !$('entry-summary').value.trim()) {
      $('entry-summary').value = res.summary;
    }
    if (res.mood && !state.entry.mood) {
      state.entry.mood = res.mood;
      renderMoodAndEnergy();
    }
    if (Array.isArray(res.tags)) {
      res.tags.forEach(addTag);
    }
    markDirty();
    showToast('メモを整えました！内容を確認して「保存する」を押してください');
  } catch (err) {
    if (err.message === 'NO_API_KEY') {
      showToast('「設定」タブでGemini APIキーを登録するとAI整理が使えます', 4000);
      switchTab('settings');
    } else {
      showToast(`AI整理エラー: ${err.message}`, 4000);
    }
  } finally {
    btn.disabled = false;
  }
}

// ==================== AI COACH CHAT ====================
function renderChatMessages() {
  const box = $('chat-messages');
  box.innerHTML = '';

  if (state.chatHistory.length === 0) {
    const settings = loadSettings();
    const intro = settings.geminiApiKey
      ? 'こんばんは。今日の出来事や今の気分、気になっていることなど、何でも気軽に話しかけてくださいね。溜まった日記やプロフィールも踏まえて伴走します。'
      : 'こんばんは！ここはAIパートナーと対話する場所です。\n\n「設定」タブで **Gemini APIキー**（Googleアカウントで無料取得可）を登録すると、過去の日記を参照した相談・コーチング・会話からの自動日記まとめが使えます。';
    appendBubble('assistant', intro);
    return;
  }

  for (const m of state.chatHistory) {
    appendBubble(m.role, m.text);
  }
  box.scrollTop = box.scrollHeight;
}

function appendBubble(role, text, showSpeakBtn = true) {
  const box = $('chat-messages');
  const div = document.createElement('div');
  div.className = `chat-bubble ${role}`;
  div.innerHTML = renderSimpleMarkdown(text);
  if (role === 'assistant' && showSpeakBtn) {
    const speakBtn = document.createElement('button');
    speakBtn.type = 'button';
    speakBtn.className = 'bubble-speak-btn';
    speakBtn.textContent = '🔊 声で聴く';
    speakBtn.addEventListener('click', () => speakText(text));
    div.appendChild(speakBtn);
  }
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
  return div;
}

function autoResizeChatInput() {
  const ta = $('chat-input');
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, 120) + 'px';
}

async function sendChatMessage(customText = null) {
  if (state.chatBusy) return;
  const input = $('chat-input');
  const text = (customText ?? input.value).trim();
  if (!text) return;

  input.value = '';
  autoResizeChatInput();

  if (state.chatHistory.length === 0) {
    $('chat-messages').innerHTML = '';
  }

  state.chatHistory.push({ role: 'user', text });
  appendBubble('user', text);

  state.chatBusy = true;
  $('btn-chat-send').disabled = true;
  if (state.voiceChatMode) {
    updateVoiceDock('thinking', '過去の日記を確認しながら考えています…');
  }
  const thinkingBubble = appendBubble('assistant', '過去の日記を確認しながら考えています…', false);

  try {
    const reply = await chatWithPartner({
      history: state.chatHistory.slice(0, -1),
      message: text,
      mode: state.aiMode,
      storage,
      voiceMode: state.voiceChatMode
    });
    thinkingBubble.innerHTML = renderSimpleMarkdown(reply);
    const speakBtn = document.createElement('button');
    speakBtn.type = 'button';
    speakBtn.className = 'bubble-speak-btn';
    speakBtn.textContent = '🔊 声で聴く';
    speakBtn.addEventListener('click', () => speakText(reply));
    thinkingBubble.appendChild(speakBtn);

    state.chatHistory.push({ role: 'assistant', text: reply });
    if (state.voiceChatMode) {
      speakText(reply, {
        onComplete: () => {
          if (state.voiceChatMode && $('tab-coach').classList.contains('active')) {
            updateVoiceDock('idle', '続けて話しかけられます…');
            state.autoListenTimer = setTimeout(() => {
              startVoiceConversationListen();
            }, 450);
          }
        }
      });
    }
  } catch (err) {
    if (err.message === 'NO_API_KEY') {
      thinkingBubble.innerHTML = renderSimpleMarkdown(
        'Gemini APIキーが未設定です。「設定」タブでキーを登録すると、ここで会話できるようになります。'
      );
    } else {
      thinkingBubble.innerHTML = renderSimpleMarkdown(`通信エラーが発生しました：${err.message}`);
    }
    if (state.voiceChatMode) {
      updateVoiceDock('idle', 'エラーが発生しました · 「いま話す」で再試行できます');
    }
  } finally {
    state.chatBusy = false;
    $('btn-chat-send').disabled = false;
    $('chat-messages').scrollTop = $('chat-messages').scrollHeight;
  }
}

async function handleChatToDiary() {
  if (state.chatHistory.length === 0) {
    showToast('先にAIと少し会話してからまとめてみてください');
    return;
  }
  const btn = $('btn-chat-to-diary');
  btn.disabled = true;
  showToast('会話を今日の日記にまとめています…');
  try {
    const today = getTodayStr();
    const res = await summarizeChatToDiary({ history: state.chatHistory, dateStr: today });
    await loadEntryForDate(today);

    const existing = $('entry-body').value.trim();
    const timeLabel = new Date().toTimeString().slice(0, 5);
    const mergedBody = existing
      ? `${existing}\n\n### 会話メモ（${timeLabel}）\n${res.body || ''}`
      : res.body || '';

    $('entry-body').value = mergedBody;
    if (res.summary && !$('entry-summary').value.trim()) {
      $('entry-summary').value = res.summary;
    }
    if (res.mood && !state.entry.mood) {
      state.entry.mood = res.mood;
      renderMoodAndEnergy();
    }
    if (Array.isArray(res.tags)) {
      res.tags.forEach(addTag);
    }
    markDirty();
    switchTab('write');
    showToast('会話から今日の日記を作成しました！確認して「保存する」を押してください', 4000);
  } catch (err) {
    if (err.message === 'NO_API_KEY') {
      showToast('「設定」タブでGemini APIキーを登録してください', 3500);
      switchTab('settings');
    } else {
      showToast(`まとめエラー: ${err.message}`, 4000);
    }
  } finally {
    btn.disabled = false;
  }
}

// ==================== CALENDAR & TIMELINE ====================
function getAllJournalEntries() {
  return storage
    .listFiles('journal/')
    .map((f) => {
      const m = f.path.match(/(\d{4}-\d{2}-\d{2})\.md$/);
      if (!m) return null;
      return parseDailyMarkdown(f.content, m[1]);
    })
    .filter(Boolean)
    .sort((a, b) => b.date.localeCompare(a.date));
}

function renderCalendar() {
  const y = state.calYear;
  const m = state.calMonth;
  const ymStr = `${y}-${String(m).padStart(2, '0')}`;
  $('calendar-title').textContent = `${y}年${m}月`;

  const entryDates = new Set(
    getAllJournalEntries()
      .filter((e) => e.date.startsWith(ymStr))
      .map((e) => e.date)
  );
  $('calendar-month-count').textContent = `この月の記録：${entryDates.size}日`;

  const grid = $('calendar-grid');
  grid.innerHTML = '';

  const firstDow = new Date(y, m - 1, 1).getDay();
  const daysInMonth = new Date(y, m, 0).getDate();
  const today = getTodayStr();

  for (let i = 0; i < firstDow; i++) {
    const empty = document.createElement('div');
    empty.className = 'cal-cell empty';
    grid.appendChild(empty);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = `${ymStr}-${String(day).padStart(2, '0')}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cal-cell';
    if (dateStr === today) btn.classList.add('today');
    if (entryDates.has(dateStr)) btn.classList.add('has-entry');
    if (dateStr === state.currentDate) btn.classList.add('selected');

    btn.innerHTML = `<span>${day}</span>${entryDates.has(dateStr) ? '<span class="cal-dot"></span>' : ''}`;
    btn.addEventListener('click', async () => {
      await loadEntryForDate(dateStr);
      switchTab('write');
    });
    grid.appendChild(btn);
  }
}

function renderMonthlySummary() {
  const ymStr = `${state.calYear}-${String(state.calMonth).padStart(2, '0')}`;
  const path = `summaries/monthly/${ymStr}.md`;
  const raw = storage.getFile(path);
  const card = $('monthly-summary-card');
  if (!raw.trim()) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  $('monthly-summary-title').textContent = `${state.calYear}年${state.calMonth}月の振り返りサマリー`;
  const stripped = raw.replace(/^---\n[\s\S]*?\n---\n?/, '');
  $('monthly-summary-body').innerHTML = renderSimpleMarkdown(stripped);
}

async function handleGenerateMonthlySummary() {
  const ymStr = `${state.calYear}-${String(state.calMonth).padStart(2, '0')}`;
  const entries = getAllJournalEntries()
    .filter((e) => e.date.startsWith(ymStr))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (entries.length === 0) {
    showToast(`${state.calYear}年${state.calMonth}月の日記がまだありません`);
    return;
  }

  const btn = $('btn-generate-monthly');
  btn.disabled = true;
  showToast(`${state.calYear}年${state.calMonth}月のサマリーをAIが作成中…`);
  try {
    const md = await generateMonthlySummary({ yearMonth: ymStr, entries, storage });
    await storage.writeFile(`summaries/monthly/${ymStr}.md`, md.trim() + '\n');
    renderMonthlySummary();
    showToast('月次サマリーを作成・保存しました！');
  } catch (err) {
    if (err.message === 'NO_API_KEY') {
      showToast('「設定」タブでGemini APIキーを登録してください', 3500);
      switchTab('settings');
    } else {
      showToast(`サマリー作成エラー: ${err.message}`, 4000);
    }
  } finally {
    btn.disabled = false;
  }
}

function renderTimeline() {
  const q = $('history-search').value.trim().toLowerCase();
  const entries = getAllJournalEntries().filter((e) => {
    if (!q) return true;
    const hay = `${e.date} ${e.mood} ${e.summary} ${e.tags.join(' ')} ${e.body}`.toLowerCase();
    return hay.includes(q);
  });

  const list = $('timeline-list');
  list.innerHTML = '';

  if (entries.length === 0) {
    list.innerHTML = `<p class="muted-text">${q ? '一致する日記が見つかりませんでした。' : 'まだ日記がありません。「書く」タブから最初の一言を残してみましょう。'}</p>`;
    return;
  }

  for (const e of entries.slice(0, 200)) {
    const item = document.createElement('div');
    item.className = 'timeline-item';
    const preview = e.summary || e.body.replace(/\n+/g, ' ').slice(0, 120) || '（写真のみ）';
    const photoBadge = e.photos.length > 0 ? ` 📷${e.photos.length}` : '';
    const tagsHtml = e.tags.map((t) => `<span class="timeline-tag">#${escapeHtml(t)}</span>`).join('');

    item.innerHTML = `
      <div class="timeline-meta">
        <span class="timeline-date">${escapeHtml(e.date)}（${escapeHtml(e.weekday)}）${photoBadge}</span>
        <span class="timeline-mood">${escapeHtml(e.mood || '')}${e.energy ? ` · ⚡${e.energy}` : ''}</span>
      </div>
      <p class="timeline-excerpt">${escapeHtml(preview)}</p>
      ${tagsHtml ? `<div class="timeline-tags">${tagsHtml}</div>` : ''}
    `;
    item.addEventListener('click', async () => {
      await loadEntryForDate(e.date);
      switchTab('write');
    });
    list.appendChild(item);
  }
}

// ==================== PROFILE TAB ====================
function loadProfileDoc(docPath) {
  state.activeProfileDoc = docPath;
  state.profileUndoSnapshot = null;
  $('btn-undo-profile').classList.add('hidden');
  $('profile-doc-path').textContent = docPath;
  $('profile-textarea').value = storage.getFile(docPath);
  $('profile-save-indicator').textContent = '同期済み';
  $('profile-save-indicator').classList.add('saved');

  document.querySelectorAll('#profile-subtabs .subtab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.doc === docPath);
  });
}

async function handleAiUpdateProfile() {
  const btn = $('btn-ai-update-profile');
  const prevText = $('profile-textarea').value;
  btn.disabled = true;
  showToast('過去の日記をまとめて分析し、更新案を作成しています…（10〜20秒ほどかかります）', 7000);

  try {
    const updated = await generateProfileUpdateFromDiaries({
      docPath: state.activeProfileDoc,
      currentContent: prevText,
      storage
    });
    state.profileUndoSnapshot = prevText;
    $('profile-textarea').value = updated;
    $('btn-undo-profile').classList.remove('hidden');
    $('profile-save-indicator').textContent = 'AI更新案を作成（未保存）';
    $('profile-save-indicator').classList.remove('saved');
    showToast('更新案を作成しました！内容を確認して「保存する」を押してください', 4500);
  } catch (err) {
    if (err.message === 'NO_API_KEY') {
      showToast('「設定」タブでGemini APIキーを登録してください', 3500);
      switchTab('settings');
    } else {
      showToast(`自動分析エラー: ${err.message}`, 4500);
    }
  } finally {
    btn.disabled = false;
  }
}

async function handleInsightPhotoUpload(file) {
  if (!file) return;
  showToast('写真を読み取って気づきを整理しています…', 5000);
  try {
    const dataUrl = await compressImageFile(file, 1600, 0.86);
    const today = getTodayStr();
    const res = await extractInsightFromImage({ imageDataUrl: dataUrl, dateStr: today });

    // Switch to insights.md so the user sees it appended cleanly
    if (state.activeProfileDoc !== 'profile/insights.md') {
      loadProfileDoc('profile/insights.md');
    }

    const prevText = $('profile-textarea').value;
    state.profileUndoSnapshot = prevText;
    $('btn-undo-profile').classList.remove('hidden');

    const block = [
      '',
      `### ${today}｜${res.title || '写真メモからの気づき'}`,
      res.quote ? `> ${res.quote}` : '',
      res.takeaway ? `- **学び・気づき**: ${res.takeaway}` : ''
    ].filter(Boolean).join('\n');

    $('profile-textarea').value = prevText.trimEnd() + '\n' + block + '\n';
    $('profile-save-indicator').textContent = '写真から追記（未保存）';
    $('profile-save-indicator').classList.remove('saved');
    showToast('本・メモ写真から気づきを取り込みました！「保存する」で確定します', 4500);
  } catch (err) {
    if (err.message === 'NO_API_KEY') {
      showToast('「設定」タブでGemini APIキーを登録してください', 3500);
      switchTab('settings');
    } else {
      showToast(`写真読み取りエラー: ${err.message}`, 4500);
    }
  }
}

async function saveProfileDoc() {
  const btn = $('btn-save-profile');
  btn.disabled = true;
  try {
    await storage.writeFile(state.activeProfileDoc, $('profile-textarea').value);
    $('profile-save-indicator').textContent = '保存しました';
    $('profile-save-indicator').classList.add('saved');
    showToast(`${state.activeProfileDoc} を保存しました`);
  } catch (err) {
    showToast(`保存エラー: ${err.message}`, 4000);
  } finally {
    btn.disabled = false;
  }
}

// ==================== SETTINGS TAB ====================
function populateSettingsForm() {
  const s = loadSettings();
  $('setting-gemini-key').value = s.geminiApiKey;
  const sel = $('setting-gemini-model');
  if (s.geminiModel && !Array.from(sel.options).some((o) => o.value === s.geminiModel)) {
    const opt = document.createElement('option');
    opt.value = s.geminiModel;
    opt.textContent = s.geminiModel;
    sel.appendChild(opt);
  }
  sel.value = s.geminiModel;
  $('setting-voice-rate').value = String(s.voiceRate || 1.0);
  $('voice-rate-value').textContent = Number(s.voiceRate || 1.0).toFixed(2).replace(/0$/, '');
  populateVoiceSelect();
  $('setting-storage-mode').value = s.storageMode;
  $('setting-gh-owner').value = s.ghOwner;
  $('setting-gh-repo').value = s.ghRepo;
  $('setting-gh-branch').value = s.ghBranch || 'main';
  $('setting-gh-token').value = s.ghToken;
}

async function initStorageAndRefresh() {
  const pill = $('sync-status-pill');
  const label = $('sync-status-text');
  pill.classList.remove('connected', 'error');
  label.textContent = '読み込み中…';

  try {
    const info = await storage.init();
    pill.classList.add('connected');
    label.textContent = info.label;
    await loadEntryForDate(state.currentDate);
    loadProfileDoc(state.activeProfileDoc);
    renderChatMessages();
  } catch (err) {
    pill.classList.add('error');
    label.textContent = '接続エラー';
    showToast(err.message, 4500);
  }
}

// ==================== EVENT WIRING ====================
function bindEvents() {
  // Bottom Nav
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Tap sync pill to refresh latest data from local/GitHub
  $('sync-status-pill').style.cursor = 'pointer';
  $('sync-status-pill').addEventListener('click', async () => {
    showToast('最新の日記データを再読み込みしています…');
    await initStorageAndRefresh();
    if ($('tab-history').classList.contains('active')) {
      renderCalendar();
      renderTimeline();
      renderMonthlySummary();
    }
    showToast('最新状態に同期しました');
  });

  // Date controls
  $('btn-prev-day').addEventListener('click', () => switchWriteDate(shiftDateStr(state.currentDate, -1)));
  $('btn-next-day').addEventListener('click', () => switchWriteDate(shiftDateStr(state.currentDate, 1)));
  $('btn-jump-today').addEventListener('click', () => switchWriteDate(getTodayStr(), true));
  $('btn-date-display').addEventListener('click', () => toggleWriteDatePicker());
  $('btn-close-picker').addEventListener('click', () => toggleWriteDatePicker(false));

  document.querySelectorAll('#write-date-picker .quick-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const shift = Number(btn.dataset.shift || 0);
      switchWriteDate(shiftDateStr(getTodayStr(), shift), true);
    });
  });

  $('btn-picker-prev-month').addEventListener('click', () => {
    state.pickerMonth -= 1;
    if (state.pickerMonth < 1) { state.pickerMonth = 12; state.pickerYear -= 1; }
    renderWriteDatePicker();
  });

  $('btn-picker-next-month').addEventListener('click', () => {
    state.pickerMonth += 1;
    if (state.pickerMonth > 12) { state.pickerMonth = 1; state.pickerYear += 1; }
    renderWriteDatePicker();
  });

  $('picker-year-select').addEventListener('change', (e) => {
    state.pickerYear = Number(e.target.value);
    renderWriteDatePicker();
  });

  $('picker-month-select').addEventListener('change', (e) => {
    state.pickerMonth = Number(e.target.value);
    renderWriteDatePicker();
  });

  $('entry-date-input').addEventListener('change', (e) => {
    if (e.target.value) switchWriteDate(e.target.value, true);
  });

  // Mood & Energy
  document.querySelectorAll('#mood-chips .chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.entry.mood = state.entry.mood === btn.dataset.mood ? '' : btn.dataset.mood;
      renderMoodAndEnergy();
      markDirty();
    });
  });

  document.querySelectorAll('#energy-dots .energy-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = Number(btn.dataset.energy);
      state.entry.energy = state.entry.energy === val ? null : val;
      renderMoodAndEnergy();
      markDirty();
    });
  });

  // Editor fields
  $('entry-body').addEventListener('input', markDirty);
  $('entry-summary').addEventListener('input', markDirty);

  $('entry-tag-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTag(e.target.value);
      e.target.value = '';
    }
  });

  document.querySelectorAll('#suggested-tags .tag-suggest').forEach((btn) => {
    btn.addEventListener('click', () => addTag(btn.dataset.tag));
  });

  // Photo upload
  $('photo-file-input').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    showToast(`写真を処理しています（${files.length}枚）…`);
    try {
      for (const f of files) {
        const assetPath = await storage.savePhoto(state.currentDate, f);
        state.entry.photos.push(assetPath);
      }
      await renderEntryPhotos();
      markDirty();
      showToast('写真を追加しました！「保存する」で日記に紐づきます');
    } catch (err) {
      showToast(`写真追加エラー: ${err.message}`, 4000);
    }
  });

  // Voice, Audio Diary & AI polish & Save
  $('btn-audio-diary').addEventListener('click', startAudioDiaryRecording);
  $('btn-audio-finish').addEventListener('click', finishAudioDiaryRecording);
  $('btn-audio-cancel').addEventListener('click', cancelAudioDiaryRecording);
  $('btn-voice-input').addEventListener('click', () => toggleVoiceInput('editor'));
  $('btn-voice-stop').addEventListener('click', stopVoiceInput);
  $('btn-ai-polish').addEventListener('click', handleAiPolish);
  $('btn-save-entry').addEventListener('click', saveCurrentEntry);

  $('btn-talk-about-today').addEventListener('click', async () => {
    if (state.dirty) await saveCurrentEntry();
    const body = $('entry-body').value.trim();
    switchTab('coach');
    if (body) {
      sendChatMessage(`${formatDateJa(state.currentDate)}の日記について話したいです：\n\n${body}`);
    } else {
      $('chat-input').focus();
    }
  });

  // Keyboard shortcut Ctrl/Cmd + S
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if ($('tab-write').classList.contains('active')) saveCurrentEntry();
      else if ($('tab-profile').classList.contains('active')) saveProfileDoc();
    }
  });

  // Coach Tab
  document.querySelectorAll('#ai-mode-pills .mode-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.aiMode = btn.dataset.mode;
      document.querySelectorAll('#ai-mode-pills .mode-pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  $('btn-voice-chat-mode').addEventListener('click', () => {
    state.voiceChatMode = !state.voiceChatMode;
    const btn = $('btn-voice-chat-mode');
    btn.classList.toggle('active', state.voiceChatMode);
    btn.setAttribute('aria-pressed', String(state.voiceChatMode));
    btn.textContent = state.voiceChatMode ? '🎙️ 音声会話中（終了）' : '🔊 音声会話 OFF';
    if (!state.voiceChatMode) {
      stopVoiceInput();
      stopSpeaking(false);
      updateVoiceDock('hidden');
    } else {
      // Turn ON -> immediately start listening so conversation begins right away!
      startVoiceConversationListen();
    }
  });

  $('btn-stop-speaking').addEventListener('click', () => {
    stopVoiceInput();
    stopSpeaking(true);
  });

  $('btn-voice-bargein').addEventListener('click', () => {
    stopSpeaking(false);
    toggleVoiceInput('chat');
  });

  $('btn-clear-chat').addEventListener('click', () => {
    stopVoiceInput();
    stopSpeaking(true);
    state.chatHistory = [];
    renderChatMessages();
  });

  document.querySelectorAll('#chat-quick-prompts .quick-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.modeOverride) {
        state.aiMode = btn.dataset.modeOverride;
        document.querySelectorAll('#ai-mode-pills .mode-pill').forEach((b) => {
          b.classList.toggle('active', b.dataset.mode === state.aiMode);
        });
      }
      sendChatMessage(btn.dataset.prompt);
    });
  });

  $('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    sendChatMessage();
  });

  $('chat-input').addEventListener('input', autoResizeChatInput);
  $('chat-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendChatMessage();
    }
  });
  $('btn-chat-voice').addEventListener('click', () => toggleVoiceInput('chat'));
  $('btn-chat-to-diary').addEventListener('click', handleChatToDiary);

  // History Tab
  $('btn-cal-prev').addEventListener('click', () => {
    state.calMonth -= 1;
    if (state.calMonth < 1) { state.calMonth = 12; state.calYear -= 1; }
    renderCalendar();
    renderMonthlySummary();
  });
  $('btn-cal-next').addEventListener('click', () => {
    state.calMonth += 1;
    if (state.calMonth > 12) { state.calMonth = 1; state.calYear += 1; }
    renderCalendar();
    renderMonthlySummary();
  });
  $('btn-talk-about-month').addEventListener('click', () => {
    const y = state.calYear;
    const m = state.calMonth;
    state.aiMode = 'review';
    document.querySelectorAll('#ai-mode-pills .mode-pill').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === 'review');
    });
    switchTab('coach');
    sendChatMessage(`${y}年${m}月の日記を振り返りたいです。この月はどうだったかな？全体の流れや印象的な出来事、傾向を教えて。`);
  });

  $('btn-generate-monthly').addEventListener('click', handleGenerateMonthlySummary);
  $('btn-edit-monthly-summary').addEventListener('click', () => {
    const ymStr = `${state.calYear}-${String(state.calMonth).padStart(2, '0')}`;
    const path = `summaries/monthly/${ymStr}.md`;
    loadProfileDoc(path);
    switchTab('profile');
  });
  $('history-search').addEventListener('input', renderTimeline);

  // Profile Tab
  document.querySelectorAll('#profile-subtabs .subtab').forEach((btn) => {
    btn.addEventListener('click', () => loadProfileDoc(btn.dataset.doc));
  });
  $('btn-ai-update-profile').addEventListener('click', handleAiUpdateProfile);
  $('btn-undo-profile').addEventListener('click', () => {
    if (state.profileUndoSnapshot !== null) {
      $('profile-textarea').value = state.profileUndoSnapshot;
      state.profileUndoSnapshot = null;
      $('btn-undo-profile').classList.add('hidden');
      $('profile-save-indicator').textContent = '元に戻しました';
      showToast('更新前の内容に戻しました');
    }
  });
  $('insight-photo-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await handleInsightPhotoUpload(file);
  });
  $('profile-textarea').addEventListener('input', () => {
    $('profile-save-indicator').textContent = '未保存の変更あり';
    $('profile-save-indicator').classList.remove('saved');
  });
  $('btn-save-profile').addEventListener('click', saveProfileDoc);

  // Settings Tab
  document.querySelectorAll('.toggle-secret-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = $(btn.dataset.target);
      if (!inp) return;
      const showing = inp.type === 'text';
      inp.type = showing ? 'password' : 'text';
      btn.textContent = showing ? '👁️ 表示' : '🙈 隠す';
    });
  });

  const cleanSecret = (val) => String(val || '').replace(/\s+/g, '').trim();

  $('btn-save-ai-settings').addEventListener('click', () => {
    const key = cleanSecret($('setting-gemini-key').value);
    $('setting-gemini-key').value = key;
    saveSettings({
      geminiApiKey: key,
      geminiModel: $('setting-gemini-model').value
    });
    renderChatMessages();
    showToast('AI設定を保存しました');
  });

  $('btn-test-ai').addEventListener('click', async () => {
    const key = cleanSecret($('setting-gemini-key').value);
    $('setting-gemini-key').value = key;
    saveSettings({
      geminiApiKey: key,
      geminiModel: $('setting-gemini-model').value
    });
    const out = $('ai-test-result');
    out.textContent = '接続テスト中…';
    try {
      const reply = await testGeminiConnection();
      populateSettingsForm();
      const activeModel = loadSettings().geminiModel;
      out.textContent = `✓ 接続成功（${activeModel}）：「${reply}」`;
    } catch (err) {
      out.textContent = err.message === 'NO_API_KEY'
        ? '先にGemini APIキーを入力してください。'
        : `接続エラー：${err.message}`;
    }
  });

  $('btn-refresh-models').addEventListener('click', async () => {
    const key = cleanSecret($('setting-gemini-key').value);
    $('setting-gemini-key').value = key;
    saveSettings({ geminiApiKey: key });
    const out = $('ai-test-result');
    out.textContent = '利用可能なモデル一覧を取得中…';
    try {
      const models = await fetchAvailableModels();
      if (models.length === 0) {
        out.textContent = '利用可能なモデルが見つかりませんでした。';
        return;
      }
      const sel = $('setting-gemini-model');
      const prev = sel.value;
      sel.innerHTML = '';
      for (const m of models) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = `${m.id}${m.displayName && m.displayName !== m.id ? `（${m.displayName}）` : ''}`;
        sel.appendChild(opt);
      }
      if (models.some((m) => m.id === prev)) {
        sel.value = prev;
      } else {
        const rec = models.find((m) => m.id.includes('flash-lite')) || models.find((m) => m.id.includes('flash')) || models[0];
        sel.value = rec.id;
        saveSettings({ geminiModel: rec.id });
      }
      out.textContent = `✓ ${models.length}件の最新モデルを読み込みました`;
    } catch (err) {
      out.textContent = err.message === 'NO_API_KEY'
        ? '先にGemini APIキーを入力してください。'
        : `取得エラー：${err.message}`;
    }
  });

  $('setting-voice-rate').addEventListener('input', (e) => {
    $('voice-rate-value').textContent = Number(e.target.value).toFixed(2).replace(/0$/, '');
  });

  $('btn-save-voice-settings').addEventListener('click', () => {
    saveSettings({
      voiceName: $('setting-voice-name').value,
      voiceRate: Number($('setting-voice-rate').value) || 1.0
    });
    showToast('声の設定を保存しました');
  });

  $('btn-test-voice').addEventListener('click', () => {
    saveSettings({
      voiceName: $('setting-voice-name').value,
      voiceRate: Number($('setting-voice-rate').value) || 1.0
    });
    speakText('こんばんは。今日あったことや、最近気になっていること、よかったらゆっくり聞かせてくださいね。');
  });

  $('btn-test-voice-stop').addEventListener('click', () => {
    stopSpeaking(false);
  });

  $('btn-save-sync-settings').addEventListener('click', async () => {
    const token = cleanSecret($('setting-gh-token').value);
    $('setting-gh-token').value = token;
    saveSettings({
      storageMode: $('setting-storage-mode').value,
      ghOwner: $('setting-gh-owner').value.trim(),
      ghRepo: $('setting-gh-repo').value.trim(),
      ghBranch: $('setting-gh-branch').value.trim() || 'main',
      ghToken: token
    });
    await initStorageAndRefresh();
    showToast('保存先設定を反映しました');
  });

  // Privacy Lock Settings & Overlay Controls
  $('btn-quick-lock').addEventListener('click', showLockOverlay);
  $('btn-lock-now').addEventListener('click', showLockOverlay);
  $('btn-unlock-biometric').addEventListener('click', handleBiometricUnlock);

  document.querySelectorAll('#lock-keypad .pin-key[data-digit]').forEach((btn) => {
    btn.addEventListener('click', () => handlePinDigit(btn.dataset.digit));
  });
  $('btn-pin-clear').addEventListener('click', () => {
    state.lockPinInput = '';
    renderPinDots();
  });
  $('btn-pin-back').addEventListener('click', () => {
    state.lockPinInput = state.lockPinInput.slice(0, -1);
    renderPinDots();
  });

  window.addEventListener('keydown', (e) => {
    if (!state.isLocked) return;
    if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      handlePinDigit(e.key);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      state.lockPinInput = state.lockPinInput.slice(0, -1);
      renderPinDots();
    }
  });

  $('setting-autolock-sec').addEventListener('change', (e) => {
    saveLockConfig({ autoLockSec: Number(e.target.value) });
    showToast('自動ロックの時間を変更しました');
  });

  $('btn-enable-lock').addEventListener('click', async () => {
    const p1 = $('setting-passcode-1').value.trim();
    const p2 = $('setting-passcode-2').value.trim();
    if (!/^\d{4}$/.test(p1)) {
      showToast('パスコードは半角数字4桁で入力してください', 3500);
      return;
    }
    if (p1 !== p2) {
      showToast('確認用のパスコードが一致しません', 3500);
      return;
    }
    const passcodeHash = await hashPasscode(p1);
    saveLockConfig({
      enabled: true,
      passcodeHash,
      autoLockSec: Number($('setting-autolock-sec').value)
    });
    $('setting-passcode-1').value = '';
    $('setting-passcode-2').value = '';
    await refreshLockSettingsUI();
    showToast('パスコードロックをONにしました！続けてFace IDも登録できます', 4000);
  });

  $('btn-register-biometric').addEventListener('click', async () => {
    const btn = $('btn-register-biometric');
    btn.disabled = true;
    try {
      await registerBiometric();
      await refreshLockSettingsUI();
      showToast('Face ID / 生体認証を登録しました！次からFace IDで解除できます', 4000);
    } catch (err) {
      showToast(`生体認証登録エラー: ${err.message}`, 4500);
    } finally {
      btn.disabled = false;
    }
  });

  $('btn-disable-lock').addEventListener('click', async () => {
    saveLockConfig({ enabled: false, passcodeHash: '', credentialId: '' });
    await refreshLockSettingsUI();
    showToast('プライバシーロックをOFFにしました');
  });

  document.addEventListener('visibilitychange', () => {
    const cfg = loadLockConfig();
    if (!cfg.enabled) return;
    if (document.visibilityState === 'hidden') {
      state.hiddenAt = Date.now();
    } else if (document.visibilityState === 'visible' && state.hiddenAt > 0) {
      const elapsedSec = (Date.now() - state.hiddenAt) / 1000;
      state.hiddenAt = 0;
      if (elapsedSec >= cfg.autoLockSec) {
        showLockOverlay();
      }
    }
  });

  $('btn-export-backup').addEventListener('click', async () => {
    const json = await storage.exportBackupJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diary-backup-${getTodayStr()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('バックアップファイルをダウンロードしました');
  });

  $('import-backup-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const count = await storage.importBackupJson(text);
      await loadEntryForDate(state.currentDate);
      showToast(`${count}件のファイルを復元しました`);
    } catch (err) {
      showToast(`復元エラー: ${err.message}`, 4000);
    }
  });

  // Photo modal
  $('photo-modal-backdrop').addEventListener('click', closePhotoModal);
  $('photo-modal-close').addEventListener('click', closePhotoModal);
}

// ==================== BOOT ====================
async function boot() {
  populateSettingsForm();
  if ('speechSynthesis' in window) {
    window.speechSynthesis.onvoiceschanged = () => populateVoiceSelect();
  }
  bindEvents();
  await refreshLockSettingsUI();
  if (loadLockConfig().enabled) {
    showLockOverlay();
  }
  await initStorageAndRefresh();

  if ('serviceWorker' in navigator && window.location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot();
