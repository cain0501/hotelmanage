import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [adminApi, oauthCallback, migration, frontend, uiHtml, uiCss, indexHtml, app] = await Promise.all([
  readFile(resolve(root, 'supabase/functions/admin-travel-channels/index.ts'), 'utf8'),
  readFile(resolve(root, 'supabase/functions/travel-channel-oauth/index.ts'), 'utf8'),
  readFile(resolve(root, 'supabase/migrations/20261231100000_travel_channel_management.sql'), 'utf8'),
  readFile(resolve(root, 'public/travel-channels.js'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
  readFile(resolve(root, 'public/travel-channels.css'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
  readFile(resolve(root, 'public/app.js'), 'utf8'),
]);

// Admin API: real bearer auth + approved admin role, no client-controllable role.
assert.match(adminApi, /request\.headers\.get\('Authorization'\)/, 'admin API must read the bearer token');
assert.match(adminApi, /userClient\.auth\.getUser\(\)/, 'admin API must validate the session');
assert.match(adminApi, /from\('profiles'\)[\s\S]{0,160}select\('role,account_status'\)/, 'admin API must read the profile role and approval state');
assert.match(adminApi, /profile\.role !== 'admin' \|\| profile\.account_status !== 'approved'/, 'admin API must reject non-admin or unapproved profiles');
assert.match(adminApi, /createClient\(supabaseUrl, serviceRoleKey/, 'service-role client is used only after the admin check');
assert.ok(adminApi.indexOf("profile.role !== 'admin'") < adminApi.indexOf("const state = await loadAdminState(adminClient)"), 'admin check must precede service-role data access');
for (const action of ['list', 'save', 'test', 'auth_start', 'auth_disconnect']) {
  assert.match(adminApi, new RegExp(`action === '${action}'`), `admin API must implement ${action}`);
}
assert.match(adminApi, /validatePreferenceChanges\(body\.changes, state\.views\)/, 'preference changes must be validated server-side');
assert.match(adminApi, /admin_audit_logs/, 'channel changes and tests must be audited');
assert.match(adminApi, /probeTravelChannel\(/, 'connection tests must use the live server-side probe');
assert.doesNotMatch(adminApi, /\.confirmPrice\(|\.createBooking\(|\.listOrders\(/, 'admin channel code must not call booking/write tools');
assert.doesNotMatch(adminApi, /access_token|refresh_token/, 'admin API responses must not serialize OAuth tokens');
assert.match(adminApi, /channels: refreshed\.views/, 'admin responses return merged metadata views, not raw token rows');
assert.match(adminApi, /testResultRow\(probeResult\)/, 'test metadata must be persisted through the constrained helper');
assert.match(adminApi, /schemaReady/, 'the API must report when the channel migration has not been applied');
assert.match(adminApi, /loadStoredOAuthToken\(adminClient, 'flybest'\)/, 'OAuth authorization must be read through the service-role token store');
assert.match(adminApi, /resolveActiveOAuthToken\(adminClient, channelId\)/, 'expired OAuth tokens must be refreshed server-side');
assert.match(adminApi, /travel_channel_oauth_states/, 'OAuth initiation must persist a server-side state row');
assert.match(adminApi, /registerOAuthClient\(callbackUrl/, 'FlyBest OAuth uses dynamic public-client registration');
assert.match(adminApi, /createPkcePair\(\)/, 'FlyBest OAuth must use PKCE');
assert.match(adminApi, /authorizationUrl/, 'admin API returns only the authorization URL, never tokens');

// OAuth callback: public callback but state is single-use and server validated.
assert.match(oauthCallback, /request\.method !== 'GET'/, 'OAuth callback is a GET route');
assert.match(oauthCallback, /\.delete\(\)\s*\.eq\('state', state\)\s*\.select\(/, 'OAuth state must be consumed atomically');
assert.match(oauthCallback, /expires_at/, 'OAuth callback must expire stale state');
assert.match(oauthCallback, /from\('profiles'\)[\s\S]{0,180}role !== 'admin' \|\| actorProfile\.account_status !== 'approved'/, 'OAuth callback must re-check that the initiating admin is still approved');
assert.match(oauthCallback, /exchangeOAuthCode\(/, 'authorization code exchange must happen server-side');
assert.match(oauthCallback, /saveStoredOAuthToken\(/, 'tokens must be persisted server-side');
assert.match(oauthCallback, /Cache-Control': 'no-store'/, 'OAuth callback must not cache token responses');
assert.match(oauthCallback, /frame-ancestors 'none'/, 'OAuth callback should block clickjacking');
assert.match(oauthCallback, /default-src 'none'/, 'OAuth callback should not load third-party content');
assert.doesNotMatch(oauthCallback, /access_token\b|\brefresh_token\b/, 'the callback page must not expose token values');
assert.match(oauthCallback, /Deploy this function with JWT verification disabled|supabase functions deploy travel-channel-oauth --no-verify-jwt|JWT verification disabled/i, 'deployment requirement must be documented');

// Migration: admin-only preferences; OAuth tables server-only.
assert.match(migration, /create table if not exists public\.travel_channel_settings/, 'settings table must exist');
assert.match(migration, /is_default boolean not null default true/, 'available channels should participate by default until an admin disables them');
assert.match(migration, /last_query_status/, 'actual query telemetry must be persisted separately from connection tests');
assert.match(migration, /last_query_success_at/, 'last successful query time must be stored');
assert.match(migration, /travel_channel_oauth_states/, 'OAuth state table must exist');
assert.match(migration, /travel_channel_oauth_tokens/, 'OAuth token table must exist');
assert.match(migration, /alter table public\.travel_channel_settings enable row level security/, 'settings must enable RLS');
assert.match(migration, /policy travel_channel_settings_admin[\s\S]{0,220}is_current_user_admin\(\)/, 'settings must be admin-only');
assert.match(migration, /alter table public\.travel_channel_oauth_states enable row level security/, 'OAuth states must enable RLS');
assert.match(migration, /alter table public\.travel_channel_oauth_tokens enable row level security/, 'OAuth tokens must enable RLS');
assert.doesNotMatch(migration, /create policy[^\n]*oauth_tokens/, 'OAuth tokens must have no client-readable policy');
assert.match(migration, /revoke all on public\.travel_channel_oauth_tokens from anon, authenticated/, 'OAuth tokens must not be granted to clients');
const settingsTableSql = migration.slice(
  migration.indexOf('create table if not exists public.travel_channel_settings'),
  migration.indexOf('create table if not exists public.travel_channel_oauth_states'),
);
assert.doesNotMatch(settingsTableSql, /api_key|access_token|refresh_token|client_secret|password/i, 'no credential columns belong in the preference table');
assert.match(migration, /api_key[\s\S]{0,100}|never stored in travel_channel_settings|API keys remain in Supabase Secrets/i, 'migration must document that API keys stay in Secrets');
assert.match(migration, /comment on table public\.travel_channel_oauth_tokens[\s\S]{0,240}service-role access only/i, 'token table purpose must be documented');

// Frontend: admin-only render, no secrets, safe external URLs, no fake enable buttons.
assert.match(uiHtml, /id="aiChannelPanel"[^>]*class="[^"]*admin-only|class="[^"]*admin-only[^"]*"[^>]*id="aiChannelPanel"/, 'the panel must be admin-only in markup');
assert.match(uiHtml, /id="aiChannelPanel"[^>]*hidden/, 'the panel must start hidden');
assert.match(uiHtml, /travel-channels\.js\?v=20261231-101/, 'the channel manager script must be versioned');
assert.match(uiHtml, /travel-channels\.css\?v=20261231-101/, 'the channel manager stylesheet must be versioned');
assert.match(uiHtml, /app\.js\?v=20261231-136/, 'app.js version must be current');
assert.match(frontend, /currentProfile\?\.role==='admin'/, 'the UI must check the admin role');
assert.match(frontend, /hostname!=='ai\.flybest\.org'/, 'OAuth windows must be restricted to the official FlyBest host');
assert.match(frontend, /data-channel-copy-secret/, 'secret configuration should allow copying only the Secret name');
assert.doesNotMatch(frontend, /credentialEnvNames.*value|secretValue|apiKeyValue/, 'the browser must not expect or render secret values');
assert.doesNotMatch(frontend, /refresh_token|accessToken/, 'the browser channel manager must never handle server-side OAuth tokens');
assert.match(frontend, /reconcile|最近成功查询|lastQuery/, 'the management UI must show real query telemetry');
assert.match(frontend, /schemaReady/, 'the UI must surface missing migrations');
assert.match(frontend, /renderAssistantTravelResults/, 'the comparison renderer must hook into assistant travel results');
assert.match(frontend, /travel-compare-table/, 'the comparison UI must render a structured table');
assert.match(frontend, /comparable_groups/, 'the comparison UI must only highlight groups whose terms match');
assert.doesNotMatch(frontend, /dangerouslySetInnerHTML|eval\(/, 'the UI must not eval server data or markup');
assert.match(uiCss, /@media\(max-width:760px\)/, 'the comparison and channel cards must be responsive');
assert.match(app, /多源比价请查看同一条回答中的多源对比卡片/, 'the legacy single-channel board must not claim other channels are disconnected');
assert.match(indexHtml, /不回传任何密钥值|不会回传任何密钥值/, 'the admin page must clearly state that secrets are not returned');

console.log('Round 7 admin-only endpoint, OAuth callback, RLS, comparison UI and secret-handling security tests passed');
