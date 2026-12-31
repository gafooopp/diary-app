const SETTINGS_KEY = 'midnight_journal_settings_v1';
const DB_NAME = 'midnight_journal_db_v1';
const STORE_FILES = 'files';
const STORE_BLOBS = 'blobs';

const DEFAULT_PROFILE_DOCS = {
  'profile/me.md': `# 自分のプロフィール・価値観（Living Profile）\n\n## 基本プロフィール\n- **日記を始めた日**: 2026-12-09\n\n## 大切にしている価値観\n- （日記を通じて少しずつ記録）\n\n## 変化の記録（タイムライン）\n- **2026-12**: 人生のジャーナルをスタート。\n`,
  'profile/goals.md': `# 目標・やりたいことリスト\n\n## 1年スパン\n- [ ] 日記を気楽なペースで続けてみる\n\n## 中期（数年スパン）\n- [ ] \n\n## 長期・人生でやりたいこと\n- [ ] 日々の記録を積み上げ、人生の相棒にする\n`,
  'profile/insights.md': `# 気づき・マイルール・大切にしたい言葉\n\n## 人生の気づき・学び\n- \n\n## 自分のマイルール\n- \n`
};

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const LEGACY_MODELS = new Set(['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash']);

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    let model = parsed.geminiModel || DEFAULT_GEMINI_MODEL;
    if (LEGACY_MODELS.has(model)) {
      model = DEFAULT_GEMINI_MODEL;
    }
    return {
      geminiApiKey: parsed.geminiApiKey || '',
      geminiModel: model,
      voiceName: parsed.voiceName || '',
      voiceRate: typeof parsed.voiceRate === 'number' ? parsed.voiceRate : 1.0,
      storageMode: parsed.storageMode || 'auto',
      ghOwner: parsed.ghOwner || '',
      ghRepo: parsed.ghRepo || '',
      ghBranch: parsed.ghBranch || 'main',
      ghToken: parsed.ghToken || ''
    };
  } catch {
    return {
      geminiApiKey: '',
      geminiModel: DEFAULT_GEMINI_MODEL,
      voiceName: '',
      voiceRate: 1.0,
      storageMode: 'auto',
      ghOwner: '',
      ghRepo: '',
      ghBranch: 'main',
      ghToken: ''
    };
  }
}

export function saveSettings(partial) {
  const next = { ...loadSettings(), ...partial };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

// ==================== IndexedDB Helper ====================
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, { keyPath: 'path' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS, { keyPath: 'path' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAll(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(storeName, key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(storeName, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).put(value);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ==================== UTF-8 Base64 for GitHub API ====================
function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUtf8(b64) {
  const binary = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

// ==================== Image Compression ====================
export function compressImageFile(file, maxEdge = 1400, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('画像の読み込みに失敗しました'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('画像のデコードに失敗しました'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxEdge || height > maxEdge) {
          if (width >= height) {
            height = Math.round((height * maxEdge) / width);
            width = maxEdge;
          } else {
            width = Math.round((width * maxEdge) / height);
            height = maxEdge;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(dataUrl);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// ==================== Unified Storage Manager ====================
export class DiaryStorage {
  constructor() {
    this.activeMode = 'browser';
    this.files = new Map(); // path -> string content
    this.ghShas = new Map(); // path -> sha
    this.photoUrlCache = new Map(); // assetPath -> display url
  }

  async init() {
    const settings = loadSettings();
    const desired = settings.storageMode || 'auto';

    if (desired === 'local' || desired === 'auto') {
      const localOk = await this.probeLocalServer();
      if (localOk) {
        this.activeMode = 'local';
        await this.loadAllFromLocal();
        return { mode: 'local', label: 'PCローカル連携中' };
      }
      if (desired === 'local') {
        throw new Error('ローカルサーバーに接続できませんでした');
      }
    }

    if (
      (desired === 'github' || desired === 'auto') &&
      settings.ghOwner &&
      settings.ghRepo &&
      settings.ghToken
    ) {
      try {
        this.activeMode = 'github';
        await this.loadAllFromGitHub(settings);
        return { mode: 'github', label: `GitHub同期 (${settings.ghRepo})` };
      } catch (err) {
        if (desired === 'github') throw err;
        console.warn('GitHub sync failed, falling back to browser storage:', err);
      }
    }

    this.activeMode = 'browser';
    await this.loadAllFromBrowser();
    return { mode: 'browser', label: 'ブラウザ保存（オフライン）' };
  }

  async probeLocalServer() {
    if (window.location.protocol === 'file:') return false;
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) return false;
      const data = await res.json();
      return Boolean(data && data.ok);
    } catch {
      return false;
    }
  }

  async loadAllFromLocal() {
    const res = await fetch('/api/files', { cache: 'no-store' });
    if (!res.ok) throw new Error('ローカルファイルの読み込みに失敗しました');
    const data = await res.json();
    this.files.clear();
    for (const item of data.files || []) {
      this.files.set(item.path, item.content);
    }
  }

  async loadAllFromBrowser() {
    const rows = await idbGetAll(STORE_FILES);
    this.files.clear();
    for (const row of rows) {
      this.files.set(row.path, row.content);
    }
    for (const [path, content] of Object.entries(DEFAULT_PROFILE_DOCS)) {
      if (!this.files.has(path)) {
        this.files.set(path, content);
        await idbPut(STORE_FILES, { path, content, updatedAt: Date.now() });
      }
    }
  }

  async ghRequest(settings, endpoint, options = {}) {
    const url = `https://api.github.com/repos/${encodeURIComponent(settings.ghOwner)}/${encodeURIComponent(settings.ghRepo)}${endpoint}`;
    const res = await fetch(url, {
      cache: 'no-store',
      ...options,
      headers: {
        Authorization: `Bearer ${settings.ghToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(options.headers || {})
      }
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      const err = new Error(`GitHub API エラー (${res.status}): ${txt.slice(0, 140)}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  async loadAllFromGitHub(settings) {
    const branch = settings.ghBranch || 'main';
    let treeData = { tree: [] };
    try {
      treeData = await this.ghRequest(
        settings,
        `/git/trees/${encodeURIComponent(branch)}?recursive=1`
      );
    } catch (err) {
      if (err.status === 409 || err.status === 404) {
        // Brand-new empty repository
        treeData = { tree: [] };
      } else {
        throw err;
      }
    }

    const mdNodes = (treeData.tree || []).filter(
      (n) =>
        n.type === 'blob' &&
        n.path.endsWith('.md') &&
        (n.path.startsWith('journal/') ||
          n.path.startsWith('summaries/') ||
          n.path.startsWith('profile/'))
    );

    this.files.clear();
    this.ghShas.clear();

    // Fetch blobs in small parallel batches
    const batchSize = 8;
    for (let i = 0; i < mdNodes.length; i += batchSize) {
      const batch = mdNodes.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (node) => {
          const blob = await this.ghRequest(settings, `/git/blobs/${node.sha}`);
          const text = base64ToUtf8(blob.content || '');
          this.files.set(node.path, text);
          this.ghShas.set(node.path, node.sha);
        })
      );
    }

    for (const [path, content] of Object.entries(DEFAULT_PROFILE_DOCS)) {
      if (!this.files.has(path)) {
        this.files.set(path, content);
      }
    }
  }

  getFile(path) {
    return this.files.get(path) || '';
  }

  listFiles(prefix = '') {
    const out = [];
    for (const [path, content] of this.files.entries()) {
      if (!prefix || path.startsWith(prefix)) {
        out.push({ path, content });
      }
    }
    return out;
  }

  async writeFile(path, content) {
    this.files.set(path, content);

    // Always mirror to browser IndexedDB as local safety cache
    await idbPut(STORE_FILES, { path, content, updatedAt: Date.now() }).catch(() => {});

    if (this.activeMode === 'local') {
      const res = await fetch(`/api/file?path=${encodeURIComponent(path)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ content })
      });
      if (!res.ok) throw new Error('ローカルファイルへの保存に失敗しました');
      return;
    }

    if (this.activeMode === 'github') {
      const settings = loadSettings();
      const branch = settings.ghBranch || 'main';
      const encodedPath = path.split('/').map(encodeURIComponent).join('/');

      const putWithSha = async (shaVal) => {
        const body = {
          message: `diary: update ${path}`,
          content: utf8ToBase64(content),
          branch
        };
        if (shaVal) body.sha = shaVal;
        return this.ghRequest(settings, `/contents/${encodedPath}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
      };

      let result;
      try {
        result = await putWithSha(this.ghShas.get(path));
      } catch (err) {
        if (err.status === 409 || err.status === 422) {
          // Fetch latest remote SHA (e.g., edited from another device) and retry once
          const latest = await this.ghRequest(
            settings,
            `/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`
          ).catch(() => null);
          result = await putWithSha(latest?.sha || undefined);
        } else {
          throw err;
        }
      }
      if (result?.content?.sha) {
        this.ghShas.set(path, result.content.sha);
      }
    }
  }

  async savePhoto(dateStr, file) {
    const dataUrl = await compressImageFile(file);
    const [y, m] = dateStr.split('-');
    const stamp = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const assetPath = `assets/${y}/${m}/${dateStr}-${stamp}.jpg`;

    await idbPut(STORE_BLOBS, { path: assetPath, dataUrl }).catch(() => {});
    this.photoUrlCache.set(assetPath, dataUrl);

    if (this.activeMode === 'local') {
      const res = await fetch('/api/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: assetPath, dataUrl })
      });
      if (!res.ok) throw new Error('写真の保存に失敗しました');
      return assetPath;
    }

    if (this.activeMode === 'github') {
      const settings = loadSettings();
      const base64 = dataUrl.split(',')[1];
      const encodedPath = assetPath.split('/').map(encodeURIComponent).join('/');
      await this.ghRequest(settings, `/contents/${encodedPath}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: `diary: add photo ${assetPath}`,
          content: base64,
          branch: settings.ghBranch || 'main'
        })
      });
      return assetPath;
    }

    return assetPath;
  }

  async resolvePhotoUrl(assetPath) {
    if (this.photoUrlCache.has(assetPath)) {
      return this.photoUrlCache.get(assetPath);
    }
    if (assetPath.startsWith('data:') || assetPath.startsWith('http')) {
      return assetPath;
    }

    if (this.activeMode === 'local') {
      const url = '/' + assetPath.replace(/^\/+/, '');
      this.photoUrlCache.set(assetPath, url);
      return url;
    }

    const cached = await idbGet(STORE_BLOBS, assetPath).catch(() => null);
    if (cached && cached.dataUrl) {
      this.photoUrlCache.set(assetPath, cached.dataUrl);
      return cached.dataUrl;
    }

    if (this.activeMode === 'github') {
      const settings = loadSettings();
      const encodedPath = assetPath.split('/').map(encodeURIComponent).join('/');
      const data = await this.ghRequest(
        settings,
        `/contents/${encodedPath}?ref=${encodeURIComponent(settings.ghBranch || 'main')}`
      );
      if (data && data.content) {
        const mime = assetPath.endsWith('.png') ? 'image/png' : 'image/jpeg';
        const url = `data:${mime};base64,${data.content.replace(/\s/g, '')}`;
        this.photoUrlCache.set(assetPath, url);
        await idbPut(STORE_BLOBS, { path: assetPath, dataUrl: url }).catch(() => {});
        return url;
      }
    }

    return '';
  }

  async exportBackupJson() {
    const blobs = await idbGetAll(STORE_BLOBS).catch(() => []);
    const payload = {
      exportedAt: new Date().toISOString(),
      version: 1,
      files: Array.from(this.files.entries()).map(([path, content]) => ({ path, content })),
      blobs
    };
    return JSON.stringify(payload, null, 2);
  }

  async importBackupJson(jsonStr) {
    const data = JSON.parse(jsonStr);
    if (!Array.isArray(data.files)) {
      throw new Error('バックアップ形式が正しくありません');
    }
    for (const item of data.files) {
      if (item.path && typeof item.content === 'string') {
        await this.writeFile(item.path, item.content);
      }
    }
    if (Array.isArray(data.blobs)) {
      for (const b of data.blobs) {
        if (b.path && b.dataUrl) {
          await idbPut(STORE_BLOBS, b).catch(() => {});
          this.photoUrlCache.set(b.path, b.dataUrl);
        }
      }
    }
    return data.files.length;
  }
}
