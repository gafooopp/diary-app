const LOCK_STORAGE_KEY = 'midnight_journal_lock_v1';

export function loadLockConfig() {
  try {
    const raw = localStorage.getItem(LOCK_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      enabled: Boolean(parsed.enabled && parsed.passcodeHash),
      passcodeHash: parsed.passcodeHash || '',
      credentialId: parsed.credentialId || '',
      autoLockSec: typeof parsed.autoLockSec === 'number' ? parsed.autoLockSec : 30
    };
  } catch {
    return {
      enabled: false,
      passcodeHash: '',
      credentialId: '',
      autoLockSec: 30
    };
  }
}

export function saveLockConfig(partial) {
  const next = { ...loadLockConfig(), ...partial };
  localStorage.setItem(LOCK_STORAGE_KEY, JSON.stringify(next));
  return next;
}

export async function hashPasscode(code) {
  const input = `diary-lock-salt-v1:${String(code || '')}`;
  if (window.crypto && window.crypto.subtle) {
    const bytes = new TextEncoder().encode(input);
    const digest = await window.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback deterministic hash if subtle crypto is unavailable
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return 'fnv_' + (h >>> 0).toString(16);
}

export async function verifyPasscode(code) {
  const cfg = loadLockConfig();
  if (!cfg.passcodeHash) return false;
  const hashed = await hashPasscode(code);
  return hashed === cfg.passcodeHash;
}

function bufferToBase64Url(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToUint8Array(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function isValidWebAuthnRpHost() {
  const host = window.location.hostname;
  if (!host) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false; // IP addresses are rejected by WebAuthn
  return window.isSecureContext;
}

export async function isBiometricAvailable() {
  if (!window.PublicKeyCredential || !navigator.credentials || !isValidWebAuthnRpHost()) {
    return false;
  }
  try {
    if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    }
    return true;
  } catch {
    return false;
  }
}

export async function registerBiometric() {
  if (!isValidWebAuthnRpHost()) {
    throw new Error('Face ID登録は公開URL（https://gafooopp.github.io/diary-app/）で開いたときのみ利用できます');
  }
  if (!window.PublicKeyCredential || !navigator.credentials) {
    throw new Error('このブラウザはFace ID / 生体認証に対応していません');
  }

  const challenge = new Uint8Array(32);
  window.crypto.getRandomValues(challenge);
  const userId = new Uint8Array(16);
  window.crypto.getRandomValues(userId);

  const cred = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: {
        name: 'ダイアリー',
        id: window.location.hostname
      },
      user: {
        id: userId,
        name: 'diary-owner',
        displayName: 'ダイアリー'
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },   // ES256 (iPhone Face ID / Touch ID)
        { type: 'public-key', alg: -257 }  // RS256 (Windows Hello fallback)
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred'
      },
      timeout: 60000,
      attestation: 'none'
    }
  });

  if (!cred || !cred.rawId) {
    throw new Error('生体認証の登録がキャンセルされました');
  }

  const credentialId = bufferToBase64Url(cred.rawId);
  saveLockConfig({ credentialId });
  return credentialId;
}

export async function authenticateBiometric() {
  const cfg = loadLockConfig();
  if (!cfg.credentialId) {
    throw new Error('Face IDがまだ登録されていません');
  }
  if (!isValidWebAuthnRpHost() || !window.PublicKeyCredential || !navigator.credentials) {
    throw new Error('この環境では生体認証を使用できません');
  }

  const challenge = new Uint8Array(32);
  window.crypto.getRandomValues(challenge);

  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge,
      rpId: window.location.hostname,
      allowCredentials: [
        {
          type: 'public-key',
          id: base64UrlToUint8Array(cfg.credentialId),
          transports: ['internal']
        }
      ],
      userVerification: 'required',
      timeout: 60000
    }
  });

  return Boolean(assertion);
}
