import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  clearUserAiKey,
  decryptUserApiKey,
  encryptUserApiKey,
  getUserAiKeyStatus,
  loadUserAiKey,
  normalizeUserAiApiKey,
  saveUserAiKey,
} from '../supabase/functions/ai-accounting/user-ai-key.ts';

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const edge = await readFile(new URL('../supabase/functions/ai-accounting/index.ts', import.meta.url), 'utf8');

assert.match(html, /id="aiApiKey"[^>]*type="password"[^>]*autocomplete="off"/, 'the model settings must include a non-autofilled personal API Key field');
assert.match(html, /id="aiApiKeyStatus"/, 'the page must show whether a personal key is configured');
assert.match(html, /id="aiApiKeyClear"/, 'the page must allow clearing a saved personal key');
assert.match(html, /每个账号使用自己保存的 API Key/, 'the UI must explain per-account key ownership');
assert.match(app, /requestAiUserKey\('get_ai_key_status'\)/);
assert.match(app, /requestAiUserKey\('save_ai_key',apiKey\)/);
assert.match(app, /requestAiUserKey\('clear_ai_key'\)/);
assert.doesNotMatch(app, /localStorage\.setItem\([^\n]*apiKey/i, 'the personal API key must never be written to localStorage');
assert.doesNotMatch(app, /sessionStorage\.setItem\([^\n]*apiKey/i, 'the personal API key must never be written to sessionStorage');
assert.match(edge, /personalApiKey \|\| \(profile\.role === 'admin' \? globalApiKey : ''\)/, 'only admins may fall back to the global AI_API_KEY');
assert.match(edge, /请先在设置 → 模型配置中填写并保存你自己的 API Key/, 'normal users without a personal key must be told to configure one');
assert.match(edge, /required_feature: 'settings\.manage'/, 'personal key management must require the model-settings permission');

assert.deepEqual(normalizeUserAiApiKey('  sk-test-1234567890  '), { ok: true, key: 'sk-test-1234567890' });
assert.equal(normalizeUserAiApiKey('short').ok, false);
assert.equal(normalizeUserAiApiKey('sk-has space-123456').ok, false);
assert.equal(normalizeUserAiApiKey('sk-中文-123456').ok, false);

const secret = 'unit-test-user-key-secret';
const encrypted = await encryptUserApiKey('sk-roundtrip-1234567890', secret);
assert.equal(encrypted.includes('sk-roundtrip-1234567890'), false, 'ciphertext must not contain the plaintext key');
assert.equal(await decryptUserApiKey(encrypted, secret), 'sk-roundtrip-1234567890');
await assert.rejects(() => decryptUserApiKey(encrypted, `${secret}-wrong`), /解密失败/);

const objects = new Map();
const buckets = new Set();
const adminClient = {
  storage: {
    async getBucket(name) {
      return buckets.has(name) ? { data: { id: name }, error: null } : { data: null, error: { statusCode: '404', message: 'Bucket not found' } };
    },
    async createBucket(name, options) {
      assert.equal(options.public, false, 'the personal key bucket must be private');
      buckets.add(name);
      return { data: { id: name }, error: null };
    },
    from(name) {
      return {
        async upload(path, body) {
          const text = typeof body === 'string' ? body : await body.text();
          objects.set(`${name}/${path}`, text);
          return { data: { path }, error: null };
        },
        async download(path) {
          const text = objects.get(`${name}/${path}`);
          if (text === undefined) return { data: null, error: { statusCode: '404', message: 'Object not found' } };
          return { data: { text: async () => text }, error: null };
        },
        async remove(paths) {
          for (const path of paths) objects.delete(`${name}/${path}`);
          return { data: [], error: null };
        },
      };
    },
  },
};

const statusBefore = await getUserAiKeyStatus(adminClient, 'user-a');
assert.deepEqual(statusBefore, { configured: false, last4: '', updated_at: '' });
assert.equal(await loadUserAiKey(adminClient, 'user-a', secret), '');

const saved = await saveUserAiKey(adminClient, 'user-a', 'sk-stored-1234567890', secret);
assert.equal(saved.configured, true);
assert.equal(saved.last4, '7890');
const storedText = [...objects.values()][0];
assert.equal(storedText.includes('sk-stored-1234567890'), false, 'the stored object must not contain the plaintext key');
assert.equal(await loadUserAiKey(adminClient, 'user-a', secret), 'sk-stored-1234567890');
assert.equal(await loadUserAiKey(adminClient, 'user-b', secret), '', 'one user must never read another user key');
const statusAfter = await getUserAiKeyStatus(adminClient, 'user-a');
assert.equal(statusAfter.configured, true);
assert.equal(statusAfter.last4, '7890');
assert.equal((await clearUserAiKey(adminClient, 'user-a')).configured, false);
assert.equal(await loadUserAiKey(adminClient, 'user-a', secret), '');

console.log('Per-user AI API key regression passed: encrypted private storage, own-key lookup, admin-only fallback and UI wiring');
