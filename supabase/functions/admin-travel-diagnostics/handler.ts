/**
 * Specialized administrator diagnostics endpoint. Request handling lives here
 * (not in index.ts) so authorization, export/delete audit and network-free
 * replay can be exercised locally with injected clients.
 */
import {
  adminUpdateSabreIdentity,
  loadHotelIdentityRows,
} from '../ai-accounting/travel-sabre-store.ts';
import {
  diffTravelComparison,
  replayTravelComparison,
  type TravelTraceRecord,
} from '../ai-accounting/travel-diagnostics.ts';
import type { TravelChannelAdminView } from '../ai-accounting/travel-channel-settings.ts';
import type { HotelComparisonResult } from '../ai-accounting/travel-comparison.ts';
import { travelCancellationClass } from '../ai-accounting/travel-room-match.ts';

export type AdminTravelDiagnosticsDeps = {
  env: (name: string) => string | undefined;
  createClient: (url: string, key: string, options?: Record<string, unknown>) => any;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

function safeAuditDetails(value: Record<string, unknown>): Record<string, unknown> {
  const details: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (/token|secret|password|authorization|api[_-]?key|verifier|samples?$/i.test(key)) continue;
    if (typeof item === 'string') details[key] = item.slice(0, 300);
    else if (typeof item === 'number' || typeof item === 'boolean' || item === null) details[key] = item;
    else if (Array.isArray(item)) details[key] = item.slice(0, 30).map(value => String(value).slice(0, 120));
  }
  return details;
}

async function writeAudit(
  adminClient: any,
  actorUserId: string,
  action: string,
  details: Record<string, unknown>,
): Promise<void> {
  try {
    await adminClient.from('admin_audit_logs').insert({
      actor_user_id: actorUserId,
      target_user_id: null,
      action,
      details: safeAuditDetails(details),
    });
  } catch {
    // Audit writes are best-effort and never contain credentials or raw samples.
  }
}

function traceQueryString(row: Record<string, unknown>): string {
  const query = row.query && typeof row.query === 'object' ? row.query as Record<string, unknown> : {};
  return [
    query.hotel_name,
    query.hotel_name_en,
    query.city,
    query.country,
  ].map(value => String(value || '')).join(' ').toLowerCase();
}

function rowChannelIds(offers: unknown[]): string[] {
  return Array.from(new Set(offers
    .map(offer => offer && typeof offer === 'object' ? String((offer as Record<string, unknown>).channel_id || '') : '')
    .filter(Boolean)));
}

export function buildOriginalResult(
  trace: Record<string, unknown>,
  channels: Record<string, unknown>[],
  offers: Record<string, unknown>[],
): HotelComparisonResult | null {
  if (!trace?.trace_id) return null;
  const summaryRows = Array.isArray((trace.result_summary as Record<string, unknown> | undefined)?.row_summaries)
    ? ((trace.result_summary as Record<string, unknown>).row_summaries as Array<Record<string, unknown>>)
    : [];
  const sourceRows = summaryRows.length ? summaryRows : channels;
  const rows = sourceRows.map(channel => {
    const channelId = String(channel.channel_id || '');
    const channelOffers = offers
      .filter(offer => String(offer.channel_id || '') === channelId && offer.visibility_internal === true)
      .map(offer => ({
        offer_id: String(offer.offer_id || ''),
        source_row_id: String(offer.source_row_id || ''),
        price_kind: String(offer.price_kind || 'cash') as any,
        currency: String(offer.currency || '') || undefined,
        total_price: offer.total_price === null || offer.total_price === undefined ? undefined : Number(offer.total_price),
        price_per_night: offer.price_per_night === null || offer.price_per_night === undefined ? undefined : Number(offer.price_per_night),
        tax_included: offer.tax_included === null || offer.tax_included === undefined ? null : offer.tax_included === true,
        room_name: String(offer.room_name || '') || undefined,
        rate_plan_name: String(offer.rate_plan_name || '') || undefined,
        meal_plan: String(offer.meal_plan || '') || undefined,
        cancel_policy: String(offer.cancellation_summary || '') || undefined,
        cancellation_class: travelCancellationClass(String(offer.cancellation_summary || ''), null),
        refundable: null,
        perks: offer.benefits_summary ? String(offer.benefits_summary).split('、').filter(Boolean) : [],
      }));
    return {
      row_id: String(channel.channel_id || ''),
      ...(channel.channel_id ? { channel_id: String(channel.channel_id) } : {}),
      channel_label: String(channel.channel_label || ''),
      status: String(channel.status || 'ok') as any,
      message: String(channel.message || ''),
      retrieved_at: String(channel.retrieved_at || trace.completed_at || new Date(0).toISOString()),
      ...(channel.match_summary ? { match_summary: channel.match_summary } : {}),
      offers: channelOffers,
    };
  });
  const query = trace.query && typeof trace.query === 'object' ? trace.query as Record<string, unknown> : {};
  return {
    kind: 'hotel_channel_comparison',
    query: query as any,
    retrieved_at: String(trace.completed_at || new Date(0).toISOString()),
    rows,
    comparable_groups: [],
    reference_groups: [],
    customer_pricing: Boolean((trace.permission_snapshot as Record<string, unknown> | undefined)?.customer_view),
    read_only: true,
    notes: [],
  } as HotelComparisonResult;
}

export function replayRequestFromTrace(trace: Record<string, unknown>) {
  const query = trace.query && typeof trace.query === 'object' ? trace.query as Record<string, unknown> : {};
  const decision = trace.decision && typeof trace.decision === 'object' ? trace.decision as Record<string, unknown> : {};
  const mode = String(decision.channels_mode || query.channels_mode || '');
  const requested = Array.isArray(decision.requested_channels)
    ? decision.requested_channels
    : Array.isArray(query.requested_channels) ? query.requested_channels : [];
  const excluded = Array.isArray(query.excluded_channels) ? query.excluded_channels : [];
  const channels = mode === 'requested'
    ? requested.map(String)
    : mode === 'all'
      ? ['all']
      : undefined;
  return {
    hotelName: String(query.hotel_name || ''),
    ...(query.hotel_name_en ? { hotelNameEn: String(query.hotel_name_en) } : {}),
    ...(query.city ? { city: String(query.city) } : {}),
    ...(query.country ? { country: String(query.country) } : {}),
    checkIn: String(query.check_in || ''),
    checkOut: String(query.check_out || ''),
    adults: Number(query.adults_per_room || query.adults || 2),
    rooms: Number(query.rooms || 1),
    children: Number(query.children || 0),
    childAges: Array.isArray(query.child_ages) ? query.child_ages.map(Number) : [],
    currency: String(query.currency || 'CNY'),
    ...(query.room_keyword ? { roomKeyword: String(query.room_keyword) } : {}),
    ...(channels ? { channels } : {}),
    ...(excluded.length ? { excludeChannels: excluded.map(String) } : {}),
  };
}

export async function handleAdminTravelDiagnostics(
  request: Request,
  deps: AdminTravelDiagnosticsDeps,
): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: '只支持 POST' }, 405);

  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) return json({ error: '请先登录' }, 401);
  const supabaseUrl = deps.env('SUPABASE_URL') || '';
  const anonKey = deps.env('SUPABASE_ANON_KEY') || '';
  const serviceRoleKey = deps.env('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !anonKey || !serviceRoleKey) return json({ error: '诊断服务配置不完整' }, 503);

  const userClient = deps.createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
  const adminClient = deps.createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const { data: { user }, error: userError } = await userClient.auth.getUser();
  if (userError || !user) return json({ error: '登录已过期，请重新登录' }, 401);
  const { data: profile, error: profileError } = await userClient
    .from('profiles')
    .select('role,account_status')
    .eq('user_id', user.id)
    .maybeSingle();
  if (profileError) return json({ error: '账户权限数据暂不可用' }, 503);
  if (!profile || profile.role !== 'admin' || profile.account_status !== 'approved') {
    return json({ error: '仅专项管理员可以查看、导出、删除或重放查询诊断' }, 403);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid');
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: '请求格式不正确' }, 400);
  }
  const action = String(body.action || 'list_traces');
  const nowIso = (deps.now?.() || new Date()).toISOString();

  if (action === 'list_traces') {
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(body.limit) || 30)));
    const offset = Math.max(0, Math.trunc(Number(body.offset) || 0));
    const { data, error } = await adminClient
      .from('travel_query_traces')
      .select('trace_id,user_id,conversation_id,run_id,tool_name,parent_trace_id,entry,status,started_at,completed_at,duration_ms,query,permission_snapshot,result_summary,anomaly,sample_storage,sample_allowed,retention_until,created_at')
      .order('started_at', { ascending: false })
      .limit(1000);
    if (error) return json({ error: '查询诊断暂不可用' }, 503);
    const traceId = String(body.trace_id || body.search || '').trim().toLowerCase();
    const hotel = String(body.hotel || '').trim().toLowerCase();
    const channel = String(body.channel || '').trim().toLowerCase();
    const status = String(body.status || '').trim().toLowerCase();
    const from = String(body.from || '').trim();
    const to = String(body.to || '').trim();
    const filtered = (Array.isArray(data) ? data : []).filter((row: Record<string, unknown>) => {
      if (traceId && !String(row.trace_id || '').toLowerCase().includes(traceId)) return false;
      if (hotel && !traceQueryString(row).includes(hotel)) return false;
      if (status && String(row.status || '').toLowerCase() !== status) return false;
      if (channel) {
        const summaries = Array.isArray((row.result_summary as Record<string, unknown>)?.row_summaries)
          ? (row.result_summary as Record<string, unknown>).row_summaries as Array<Record<string, unknown>>
          : [];
        if (!summaries.some(item => String(item.channel_id || '') === channel || String(item.channel_label || '').toLowerCase().includes(channel))) return false;
      }
      if (from && String(row.started_at || '') < from) return false;
      if (to && String(row.started_at || '') > to) return false;
      if (body.anomaly === true && row.anomaly !== true) return false;
      return true;
    });
    return json({
      data: {
        traces: filtered.slice(offset, offset + limit),
        total: filtered.length,
        limit,
        offset,
        generatedAt: nowIso,
      },
    });
  }

  if (action === 'get_trace' || action === 'export_trace') {
    const traceId = String(body.trace_id || '').trim();
    if (!traceId || traceId.length > 120) return json({ error: '缺少查询编号' }, 400);
    const { data: trace, error } = await adminClient
      .from('travel_query_traces')
      .select('*')
      .eq('trace_id', traceId)
      .maybeSingle();
    if (error) return json({ error: '查询诊断暂不可用' }, 503);
    if (!trace) return json({ error: '查询编号不存在或已过期清理' }, 404);
    const [channels, offers, displays, alerts] = await Promise.all([
      adminClient.from('travel_trace_channels').select('*').eq('trace_id', traceId).order('order_index', { ascending: true }),
      adminClient.from('travel_trace_offers').select('*').eq('trace_id', traceId).order('order_index', { ascending: true }),
      adminClient.from('travel_trace_displays').select('*').eq('trace_id', traceId).order('received_at', { ascending: false }),
      adminClient.from('travel_diagnostic_alerts').select('*').eq('trace_id', traceId).order('created_at', { ascending: false }),
    ]);
    const payload = {
      trace,
      channels: channels.data || [],
      offers: offers.data || [],
      displays: displays.data || [],
      alerts: alerts.data || [],
      retention: {
        metadata_until: trace.retention_until,
        sample_until: trace.sample_retention_until,
        sample_storage: trace.sample_storage,
      },
      generatedAt: nowIso,
    };
    await writeAudit(adminClient, user.id, action === 'export_trace' ? 'travel_diagnostics_exported' : 'travel_diagnostics_viewed', {
      trace_id: traceId,
      user_id: trace.user_id,
    });
    return json({ data: payload });
  }

  if (action === 'delete_trace') {
    const traceId = String(body.trace_id || '').trim();
    if (!traceId) return json({ error: '缺少查询编号' }, 400);
    const { data: trace } = await adminClient.from('travel_query_traces').select('user_id').eq('trace_id', traceId).maybeSingle();
    if (!trace) return json({ error: '查询编号不存在' }, 404);
    const { error } = await adminClient.from('travel_query_traces').delete().eq('trace_id', traceId);
    if (error) return json({ error: '删除失败' }, 503);
    await writeAudit(adminClient, user.id, 'travel_diagnostics_deleted', { trace_id: traceId, user_id: trace.user_id });
    return json({ data: { trace_id: traceId, deleted: true, associatedRowsDeletedByCascade: true } });
  }

  if (action === 'cleanup') {
    const { data, error } = await adminClient.rpc('purge_travel_diagnostics', {
      p_metadata_days: Math.max(1, Math.trunc(Number(body.metadata_days) || 90)),
      p_sample_days: Math.max(1, Math.trunc(Number(body.sample_days) || 7)),
      p_anomaly_days: Math.max(1, Math.trunc(Number(body.anomaly_days) || 30)),
    });
    if (error) return json({ error: '清理暂不可用，请确认已应用第十轮诊断迁移' }, 503);
    await writeAudit(adminClient, user.id, 'travel_diagnostics_cleaned', { result: typeof data === 'object' ? 'reported' : String(data) });
    return json({ data });
  }

  if (action === 'classify_trace') {
    const traceId = String(body.trace_id || '').trim();
    const category = String(body.category || '').trim();
    if (!traceId || !['misclassified', 'missing_benefit', 'wrong_merge'].includes(category)) {
      return json({ error: '需要查询编号和分类（误归类/遗漏权益/错误合并）' }, 400);
    }
    const { data: trace } = await adminClient.from('travel_query_traces').select('trace_id,user_id').eq('trace_id', traceId).maybeSingle();
    if (!trace) return json({ error: '查询编号不存在' }, 404);
    const { data, error } = await adminClient.from('travel_diagnostic_alerts').insert({
      trace_id: traceId,
      user_id: trace.user_id,
      kind: `feedback_${category}`,
      message: String(body.note || '').slice(0, 500),
    }).select('*').single();
    if (error) return json({ error: '标记失败' }, 503);
    await writeAudit(adminClient, user.id, 'travel_diagnostics_classified', { trace_id: traceId, category, offer_id: body.offer_id ? String(body.offer_id) : '' });
    return json({ data });
  }

  if (action === 'save_replay_sample') {
    const traceId = String(body.trace_id || '').trim();
    const { data: trace } = await adminClient.from('travel_query_traces').select('*').eq('trace_id', traceId).maybeSingle();
    if (!trace) return json({ error: '查询编号不存在' }, 404);
    if (trace.sample_allowed !== true || !trace.samples || typeof trace.samples !== 'object') {
      return json({ error: '该查询没有可留存的重放样本（未获留存许可、已过期或缺少解析输出）' }, 409);
    }
    if (body.redaction_reviewed !== true) return json({ error: '请先确认脱敏审核' }, 400);
    const { data, error } = await adminClient.from('travel_replay_samples').insert({
      user_id: trace.user_id,
      name: String(body.name || `trace ${traceId}`).slice(0, 120),
      source_trace_id: traceId,
      sample: {
        query: trace.query,
        permission_snapshot: trace.permission_snapshot,
        config_snapshot: trace.config_snapshot,
        decision: trace.decision,
        samples: trace.samples,
        fixed_at: trace.completed_at,
      },
      permission_confirmed: trace.config_snapshot?.sample_retention_permitted === true || trace.sample_allowed === true,
      redaction_reviewed: true,
      created_by: user.id,
      expires_at: new Date((deps.now?.() || new Date()).getTime() + 7 * 86400000).toISOString(),
    }).select('*').single();
    if (error) return json({ error: '样本保存失败' }, 503);
    await writeAudit(adminClient, user.id, 'travel_replay_sample_saved', { trace_id: traceId, sample_id: data.id });
    return json({ data });
  }

  if (action === 'list_replay_samples') {
    const { data, error } = await adminClient
      .from('travel_replay_samples')
      .select('id,user_id,name,source_trace_id,permission_confirmed,redaction_reviewed,created_at,expires_at')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) return json({ error: '样本列表暂不可用' }, 503);
    return json({ data: { samples: data || [] } });
  }

  if (action === 'delete_replay_sample') {
    const id = String(body.sample_id || '').trim();
    if (!id) return json({ error: '缺少样本编号' }, 400);
    const { error } = await adminClient.from('travel_replay_samples').delete().eq('id', id);
    if (error) return json({ error: '删除样本失败' }, 503);
    await writeAudit(adminClient, user.id, 'travel_replay_sample_deleted', { sample_id: id });
    return json({ data: { sample_id: id, deleted: true } });
  }

  if (action === 'replay_trace') {
    const traceId = String(body.trace_id || '').trim();
    if (!traceId) return json({ error: '缺少查询编号' }, 400);
    const { data: trace, error } = await adminClient.from('travel_query_traces').select('*').eq('trace_id', traceId).maybeSingle();
    if (error) return json({ error: '查询诊断暂不可用' }, 503);
    if (!trace) return json({ error: '查询编号不存在或已过期清理' }, 404);
    if (trace.sample_allowed !== true || !trace.samples || typeof trace.samples !== 'object' || !Object.keys(trace.samples).length) {
      return json({
        error: trace.sample_allowed !== true
          ? '该查询未获得脱敏样本留存许可，只能查看原记录，不能重放。'
          : '该查询没有保留解析层输出（或样本已过期），只能重放到已保存的元数据层；不会回源供应商。',
        data: { trace_id: traceId, replayable: false, sample_storage: trace.sample_storage },
      }, 409);
    }
    const [channelsRes, offersRes] = await Promise.all([
      adminClient.from('travel_trace_channels').select('*').eq('trace_id', traceId).order('order_index', { ascending: true }),
      adminClient.from('travel_trace_offers').select('*').eq('trace_id', traceId).order('order_index', { ascending: true }),
    ]);
    const traceChannels = channelsRes.data || [];
    const traceOffers = offersRes.data || [];
    const views = Array.isArray(trace.config_snapshot?.effective_views)
      ? trace.config_snapshot.effective_views as TravelChannelAdminView[]
      : [];
    if (!views.length) return json({ error: '原查询缺少有效配置快照，无法安全重放。' }, 409);
    const original = buildOriginalResult(trace, traceChannels, traceOffers);
    const permission = trace.permission_snapshot || {};
    const selectedChannelIds = Array.isArray(trace.decision?.effective_selected_channels)
      ? (trace.decision.effective_selected_channels as Array<Record<string, unknown>>)
          .map(item => String(item.channel_id || '')).filter(Boolean)
      : undefined;
    const result = await replayTravelComparison({
      query: replayRequestFromTrace(trace) as any,
      customerView: permission.customer_view === true,
      customerPointsView: permission.customer_points_view === true,
      views,
      currencyRates: trace.config_snapshot?.currency_rates || undefined,
      samples: trace.samples,
      fixedNow: new Date(trace.completed_at || trace.started_at || nowIso),
      traceId,
      original,
      settingsReady: trace.config_snapshot?.settings_ready !== false,
      ...(selectedChannelIds ? { selectedChannelIds } : {}),
    });
    const diff = original ? result.diff : diffTravelComparison(null, result.result);
    await writeAudit(adminClient, user.id, 'travel_diagnostics_replayed', {
      trace_id: traceId,
      before_offers: (diff as any)?.summary?.before_offers,
      after_offers: (diff as any)?.summary?.after_offers,
    });
    return json({
      data: {
        trace_id: traceId,
        replayable: true,
        fixed_at: trace.completed_at,
        result: result.result,
        diff,
        limitations: result.limitations,
        original_available: Boolean(original),
        note: '离线重放未发送供应商/模型请求，未写订单、渠道统计、缓存或酒店身份资料。',
      },
    });
  }

  if (action === 'list_identities') {
    const { data, error } = await adminClient
      .from('hotel_profiles')
      .select('user_id,match_key,city,hotel_name,hotel_name_en,aliases,chain_code,hotel_code,sabre_code,directrate_hotel_code,loyalty_program,points_eligibility,perks_eligibility,eligibility_verified_at,profile_verified_at,updated_at,sabre_identity_status,sabre_identity_source,sabre_identity_aid,sabre_verified_at,sabre_validation_note,sabre_manual_lock,identity_version,identity_updated_at,country_code')
      .order('updated_at', { ascending: false })
      .limit(1000);
    if (error) return json({ error: '酒店身份资料暂不可用，请确认已应用第十轮迁移' }, 503);
    const rows = Array.isArray(data) ? data : [];
    const userIds = Array.from(new Set(rows.map((row: Record<string, unknown>) => String(row.user_id || '')).filter(Boolean)));
    let profiles: Record<string, { email?: string; display_name?: string }> = {};
    if (userIds.length) {
      const profileResult = await adminClient
        .from('profiles')
        .select('user_id,email,display_name')
        .in('user_id', userIds);
      for (const profile of profileResult.data || []) profiles[String(profile.user_id)] = profile;
    }
    const identityRows = rows.map((row: Record<string, unknown>) => ({
      ...row,
      owner_email: profiles[String(row.user_id)]?.email || '',
      owner_name: profiles[String(row.user_id)]?.display_name || '',
    }));
    const search = String(body.search || '').trim().toLowerCase();
    const filtered = identityRows.filter((row: Record<string, unknown>) => {
      if (body.user_id && String(row.user_id) !== String(body.user_id)) return false;
      if (body.status && String(row.sabre_identity_status || 'unverified') !== String(body.status)) return false;
      if (search && ![
        row.hotel_name, row.hotel_name_en, row.city, row.match_key, row.owner_email,
      ].join(' ').toLowerCase().includes(search)) return false;
      return true;
    });
    return json({ data: { identities: filtered, retentionPermissionConfigured: deps.env('SABRE_IDENTITY_RETENTION_PERMITTED') === 'true' } });
  }

  if (action === 'identity_history') {
    const userId = String(body.user_id || '').trim();
    const matchKey = String(body.match_key || '');
    if (!userId || !matchKey) return json({ error: '缺少账号或酒店资料标识' }, 400);
    const { data, error } = await adminClient
      .from('hotel_profile_identity_history')
      .select('*')
      .eq('user_id', userId)
      .eq('match_key', matchKey)
      .order('changed_at', { ascending: false })
      .limit(100);
    if (error) return json({ error: '身份历史暂不可用' }, 503);
    return json({ data: { history: data || [] } });
  }

  if (action === 'identity_action') {
    const userId = String(body.user_id || '').trim();
    const matchKey = String(body.match_key || '');
    const operation = String(body.operation || '').trim();
    if (!userId || !matchKey || !['lock', 'unlock', 'confirm', 'unbind', 'suspend', 'correct'].includes(operation)) {
      return json({ error: '身份操作参数不完整' }, 400);
    }
    const result = await adminUpdateSabreIdentity(adminClient, {
      actorId: user.id,
      userId,
      matchKey,
      action: operation as any,
      chainCode: body.chain_code ? String(body.chain_code) : undefined,
      hotelCode: body.hotel_code ? String(body.hotel_code) : undefined,
      sabreCode: body.sabre_code ? String(body.sabre_code) : undefined,
      aid: body.aid ? String(body.aid) : undefined,
      note: body.note ? String(body.note) : '',
      now: deps.now?.() || new Date(),
    });
    if (!result.ok) return json({ error: '身份操作未完成', data: result }, 409);
    await writeAudit(adminClient, user.id, 'hotel_identity_admin_action', {
      target_user_id: userId,
      match_key: matchKey,
      operation,
      reason: result.reason,
    });
    return json({ data: result });
  }

  return json({ error: '不支持的操作' }, 400);
}
