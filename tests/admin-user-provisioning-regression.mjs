import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAdminCreateUserInput } from '../supabase/functions/admin-users/validation.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const edgeSource = await readFile(resolve(root, 'supabase/functions/admin-users/index.ts'), 'utf8');
const appSource = await readFile(resolve(root, 'public/app.js'), 'utf8');
const htmlSource = await readFile(resolve(root, 'public/index.html'), 'utf8');

{
  const normalized = normalizeAdminCreateUserInput({
    email: '  Test.User@Example.COM ',
    password: 'secret123',
    display_name: '  蓝安琪  ',
    features: ['ai.use', 'ai.use', 'travel.raw_price'],
  });
  assert.deepEqual(normalized.input, {
    email: 'test.user@example.com',
    password: 'secret123',
    displayName: '蓝安琪',
    featureKeys: ['ai.use', 'travel.raw_price'],
    role: 'user',
  }, 'admin provisioning must normalize email, display name and unique feature keys');
  assert.equal(normalizeAdminCreateUserInput(null).error, '请求格式不正确');
  assert.equal(normalizeAdminCreateUserInput([]).error, '请求格式不正确');
  assert.match(normalizeAdminCreateUserInput({ email: 'not-an-email', password: 'secret123' }).error || '', /邮箱/);
  assert.match(normalizeAdminCreateUserInput({ email: 'a@example.com', password: '12345' }).error || '', /至少需要 6 位/);
  assert.equal(normalizeAdminCreateUserInput({ email: 'a@example.com', password: '123456' }).input?.featureKeys.length, 0);
  assert.ok(normalizeAdminCreateUserInput({ email: 'a@example.com', password: 'x'.repeat(72) }).input, '72-byte passwords are allowed');
  assert.match(normalizeAdminCreateUserInput({ email: 'a@example.com', password: 'x'.repeat(73) }).error || '', /72 字节/);
  assert.match(normalizeAdminCreateUserInput({ email: 'a@example.com', password: '密'.repeat(25) }).error || '', /72 字节/);
  assert.equal(normalizeAdminCreateUserInput({ email: 'a@example.com', password: 'secret123', display_name: 'x'.repeat(100) }).input?.displayName.length, 80);
  assert.match(normalizeAdminCreateUserInput({ email: 'a@example.com', password: 'secret123', features: Array.from({ length: 101 }, (_, index) => `f${index}`) }).error || '', /数量过多/);
  assert.equal(normalizeAdminCreateUserInput({ email: 'a@example.com', password: 'secret123' }).input?.role, 'user', 'new accounts default to ordinary users without points');
  assert.equal(normalizeAdminCreateUserInput({ email: 'a@example.com', password: 'secret123', role: 'vip' }).input?.role, 'vip');
  assert.match(normalizeAdminCreateUserInput({ email: 'a@example.com', password: 'secret123', role: 'admin' }).error || '', /账号等级/);
}

assert.match(edgeSource, /userClient\.auth\.getUser\(\)/, 'account creation must verify the caller token');
assert.match(edgeSource, /profile\.role !== 'admin' \|\| profile\.account_status !== 'approved'/, 'only approved admins may create accounts');
assert.match(edgeSource, /adminClient\.auth\.admin\.createUser\(/, 'account creation must use the server-side Auth admin API');
assert.match(edgeSource, /email_confirm: true/, 'directly provisioned accounts must be able to log in immediately');
assert.match(edgeSource, /role,\s*\n\s*account_status: 'approved'/, 'created accounts must use the admin-selected VIP or ordinary role and be approved');
assert.match(edgeSource, /approved_by: user\.id/, 'created accounts must record the approving admin');
assert.match(edgeSource, /from\('feature_catalog'\)/, 'initial permissions must be validated against the catalog');
assert.match(edgeSource, /from\('user_feature_permissions'\)/, 'initial permissions must be persisted');
assert.match(edgeSource, /action: 'account_created'/, 'direct account creation must be audited');
assert.match(edgeSource, /deleteUser\(createdUser\.id\)/, 'a failed provisioning step must roll back the new auth user');
assert.doesNotMatch(edgeSource, /body\??\.role/, 'the client must not select a raw role from the request body');
assert.match(edgeSource, /action === 'update_role'/, 'administrators must be able to change a customer tier');

assert.match(htmlSource, /id="openAdminCreateUser"[^>]*>直接开通账号</, 'user management must expose a direct account creation button');
assert.match(htmlSource, /id="adminCreateUserPanel"[^>]*hidden/, 'the creation panel must start hidden');
assert.match(htmlSource, /id="adminCreateUserForm"/);
assert.match(htmlSource, /id="adminCreateEmail"/);
assert.match(htmlSource, /id="adminCreateDisplayName"/);
assert.match(htmlSource, /id="adminCreatePassword"/);
assert.match(htmlSource, /id="adminCreatePasswordConfirm"/);
assert.match(htmlSource, /id="adminCreateUserFeatures"/);
assert.match(htmlSource, /id="adminCreateRole"/);
assert.match(htmlSource, /id="adminCreateUserSubmit"/);
assert.match(htmlSource, /VIP 可查看积分兑换方案；普通用户没有积分/);
assert.match(appSource, /async function openAdminCreateUser\(\)/);
assert.match(appSource, /async function createAdminUser\(\)/);
assert.match(appSource, /functions\/v1\/admin-users/, 'the form must call the admin account service');
assert.match(appSource, /action:'create_user'/, 'the form must request direct account creation');
assert.match(appSource, /status\.textContent=`账号已开通：/, 'the admin must get a clear success message');
assert.match(appSource, /await loadAdminUsers\(\);\s*\n?\s*await loadAdminAuditLogs\(\);/, 'the list and audit log must refresh after creation');
assert.match(appSource, /account_created:'直接开通账号'/, 'the audit table must label direct account creation');
assert.match(appSource, /account_tier_updated:'调整账号等级'/, 'the audit table must label tier changes');
assert.match(appSource, /function updateAdminUserRole/, 'the admin UI must expose tier changes');
assert.match(appSource, /byId\('adminCreateUserForm'\)\.addEventListener\('submit'/, 'the creation form must submit without reloading the page');
assert.match(htmlSource, /app\.js\?v=20270102-1645/, 'the new admin UI must load a fresh client bundle');

console.log('Admin user provisioning regression tests passed');
