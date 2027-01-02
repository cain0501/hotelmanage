import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [adminHandler, adminEntry, oauthHandler, oauthEntry, migration, frontend, uiHtml, uiCss, indexHtml, app] = await Promise.all([
  readFile(resolve(root, 'supabase/functions/admin-travel-channels/handler.ts'), 'utf8'),
  readFile(resolve(root, 'supabase/functions/admin-travel-channels/index.ts'), 'utf8'),
  readFile(resolve(root, 'supabase/functions/travel-channel-oauth/handler.ts'), 'utf8'),
  readFile(resolve(root, 'supabase/functions/travel-channel-oauth/index.ts'), 'utf8'),
  readFile(resolve(root, 'supabase/migrations/20261231100000_travel_channel_management.sql'), 'utf8'),
  readFile(resolve(root, 'public/travel-channels.js'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
  readFile(resolve(root, 'public/travel-channels.css'), 'utf8'),
  readFile(resolve(root, 'public/index.html'), 'utf8'),
  readFile(resolve(root, 'public/app.js'), 'utf8'),
]);

function assertAllowedOnly(label, text, forbidden) {
  for (const [name, pattern] of Object.entries(forbidden)) {
    assert.doesNotMatch(text, pattern, `${label} must not ${name}`);
  }
}

// Admin handler: real bearer auth + approved admin role, service role only after the check.
assert.match(adminHandler, /request\.headers\.get\('Authorization'\)/, 'admin handler must read the bearer token');
assert.match(adminHandler, /userClient\.auth\.getUser\(\)/, 'admin handler must validate the session');
assert.match(adminHandler, /from\('profiles'\)[\s\S]{0,160}select\('role,account_status'\)/, 'admin handler must read the profile role and approval state');
assert.match(adminHandler, /profile\.role !== 'admin' \|\| profile\.account_status !== 'approved'/, 'admin handler must reject non-admin or unapproved profiles');
assert.ok(adminHandler.indexOf("profile.role !== 'admin'") < adminHandler.indexOf("const state = await loadAdminState(adminClient, env)"), 'admin check must precede service-role data access');
for (const action of ['list', 'save', 'test', 'auth_start', 'auth_disconnect']) {
  assert.match(adminHandler, new RegExp(`action === '${action}'`), `admin handler must implement ${action}`);
}
assert.match(adminHandler, /validatePreferenceChanges\(body\.changes, state\.views\)/, 'preference changes must be validated server-side');
assert.match(adminHandler, /admin_audit_logs/, 'channel changes and tests must be audited');
assert.match(adminHandler, /probeTravelChannel\(/, 'connection tests must use the live server-side probe');
assert.match(adminHandler, /testResultRow\(probeResult\)/, 'test metadata must be persisted through the constrained helper');
assert.match(adminHandler, /schemaReady/, 'the API must report when the channel migration has not been applied');
assert.match(adminHandler, /loadStoredOAuthToken\(adminClient, 'flybest'\)/, 'OAuth authorization must be read through the service-role token store');
assert.match(adminHandler, /resolveActiveOAuthToken\(adminClient, channelId, \{/, 'OAuth refresh must happen only for the selected/tested FlyBest channel');
assert.match(adminHandler, /travel_channel_oauth_states/, 'OAuth initiation must persist a server-side state row');
assert.match(adminHandler, /registerOAuthClient\(callbackUrl, \{ fetchImpl \}\)/, 'FlyBest OAuth uses dynamic public-client registration');
assert.match(adminHandler, /createPkcePair\(\)/, 'FlyBest OAuth must use PKCE');
assert.match(adminHandler, /auth_version: expectedAuthVersion/, 'pending OAuth state must capture the authorization epoch');
assert.match(adminHandler, /invalidateStoredOAuthToken\(adminClient, channelId\)/, 'disconnect must invalidate the old authorization epoch and pending states');
assert.match(adminHandler, /authorizationUrl/, 'admin handler returns only the authorization URL, never tokens');
assert.match(adminHandler, /testMayCharge: channel\.testMayCharge/, 'the test response must tell the UI whether a live query may cost quota');
assertAllowedOnly('admin handler', adminHandler, {
  'call booking/write tools': /\.confirmPrice\(|\.createBooking\(|\.listOrders\(/,
  'serialize raw token columns': /access_token|refresh_token/,
});
assert.match(adminEntry, /handleAdminTravelChannels\(request/, 'the Edge entry must delegate to the request handler');
assert.match(adminEntry, /createClient/, 'the Edge entry injects the Supabase client factory');

// OAuth callback: public callback but state is single-use, versioned and server validated.
assert.match(oauthHandler, /request\.method !== 'GET'/, 'OAuth callback is a GET route');
assert.match(oauthHandler, /\.delete\(\)\s*\.eq\('state', state\)\s*\.select\(/, 'OAuth state must be consumed atomically');
assert.match(oauthHandler, /expires_at/, 'OAuth callback must expire stale state');
assert.match(oauthHandler, /from\('profiles'\)[\s\S]{0,180}role !== 'admin' \|\| actorProfile\.account_status !== 'approved'/, 'OAuth callback must re-check that the initiating admin is still approved');
assert.match(oauthHandler, /exchangeOAuthCode\(/, 'authorization code exchange must happen server-side');
assert.match(oauthHandler, /saveAuthorizedOAuthToken\(/, 'tokens must be persisted server-side with a version compare-and-set');
assert.match(oauthHandler, /auth_version/, 'callback must read the pending authorization epoch');
assert.match(oauthHandler, /error_description[\s\S]{0,260}never|may echo tokens/i, 'supplier error_description must be treated as untrusted input');
assert.match(oauthEntry, /--no-verify-jwt/, 'deployment requirement must be documented');
assert.match(oauthEntry, /handleTravelChannelOAuthCallback\(request/, 'the Edge entry must delegate to the request handler');
assert.match(oauthHandler, /Cache-Control': 'no-store'/, 'OAuth callback must not cache token responses');
assert.match(oauthHandler, /frame-ancestors 'none'/, 'OAuth callback should block clickjacking');
assert.match(oauthHandler, /default-src 'none'/, 'OAuth callback should not load third-party content');
assertAllowedOnly('OAuth callback', oauthHandler, {
  'write token columns directly': /access_token\b|\brefresh_token\b/,
  'echo the supplier error parameter': /供应商返回：|error_description\)/,
});

// Migration: admin-only preferences, no implicit enable, OAuth epoch and history redaction.
assert.match(migration, /create table if not exists public\.travel_channel_settings/, 'settings table must exist');
assert.match(migration, /enabled boolean not null default false/, 'new preference rows must not enable a channel implicitly');
assert.match(migration, /is_default boolean not null default false/, 'new preference rows must not join default comparison implicitly');
assert.match(migration, /auth_version integer not null default 1/, 'pending OAuth states need an authorization epoch');
assert.match(migration, /auth_version integer not null default 0/, 'OAuth token rows need an authorization epoch');
assert.match(migration, /assistant_messages_redact_internal_travel/, 'assistant history must redact internal travel results');
assert.match(migration, /assistant_tool_calls_redact_travel/, 'tool-call history must redact raw travel results');
assert.match(migration, /travel_history_json_has_internal/, 'history redaction must detect nested internal keys');
assert.match(migration, /customer_sanitized/, 'only server-rebuilt customer results may survive history redaction');
assert.match(migration, /update public\.assistant_messages[\s\S]{0,160}jsonb_typeof\(metadata -> 'travel_results'\) = 'array'[\s\S]{0,80}jsonb_array_length\(metadata -> 'travel_results'\) > 0/, 'existing non-empty travel history must be rewritten once and empty arrays/free text left untouched');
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
assert.match(migration, /never stored in travel_channel_settings|API keys remain in Supabase Secrets|allowlist/i, 'migration must document that API keys stay in Secrets');
assert.match(migration, /comment on table public\.travel_channel_oauth_tokens[\s\S]{0,240}service-role access only/i, 'token table purpose must be documented');

// Frontend: admin-only render, four-state status, no secrets, price-rule quote button.
assert.match(uiHtml, /id="aiChannelPanel"[^>]*class="[^"]*admin-only|class="[^"]*admin-only[^"]*"[^>]*id="aiChannelPanel"/, 'the panel must be admin-only in markup');
assert.match(uiHtml, /id="aiChannelPanel"[^>]*hidden/, 'the panel must start hidden');
assert.match(uiHtml, /travel-channels\.js\?v=20270102-0101/, 'the channel manager script must be versioned');
assert.match(uiHtml, /travel-channels\.css\?v=20261231-105/, 'the channel manager stylesheet must be versioned');
assert.match(uiHtml, /app\.js\?v=20270102-1645/, 'app.js version must be current');
assert.match(frontend, /currentProfile\?\.role==='admin'/, 'the UI must check the admin role');
assert.match(frontend, /hostname!=='ai\.flybest\.org'/, 'OAuth windows must be restricted to the official FlyBest host');
assert.match(frontend, /data-channel-copy-secret/, 'secret configuration should allow copying only the Secret name');
assert.doesNotMatch(frontend, /credentialEnvNames.*value|secretValue|apiKeyValue/, 'the browser must not expect or render secret values');
assert.doesNotMatch(frontend, /refresh_token|accessToken/, 'the browser channel manager must never handle server-side OAuth tokens');
assert.match(frontend, /lastQuery|最近成功查询|renderSummary/, 'the management UI must show real query telemetry');
assert.match(frontend, /schemaReady/, 'the UI must surface missing migrations');
assert.match(frontend, /已配置[\s\S]{0,220}测试结果[\s\S]{0,220}启用[\s\S]{0,220}默认参与/, 'the management card must show configured, test result, enabled and default participation separately');
assert.match(frontend, /testMayCharge/, 'the UI must confirm before a test that may consume quota');
assert.match(frontend, /data-travel-price-quote/, 'internal comparison cards must expose a server-priced customer-quote action');
assert.match(frontend, /renderAssistantTravelResults/, 'the comparison renderer must hook into assistant travel results');
assert.match(frontend, /travel-compare-table/, 'the comparison UI must render a structured table');
assert.match(frontend, /comparable_groups/, 'the comparison UI must only highlight groups whose terms match');
assert.doesNotMatch(frontend, /dangerouslySetInnerHTML|eval\(/, 'the UI must not eval server data or markup');
assert.match(uiCss, /@media\(max-width:760px\)/, 'the comparison and channel cards must be responsive');
assert.match(app, /多源比价请查看同一条回答中的多源对比卡片/, 'the legacy single-channel board must not claim other channels are disconnected');
assert.match(app, /if\(result\?\.customer_pricing===true\)return '';/, 'customer cards must not render the internal single-channel comparison table');
assert.match(indexHtml, /不回传任何密钥值|不会回传任何密钥值/, 'the admin page must clearly state that secrets are not returned');

console.log('Round 7 admin-only handler, OAuth callback, RLS, OAuth epoch, history redaction, four-state UI and secret-handling security tests passed');
