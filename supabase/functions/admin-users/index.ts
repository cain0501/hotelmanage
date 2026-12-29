import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { normalizeAdminCreateUserInput } from './validation.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
});

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: '只支持 POST' }, 405);

  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) return json({ error: '请先登录' }, 401);
  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !anonKey || !serviceRoleKey) return json({ error: '账号服务配置不完整' }, 503);

  const userClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
  const adminClient = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const { data: { user }, error: userError } = await userClient.auth.getUser();
  if (userError || !user) return json({ error: '登录已过期，请重新登录' }, 401);
  const { data: profile, error: profileError } = await userClient
    .from('profiles')
    .select('role,account_status')
    .eq('user_id', user.id)
    .maybeSingle();
  if (profileError) return json({ error: '账户权限数据暂不可用' }, 503);
  if (!profile || profile.role !== 'admin' || profile.account_status !== 'approved') {
    return json({ error: '仅管理员可以开通账号' }, 403);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: '请求格式不正确' }, 400);
  }
  const action = String((body as Record<string, unknown>)?.action || 'create_user');
  if (action !== 'create_user') return json({ error: '不支持的操作' }, 400);
  const normalized = normalizeAdminCreateUserInput(body);
  if (!normalized.input) return json({ error: normalized.error || '账号信息不完整' }, 400);
  const { email, password, displayName, featureKeys } = normalized.input;

  let validFeatures: string[] = [];
  if (featureKeys.length) {
    const { data: features, error: featureError } = await adminClient
      .from('feature_catalog')
      .select('feature_key')
      .in('feature_key', featureKeys);
    if (featureError) return json({ error: '功能权限目录读取失败' }, 503);
    validFeatures = (features || []).map((item) => item.feature_key);
    if (validFeatures.length !== featureKeys.length) return json({ error: '包含无效的功能权限' }, 400);
  }

  const { data: createdData, error: createError } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    ...(displayName ? { user_metadata: { display_name: displayName } } : {}),
  });
  if (createError || !createdData?.user) {
    const message = createError?.message || '';
    const code = String((createError as { code?: string } | null)?.code || '');
    if (code === 'email_exists' || code === 'user_already_exists' || /already|exists|registered|duplicate/i.test(message)) {
      return json({ error: '该邮箱已存在账号，请在用户列表中直接审核或调整权限' }, 409);
    }
    if (code === 'weak_password' || /password/i.test(message)) {
      return json({ error: '初始密码不符合要求，请至少使用 6 位密码' }, 400);
    }
    return json({ error: `开通账号失败：${message || '未知错误'}` }, 400);
  }

  const createdUser = createdData.user;
  try {
    const now = new Date().toISOString();
    const { error: profileUpdateError } = await adminClient.from('profiles').upsert({
      user_id: createdUser.id,
      email,
      display_name: displayName,
      role: 'user',
      account_status: 'approved',
      approved_at: now,
      approved_by: user.id,
      rejected_reason: '',
    }, { onConflict: 'user_id' });
    if (profileUpdateError) throw new Error(`账号资料更新失败：${profileUpdateError.message}`);

    if (validFeatures.length) {
      const rows = validFeatures.map((featureKey) => ({
        user_id: createdUser.id,
        feature_key: featureKey,
        enabled: true,
        granted_by: user.id,
      }));
      const { error: permissionError } = await adminClient
        .from('user_feature_permissions')
        .upsert(rows, { onConflict: 'user_id,feature_key' });
      if (permissionError) throw new Error(`初始权限保存失败：${permissionError.message}`);
    }

    const { error: auditError } = await adminClient.from('admin_audit_logs').insert({
      actor_user_id: user.id,
      target_user_id: createdUser.id,
      action: 'account_created',
      details: {
        email,
        display_name: displayName,
        features: validFeatures,
        source: 'admin_direct',
      },
    });
    if (auditError) throw new Error(`开通记录写入失败：${auditError.message}`);

    return json({
      data: {
        user_id: createdUser.id,
        email: createdUser.email || email,
        display_name: displayName,
        role: 'user',
        account_status: 'approved',
        features: validFeatures,
      },
    });
  } catch (error) {
    try {
      await adminClient.auth.admin.deleteUser(createdUser.id);
    } catch {
      // Best-effort rollback; the caller still receives the original failure.
    }
    const message = error instanceof Error ? error.message : '未知错误';
    return json({ error: `开通账号失败：${message}（已回滚本次创建）` }, 500);
  }
});
