const KEY_BUCKET = 'ai-user-keys';
const KEY_MAX_LENGTH = 512;
const KEY_MIN_LENGTH = 8;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type UserAiKeyStatus = {
  configured: boolean;
  last4: string;
  updated_at: string;
};

export function normalizeUserAiApiKey(value: unknown):
  | { ok: true; key: string }
  | { ok: false; error: string } {
  if (typeof value !== 'string') return { ok: false, error: '请输入 API Key' };
  const key = value.trim();
  if (!key) return { ok: false, error: '请输入 API Key' };
  if (key.length < KEY_MIN_LENGTH) return { ok: false, error: 'API Key 太短，请检查是否粘贴完整' };
  if (key.length > KEY_MAX_LENGTH) return { ok: false, error: 'API Key 过长' };
  if (!/^[\x21-\x7E]+$/.test(key)) return { ok: false, error: 'API Key 格式不正确，请不要包含空格或中文' };
  return { ok: true, key };
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string) {
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function deriveEncryptionKey(secret: string) {
  if (!secret) throw new Error('服务端未配置 AI_USER_KEY_ENCRYPTION_SECRET');
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(secret));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptUserApiKey(apiKey: string, secret: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await deriveEncryptionKey(secret),
    encoder.encode(apiKey),
  );
  return JSON.stringify({
    v: 1,
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(ciphertext)),
  });
}

export async function decryptUserApiKey(payload: string, secret: string) {
  let parsed: { v?: number; iv?: string; data?: string };
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new Error('个人 API Key 记录格式无效，请重新保存');
  }
  if (parsed.v !== 1 || typeof parsed.iv !== 'string' || typeof parsed.data !== 'string') {
    throw new Error('个人 API Key 记录格式无效，请重新保存');
  }
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(parsed.iv) },
      await deriveEncryptionKey(secret),
      base64ToBytes(parsed.data),
    );
    return decoder.decode(plaintext);
  } catch {
    throw new Error('个人 API Key 解密失败，请重新保存');
  }
}

function keyObjectPath(userId: string) {
  return `${userId}/api-key.json`;
}

function isNotFoundError(error: unknown) {
  const value = error as { statusCode?: string | number; status?: string | number; error?: string; message?: string } | null;
  if (!value) return false;
  const status = String(value.statusCode ?? value.status ?? '');
  if (status === '404') return true;
  if (String(value.error || '').toLowerCase() === 'not_found') return true;
  return /not found|does not exist|no such object|bucket.*not.*exist/i.test(String(value.message || ''));
}

async function ensureKeyBucket(adminClient: any) {
  const { error: getError } = await adminClient.storage.getBucket(KEY_BUCKET);
  if (!getError) return;
  if (!isNotFoundError(getError)) throw getError;
  const { error: createError } = await adminClient.storage.createBucket(KEY_BUCKET, {
    public: false,
    fileSizeLimit: 4096,
    allowedMimeTypes: ['application/json'],
  });
  if (createError && !/already exists|duplicate|exists/i.test(String(createError.message || ''))) {
    throw createError;
  }
}

async function downloadKeyRecord(adminClient: any, userId: string) {
  const { data, error } = await adminClient.storage.from(KEY_BUCKET).download(keyObjectPath(userId));
  if (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
  if (!data) return null;
  const text = await data.text();
  let parsed: { version?: number; ciphertext?: string; last4?: string; updated_at?: string };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('个人 API Key 记录损坏，请重新保存');
  }
  if (parsed.version !== 1 || typeof parsed.ciphertext !== 'string') {
    throw new Error('个人 API Key 记录损坏，请重新保存');
  }
  return parsed;
}

export async function saveUserAiKey(
  adminClient: any,
  userId: string,
  rawValue: unknown,
  secret: string,
): Promise<UserAiKeyStatus> {
  const normalized = normalizeUserAiApiKey(rawValue);
  if (!normalized.ok) throw new Error(normalized.error);
  await ensureKeyBucket(adminClient);
  const now = new Date().toISOString();
  const record = JSON.stringify({
    version: 1,
    ciphertext: await encryptUserApiKey(normalized.key, secret),
    last4: normalized.key.slice(-4),
    updated_at: now,
  });
  const { error } = await adminClient.storage.from(KEY_BUCKET).upload(
    keyObjectPath(userId),
    new Blob([record], { type: 'application/json' }),
    { upsert: true, contentType: 'application/json', cacheControl: 'no-store' },
  );
  if (error) throw error;
  return { configured: true, last4: normalized.key.slice(-4), updated_at: now };
}

export async function getUserAiKeyStatus(adminClient: any, userId: string): Promise<UserAiKeyStatus> {
  const record = await downloadKeyRecord(adminClient, userId);
  if (!record) return { configured: false, last4: '', updated_at: '' };
  return {
    configured: true,
    last4: typeof record.last4 === 'string' ? record.last4 : '',
    updated_at: typeof record.updated_at === 'string' ? record.updated_at : '',
  };
}

export async function loadUserAiKey(adminClient: any, userId: string, secret: string) {
  const record = await downloadKeyRecord(adminClient, userId);
  if (!record) return '';
  return decryptUserApiKey(record.ciphertext || '', secret);
}

export async function clearUserAiKey(adminClient: any, userId: string): Promise<UserAiKeyStatus> {
  const { error: getError } = await adminClient.storage.getBucket(KEY_BUCKET);
  if (getError) {
    if (isNotFoundError(getError)) return { configured: false, last4: '', updated_at: '' };
    throw getError;
  }
  const { error } = await adminClient.storage.from(KEY_BUCKET).remove([keyObjectPath(userId)]);
  if (error && !isNotFoundError(error)) throw error;
  return { configured: false, last4: '', updated_at: '' };
}
