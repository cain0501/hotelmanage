/**
 * Public OAuth callback for admin-initiated travel-channel authorizations.
 *
 * Deploy this function with JWT verification disabled because the supplier
 * redirects the admin's browser here without a Supabase Authorization header.
 * The single-use, high-entropy `state` row created by admin-travel-channels is
 * the authorization boundary. Token exchange happens server-side and the
 * browser only receives a small completion page.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { exchangeOAuthCode } from '../ai-accounting/travel-channel-oauth.ts';
import { sanitizeProbeMessage } from '../ai-accounting/travel-channel-probe.ts';
import { saveStoredOAuthToken } from '../ai-accounting/travel-channel-token-store.ts';

const env = (name: string) => Deno.env.get(name);

const html = (title: string, message: string, ok: boolean) => {
  const safeTitle = title.replace(/[<>&"]/g, '');
  const safeMessage = message.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] as string));
  return new Response(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title><style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f7f4ec;color:#173f39;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px}.card{max-width:560px;background:#fffdf8;border:1px solid #ddd4c3;border-radius:16px;padding:28px;box-shadow:0 18px 50px rgba(23,63,57,.08)}h1{font-size:20px;margin:0 0 12px}p{font-size:14px;line-height:1.7;margin:0;color:${ok ? '#2c6258' : '#9a3b2e'}}</style></head><body><main class="card"><h1>${safeTitle}</h1><p>${safeMessage}</p></main>${ok ? '<script>setTimeout(function(){window.close()},2500)</script>' : ''}</body></html>`, {
    status: ok ? 200 : 400,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
};

Deno.serve(async (request) => {
  if (request.method !== 'GET') return html('请求方式不支持', 'OAuth 回调只接受 GET。', false);
  const url = new URL(request.url);
  const state = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code') || '';
  const oauthError = url.searchParams.get('error') || '';
  if (oauthError) {
    return html('授权未完成', `供应商返回：${sanitizeProbeMessage(url.searchParams.get('error_description') || oauthError)}。请关闭此窗口，在设置中重新发起授权。`, false);
  }
  if (!state || !code) return html('授权回调无效', '缺少 state 或 code，请回到设置中重新发起 FlyBest 授权。', false);

  const supabaseUrl = env('SUPABASE_URL') || '';
  const serviceRoleKey = env('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !serviceRoleKey) return html('授权服务未配置', 'Supabase 服务端配置不完整。', false);
  const adminClient = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

  let pending: Record<string, unknown> | null = null;
  try {
    // Delete-and-return makes the state single-use even when two callbacks race.
    const { data, error } = await adminClient
      .from('travel_channel_oauth_states')
      .delete()
      .eq('state', state)
      .select('state,channel_id,actor_user_id,code_verifier,client_id,redirect_uri,expires_at')
      .maybeSingle();
    if (error) {
      const codeValue = String((error as { code?: string }).code || '');
      if (['42P01', 'PGRST205'].includes(codeValue)) return html('授权表尚未创建', '请管理员先执行最新数据库迁移，再重新发起授权。', false);
      return html('授权校验失败', '无法读取授权状态，请回到设置中重新发起授权。', false);
    }
    pending = data as Record<string, unknown> | null;
  } catch {
    return html('授权校验失败', '无法读取授权状态，请回到设置中重新发起授权。', false);
  }
  if (!pending) return html('授权已失效', '这条授权链接已使用或不存在，请回到设置中重新发起授权。', false);
  const expiresAt = Date.parse(String(pending.expires_at || ''));
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return html('授权已过期', '授权链接已超过 15 分钟有效期，请回到设置中重新发起授权。', false);
  if (String(pending.channel_id || '') !== 'flybest') return html('授权渠道无效', '此回调仅支持 FlyBest。', false);
  try {
    const actor = pending.actor_user_id ? String(pending.actor_user_id) : '';
    const { data: actorProfile, error: actorError } = actor
      ? await adminClient.from('profiles').select('role,account_status').eq('user_id', actor).maybeSingle()
      : { data: null, error: null };
    if (actorError || !actorProfile || actorProfile.role !== 'admin' || actorProfile.account_status !== 'approved') {
      return html('授权已失效', '发起授权的管理员账号已失效或权限已变化，请由当前管理员重新发起授权。', false);
    }
  } catch {
    return html('授权校验失败', '无法确认发起授权的管理员权限，请重新发起授权。', false);
  }

  try {
    const token = await exchangeOAuthCode({
      code,
      codeVerifier: String(pending.code_verifier || ''),
      clientId: String(pending.client_id || ''),
      redirectUri: String(pending.redirect_uri || ''),
    });
    const saved = await saveStoredOAuthToken(adminClient, {
      channelId: 'flybest',
      accessToken: token.accessToken,
      refreshToken: token.refreshToken,
      tokenType: token.tokenType,
      scope: token.scope,
      expiresAt: token.expiresAt,
      clientId: String(pending.client_id || ''),
      redirectUri: String(pending.redirect_uri || ''),
    });
    if (!saved.ok) return html('授权保存失败', '授权成功但服务端令牌未能保存，请管理员重新发起授权。', false);
    try {
      await adminClient.from('travel_channel_settings').upsert({
        channel_id: 'flybest',
        auth_expires_at: token.expiresAt,
        updated_by: pending.actor_user_id || null,
      }, { onConflict: 'channel_id' });
    } catch {
      // Token storage succeeded; the admin list overlays token expiry directly.
    }
    try {
      await adminClient.from('admin_audit_logs').insert({
        actor_user_id: pending.actor_user_id || null,
        target_user_id: null,
        action: 'travel_channel_oauth_connected',
        details: { channel_id: 'flybest' },
      });
    } catch {
      // Auditing is best effort and must not expose token data.
    }
    return html('FlyBest 授权完成', '授权凭据已保存在服务端，浏览器不会显示或保存令牌。可以关闭此窗口，回到「AI 渠道管理」点击刷新状态并测试连接。', true);
  } catch (error) {
    return html('FlyBest 授权失败', `${sanitizeProbeMessage(error)}。请回到设置中重新发起授权。`, false);
  }
});
