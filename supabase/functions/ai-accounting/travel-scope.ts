/**
 * Confirmed travel query scope for one conversation/task.
 *
 * The model decides semantics and records explicit user requirements through
 * set_travel_scope. The execution layer then inherits those restrictions for
 * every later travel call in the task: batch, single-channel, retry, refresh
 * and identity-helper lookups. A model's exploratory `channels: [A]` choice is
 * NOT treated as a user prohibition of other channels; only an explicit
 * set_travel_scope declaration can create an only-channel or stop boundary.
 */
import type { TravelChannelAdminView } from './travel-channel-settings.ts';
import { resolveTravelChannelId } from './travel-comparison.ts';
import {
  customerTravelChannelLabel,
  travelChannelCustomerEligible,
  travelChannelCustomerReferenceEligible,
} from './travel-pricing.ts';

export type TravelScopeService = 'hotel' | 'flight' | 'activity';
export type TravelScopeAudience = 'internal' | 'customer';
export type TravelScopePart = {
  only?: string[];
  exclude?: string[];
  disabled?: boolean;
};

export type TravelTaskScope = {
  version: 1;
  audience: TravelScopeAudience;
  services: Record<TravelScopeService, TravelScopePart>;
  stop_queries: boolean;
  updated_at?: string;
};

type Rec = Record<string, unknown>;

const isRec = (value: unknown): value is Rec =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const asText = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

const asList = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(item => asText(item)).filter(Boolean) : [];

const SERVICES: TravelScopeService[] = ['hotel', 'flight', 'activity'];
const SERVICE_LABELS: Record<TravelScopeService, string> = {
  hotel: '酒店',
  flight: '机票',
  activity: '活动',
};

export function isTravelScopeService(value: unknown): value is TravelScopeService {
  return value === 'hotel' || value === 'flight' || value === 'activity';
}

export function emptyTravelScope(audience: TravelScopeAudience): TravelTaskScope {
  return {
    version: 1,
    audience,
    services: { hotel: {}, flight: {}, activity: {} },
    stop_queries: false,
  };
}

function hasPriceCapability(view: TravelChannelAdminView, service: TravelScopeService): boolean {
  const capabilities = Array.isArray(view.capabilities) ? view.capabilities.map(String) : [];
  if (service === 'hotel') {
    return capabilities.some(capability => [
      'hotel_rates', 'hotel_public_price', 'hotel_award', 'hotel_perks', 'hotel_nl_reference',
    ].includes(capability));
  }
  if (service === 'flight') return capabilities.includes('flight_search');
  return capabilities.includes('activity_search');
}

function customerEligible(service: TravelScopeService, channelId: string, allowPoints = false): boolean {
  return service === 'hotel'
    ? travelChannelCustomerReferenceEligible(channelId, 'hotel', { allowPoints })
    : travelChannelCustomerEligible(channelId, service);
}

function channelLabel(
  channelId: string,
  views: TravelChannelAdminView[],
  customerView: boolean,
  allowPoints = false,
): string {
  if (customerView) return customerTravelChannelLabel(channelId, '该渠道', { allowPoints }) || '该渠道';
  return views.find(view => view.id === channelId)?.label || views.find(view => view.id === channelId)?.serviceName || channelId;
}

function resolveKnownChannel(
  raw: unknown,
  views: TravelChannelAdminView[],
): string | null {
  const text = asText(raw).toLowerCase();
  if (!text) return null;
  const alias = resolveTravelChannelId(text);
  if (alias) return alias;
  return views.find(view => view.id.toLowerCase() === text)?.id || null;
}

function servicePriceIds(
  views: TravelChannelAdminView[],
  service: TravelScopeService,
  customerView: boolean,
  allowPoints = false,
): string[] {
  return views
    .filter(view => !view.isHelper && hasPriceCapability(view, service)
      && (!customerView || customerEligible(service, view.id, allowPoints)))
    .map(view => view.id);
}

function serviceDefaultIds(
  views: TravelChannelAdminView[],
  service: TravelScopeService,
  customerView: boolean,
  allowPoints = false,
): string[] {
  return views
    .filter(view => view.enabled && view.isDefault && !view.isHelper && hasPriceCapability(view, service)
      && (!customerView || customerEligible(service, view.id, allowPoints)))
    .map(view => view.id);
}

function normalizeScopeChannels(
  values: unknown,
  service: TravelScopeService,
  views: TravelChannelAdminView[],
  customerView: boolean,
  requirePriceChannel: boolean,
  allowPoints = false,
): { ids: string[]; bad: string[] } {
  const ids: string[] = [];
  const bad: string[] = [];
  for (const raw of asList(values)) {
    const id = resolveKnownChannel(raw, views);
    if (!id) {
      bad.push(raw);
      continue;
    }
    const view = views.find(item => item.id === id);
    const customerAllowed = !customerView || customerEligible(service, id, allowPoints);
    const priceAllowed = !requirePriceChannel || (view ? !view.isHelper && hasPriceCapability(view, service) : false);
    if (!view || !customerAllowed || !priceAllowed) {
      bad.push(raw);
      continue;
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return { ids, bad };
}

export function hydrateTravelScope(
  stored: unknown,
  options: { audience: TravelScopeAudience; views: TravelChannelAdminView[]; customerPointsView?: boolean },
): TravelTaskScope {
  const scope = emptyTravelScope(options.audience);
  if (!isRec(stored)) return scope;
  const allowPoints = options.audience === 'customer' && options.customerPointsView === true;
  const services = isRec(stored.services) ? stored.services : {};
  for (const service of SERVICES) {
    const part = isRec(services[service]) ? services[service] : {};
    const only = normalizeScopeChannels(part.only_channels ?? part.only, service, options.views, options.audience === 'customer', true, allowPoints).ids;
    const exclude = normalizeScopeChannels(part.exclude_channels ?? part.exclude, service, options.views, options.audience === 'customer', false, allowPoints).ids;
    if (only.length) scope.services[service].only = only;
    if (exclude.length) scope.services[service].exclude = exclude;
    if (part.disabled === true) scope.services[service].disabled = true;
  }
  scope.stop_queries = stored.stop_queries === true;
  if (typeof stored.updated_at === 'string' && stored.updated_at) scope.updated_at = stored.updated_at;
  return scope;
}

export function safeTravelScope(scope: TravelTaskScope, customerView: boolean, customerPointsView = false): Rec {
  const services: Rec = {};
  for (const service of SERVICES) {
    const part = scope.services[service];
    const output: Rec = {};
    const mapChannels = (values: string[] | undefined): string[] => (values || [])
      .map(id => customerView ? customerTravelChannelLabel(id, '', { allowPoints: customerPointsView }) || '' : id)
      .filter(Boolean);
    const only = mapChannels(part.only);
    const exclude = mapChannels(part.exclude);
    if (only.length) output.only_channels = only;
    if (exclude.length) output.exclude_channels = exclude;
    if (part.disabled === true) output.disabled = true;
    if (Object.keys(output).length) services[service] = output;
  }
  return {
    version: 1,
    audience: customerView ? 'customer' : 'internal',
    stop_queries: scope.stop_queries === true,
    services,
    ...(scope.updated_at ? { updated_at: scope.updated_at } : {}),
  };
}

/**
 * Apply a structured model declaration. The declaration is validated before
 * anything is changed, so an invalid tool call cannot partially widen or
 * narrow the scope.
 */
export function applyTravelScopeDeclaration(
  scope: TravelTaskScope,
  declaration: Rec,
  options: {
    views: TravelChannelAdminView[];
    customerView: boolean;
    customerPointsView?: boolean;
    now?: Date;
  },
): TravelTaskScope {
  const mode = asText(declaration.mode);
  const rawService = asText(declaration.service);
  const serviceAll = rawService === 'all';
  const service = isTravelScopeService(rawService) ? rawService : null;
  if (!['only', 'exclude', 'all', 'none', 'stop', 'resume'].includes(mode)) {
    throw new Error('查询范围缺少有效的 mode（only、exclude、all、none、stop 或 resume）。');
  }
  if (!service && !serviceAll) {
    throw new Error('查询范围需要有效的 service（hotel、flight、activity 或 all）。');
  }
  if (['only', 'exclude'].includes(mode) && !service) {
    throw new Error('only 或 exclude 必须指定 hotel、flight 或 activity 中的一个服务，不能使用 all。');
  }
  const next: TravelTaskScope = {
    ...scope,
    services: {
      hotel: { ...scope.services.hotel },
      flight: { ...scope.services.flight },
      activity: { ...scope.services.activity },
    },
  };
  const targets: TravelScopeService[] = service ? [service] : SERVICES;
  if (mode === 'stop') {
    next.stop_queries = true;
  } else if (mode === 'resume') {
    next.stop_queries = false;
  } else if (mode === 'all' || mode === 'none') {
    for (const target of targets) next.services[target] = mode === 'none' ? { disabled: true } : {};
  } else {
    const target = service as TravelScopeService;
    const channels = normalizeScopeChannels(
      declaration.channels,
      target,
      options.views,
      options.customerView,
      mode === 'only',
      options.customerPointsView === true,
    );
    if (channels.bad.length) {
      const labels = channels.bad.map(raw => {
        const id = resolveKnownChannel(raw, options.views);
        return id ? channelLabel(id, options.views, options.customerView, options.customerPointsView === true) : raw;
      }).join('、');
      throw new Error(`当前视图不能查询这些渠道：${labels}。请改用可用渠道，或先核对范围。`);
    }
    if (!channels.ids.length) {
      throw new Error(`请为 ${mode === 'only' ? 'only' : 'exclude'} 指定至少一个有效渠道；要停用某类查询请使用 mode=none。`);
    }
    if (mode === 'only') {
      next.services[target] = { only: channels.ids };
    } else {
      const existing = new Set(next.services[target].exclude || []);
      for (const id of channels.ids) existing.add(id);
      next.services[target] = { ...next.services[target], exclude: Array.from(existing) };
    }
  }
  next.updated_at = (options.now || new Date()).toISOString();
  return next;
}

export type TravelScopeRow = {
  result?: unknown;
  arguments?: unknown;
  created_at?: string;
};

export async function loadTravelTaskScope(
  client: { from(table: string): any } | null,
  options: {
    userId: string;
    conversationId: string | null;
    audience: TravelScopeAudience;
    views: TravelChannelAdminView[];
    customerPointsView?: boolean;
  },
): Promise<TravelTaskScope> {
  const empty = emptyTravelScope(options.audience);
  if (!client || !options.userId || !options.conversationId) return empty;
  try {
    let resolved: TravelTaskScope | null = null;
    let scopeRowTime = NaN;
    const { data, error } = await client
      .from('assistant_tool_calls')
      .select('result,created_at')
      .eq('conversation_id', options.conversationId)
      .eq('user_id', options.userId)
      .eq('tool_name', 'set_travel_scope')
      .eq('status', 'completed')
      .order('created_at', { ascending: false })
      .limit(20);
    if (error || !Array.isArray(data)) return empty;
    const rows = (data as TravelScopeRow[]).slice().sort((left, right) =>
      Date.parse(String(right.created_at || '')) - Date.parse(String(left.created_at || '')));
    for (const row of rows) {
      let result: unknown = row.result;
      if (typeof result === 'string') {
        try { result = JSON.parse(result); } catch { continue; }
      }
      const stored = isRec(result) && isRec(result.travel_scope) ? result.travel_scope : null;
      if (!stored || stored.audience !== options.audience) continue;
      resolved = hydrateTravelScope(stored, options);
      scopeRowTime = Date.parse(String(row.created_at || ''));
      if (Number.isFinite(scopeRowTime)) resolved.updated_at = String(row.created_at);
      break;
    }

    // A first compare call that explicitly excluded a channel is also a
    // structured declaration. Preserve that exclusion across turns (including
    // after the browser context is gone) unless a newer scope declaration
    // cleared it. A later call that merely omitted exclude_channels still has
    // the inherited list recorded, so it cannot silently clear the boundary.
    try {
      const compareQuery = await client
        .from('assistant_tool_calls')
        .select('arguments,created_at')
        .eq('conversation_id', options.conversationId)
        .eq('user_id', options.userId)
        .eq('tool_name', 'compare_travel_hotels')
        .eq('status', 'completed')
        .order('created_at', { ascending: false })
        .limit(5);
      const compareRows = Array.isArray(compareQuery?.data)
        ? (compareQuery.data as TravelScopeRow[]).slice().sort((left, right) =>
          Date.parse(String(right.created_at || '')) - Date.parse(String(left.created_at || '')))
        : [];
      const latest = compareRows[0];
      const compareTime = Date.parse(String(latest?.created_at || ''));
      if (latest && Number.isFinite(compareTime) && (!Number.isFinite(scopeRowTime) || compareTime > scopeRowTime)) {
        let compareArgs: unknown = latest.arguments;
        if (typeof compareArgs === 'string') {
          try { compareArgs = JSON.parse(compareArgs); } catch { compareArgs = null; }
        }
        if (isRec(compareArgs) && Array.isArray(compareArgs.exclude_channels)) {
          const declared = normalizeScopeChannels(
            compareArgs.exclude_channels,
            'hotel',
            options.views,
            options.audience === 'customer',
            false,
            options.audience === 'customer' && options.customerPointsView === true,
          ).ids;
          if (declared.length) {
            const base = resolved || emptyTravelScope(options.audience);
            const existing = new Set(base.services.hotel.exclude || []);
            for (const id of declared) existing.add(id);
            base.services.hotel.exclude = Array.from(existing);
            base.updated_at = String(latest.created_at);
            resolved = base;
          }
        }
      }
    } catch (error) {
      console.warn('travel scope compare history unavailable', error instanceof Error ? error.message : error);
    }
    if (resolved) return resolved;
  } catch (error) {
    console.warn('travel scope unavailable', error instanceof Error ? error.message : error);
  }
  return empty;
}

function appendUnique(base: string[], extra: string[]): string[] {
  const output = [...base];
  for (const value of extra) if (!output.includes(value)) output.push(value);
  return output;
}

function normalizedChannelArgs(value: unknown, views: TravelChannelAdminView[]): {
  all: boolean;
  ids: string[];
  unknown: string[];
} {
  if (!Array.isArray(value)) return { all: false, ids: [], unknown: [] };
  const ids: string[] = [];
  const unknown: string[] = [];
  let all = false;
  for (const raw of value) {
    const text = asText(raw);
    if (!text) continue;
    const lower = text.toLowerCase();
    if (lower === 'all' || text === '全部') { all = true; continue; }
    const id = resolveKnownChannel(text, views);
    if (id) { if (!ids.includes(id)) ids.push(id); }
    else if (!unknown.includes(text)) unknown.push(text);
  }
  return { all, ids, unknown };
}

function restrictionActive(part: TravelScopePart): boolean {
  return part.disabled === true
    || (Array.isArray(part.only) && part.only.length > 0)
    || (Array.isArray(part.exclude) && part.exclude.length > 0);
}

function allowedForPart(
  views: TravelChannelAdminView[],
  service: TravelScopeService,
  part: TravelScopePart,
  customerView: boolean,
  allowPoints = false,
): string[] {
  let allowed = servicePriceIds(views, service, customerView, allowPoints);
  if (part.only?.length) allowed = allowed.filter(id => part.only!.includes(id));
  if (part.exclude?.length) allowed = allowed.filter(id => !part.exclude!.includes(id));
  return allowed;
}

function scopeRejection(
  message: string,
): never {
  throw new Error(message);
}

/**
 * Apply the confirmed scope to a travel tool call. It never forwards a call
 * that would widen an explicit only/exclude/stop boundary.
 */
export function applyTravelScopeToToolArgs(
  toolName: string,
  args: Rec,
  scope: TravelTaskScope,
  options: {
    views: TravelChannelAdminView[];
    customerView: boolean;
    customerPointsView?: boolean;
  },
): Rec {
  const service: TravelScopeService | null = toolName === 'search_travel_flights'
    ? 'flight'
    : toolName === 'search_travel_activities'
      ? 'activity'
      : ['compare_travel_hotels', 'search_travel_hotels', 'get_travel_hotel_tags', 'get_travel_hotel_info', 'get_travel_hotel_rates'].includes(toolName)
        ? 'hotel'
        : null;
  if (!service) return args;
  if (scope.stop_queries) {
    scopeRejection('当前任务已明确停止旅行查询，未启动新的供应商请求；如用户已改口，请先恢复查询范围。');
  }
  const part = scope.services[service];
  if (part.disabled) {
    scopeRejection(`当前任务已关闭${SERVICE_LABELS[service]}查询，未发送请求；如用户已改口，请先更新范围。`);
  }
  if (!restrictionActive(part)) return args;
  const views = options.views;
  const customerView = options.customerView;
  const allowPoints = customerView && options.customerPointsView === true;
  const allowed = allowedForPart(views, service, part, customerView, allowPoints);
  if (part.only?.length && !allowed.length) {
    scopeRejection(`当前任务只允许的${SERVICE_LABELS[service]}渠道均不可用或无权查询，未发送新的请求。`);
  }
  const excludedLabels = (part.exclude || [])
    .map(id => channelLabel(id, views, customerView, allowPoints))
    .join('、');
  const onlyLabels = (part.only || [])
    .map(id => channelLabel(id, views, customerView, allowPoints))
    .join('、');

  // Legacy single-channel tools speak only to RollingGo.
  if (['search_travel_hotels', 'get_travel_hotel_tags', 'get_travel_hotel_info', 'get_travel_hotel_rates'].includes(toolName)) {
    if (part.exclude?.includes('rollinggo')) {
      scopeRejection(`当前任务已排除 ${channelLabel('rollinggo', views, customerView, allowPoints)}，不能调用其单渠道工具；未发送请求。`);
    }
    if (part.only?.length && !part.only.includes('rollinggo')) {
      scopeRejection(`当前任务只允许查询：${onlyLabels || '其它渠道'}；未调用 ${channelLabel('rollinggo', views, customerView, allowPoints)} 单渠道工具。`);
    }
    return args;
  }

  const channels = normalizedChannelArgs(args.channels, views);
  const restrictChannels = part.only?.length ? allowed : null;

  if (service === 'hotel' && toolName === 'compare_travel_hotels') {
    // Exclusions are inherited by the shared planner, including its identity
    // helper. Existing exclusions are unioned; an omitted field never clears
    // them. To remove one, the model must explicitly call set_travel_scope.
    const existingExclude = normalizedChannelArgs(args.exclude_channels, views);
    const effectiveExclude = appendUnique(
      [...existingExclude.ids, ...existingExclude.unknown],
      part.exclude || [],
    );
    const next: Rec = { ...args };
    if (effectiveExclude.length) next.exclude_channels = effectiveExclude;
    if (channels.all) {
      if (channels.unknown.length) {
        scopeRejection(`无法识别渠道范围：${channels.unknown.join('、')}；未发送新的请求。`);
      }
      if (restrictChannels) {
        if (!restrictChannels.length) scopeRejection('当前任务只允许的酒店渠道均不可用，未发送新的请求。');
        next.channels = restrictChannels;
      } else if (part.exclude?.length) {
        // Keep default planning semantics but make "all" include only channels
        // that are not explicitly excluded.
        next.channels = allowed;
        if (!allowed.length) scopeRejection('当前任务排除的酒店渠道之外没有可用渠道，未发送新的请求。');
      }
    } else if (channels.ids.length || channels.unknown.length) {
      for (const id of channels.ids) {
        if (part.only?.length && !part.only.includes(id)) {
          scopeRejection(`当前任务只允许查询：${onlyLabels}；未发送包含其它渠道的请求。`);
        }
        if (part.exclude?.includes(id)) {
          scopeRejection(`当前任务已排除 ${channelLabel(id, views, customerView, allowPoints)}；未发送包含该渠道的请求。`);
        }
      }
      next.channels = [...channels.ids, ...channels.unknown];
    } else if (restrictChannels) {
      if (!restrictChannels.length) scopeRejection('当前任务只允许的酒店渠道均不可用，未发送新的请求。');
      next.channels = restrictChannels;
    }
    if (Array.isArray(args.refresh_channels) && (part.only?.length || part.exclude?.length)) {
      const refresh = normalizedChannelArgs(args.refresh_channels, views);
      if (refresh.all) {
        const refreshable = allowed.length ? allowed : restrictChannels || allowed;
        if (!refreshable.length) scopeRejection('当前任务没有可刷新的渠道，未发送新的请求。');
        next.refresh_channels = refreshable;
      } else {
        for (const id of refresh.ids) {
          if (!allowed.includes(id)) {
          scopeRejection(`当前任务范围不允许刷新 ${channelLabel(id, views, customerView, allowPoints)}；未发送新的请求。`);
          }
        }
        next.refresh_channels = [...refresh.ids, ...refresh.unknown];
      }
    }
    return next;
  }

  // Flight/activity comparison tools have channels but no exclude parameter.
  const next: Rec = { ...args };
  if (channels.all) {
    if (channels.unknown.length) {
      scopeRejection(`无法识别渠道范围：${channels.unknown.join('、')}；未发送新的请求。`);
    }
    if (!allowed.length) scopeRejection(`当前任务没有可用的${SERVICE_LABELS[service]}渠道，未发送新的请求。`);
    next.channels = allowed;
  } else if (channels.ids.length || channels.unknown.length) {
    for (const id of channels.ids) {
      if (part.only?.length && !part.only.includes(id)) {
        scopeRejection(`当前任务只允许查询：${onlyLabels}；未发送包含其它渠道的请求。`);
      }
        if (part.exclude?.includes(id)) {
          scopeRejection(`当前任务已排除 ${channelLabel(id, views, customerView, allowPoints)}；未发送包含该渠道的请求。`);
      }
    }
    next.channels = [...channels.ids, ...channels.unknown];
  } else if (!part.only?.length && part.exclude?.length) {
    // Preserve default participation, not all eligible channels.
    const defaults = serviceDefaultIds(views, service, customerView, allowPoints).filter(id => !part.exclude!.includes(id));
    if (!defaults.length) scopeRejection(`当前任务排除后没有可用的${SERVICE_LABELS[service]}默认渠道，未发送新的请求。`);
    next.channels = defaults;
  } else if (restrictChannels) {
    if (!restrictChannels.length) scopeRejection(`当前任务只允许的${SERVICE_LABELS[service]}渠道均不可用，未发送新的请求。`);
    next.channels = restrictChannels;
  }
  return next;
}

/**
 * Confirm a model's explicit exclusion on a successful compare call for the
 * remainder of this run. This is deliberately one-way: a later call that
 * omits exclude_channels cannot clear it. Explicit only/stop/clear scope
 * changes still go through set_travel_scope.
 */
export function rememberTravelScopeExclusions(
  scope: TravelTaskScope,
  toolName: string,
  args: Rec,
  options: { views: TravelChannelAdminView[]; now?: Date },
): void {
  if (toolName !== 'compare_travel_hotels') return;
  if (!Array.isArray(args.exclude_channels)) return;
  const ids: string[] = [];
  for (const raw of args.exclude_channels) {
    const id = resolveKnownChannel(raw, options.views);
    if (id && !ids.includes(id)) ids.push(id);
  }
  if (!ids.length) return;
  const existing = new Set(scope.services.hotel.exclude || []);
  for (const id of ids) existing.add(id);
  scope.services.hotel.exclude = Array.from(existing);
  scope.updated_at = (options.now || new Date()).toISOString();
}

export function travelScopeSummary(scope: TravelTaskScope, customerView: boolean, customerPointsView = false): string {
  if (scope.stop_queries) return '已停止旅行查询（不再启动新的供应商请求）';
  const parts: string[] = [];
  for (const service of SERVICES) {
    const part = scope.services[service];
    const label = SERVICE_LABELS[service];
    if (part.disabled) parts.push(`${label}：关闭`);
    if (part.only?.length) parts.push(`${label}仅查：${part.only.map(id => customerView ? customerTravelChannelLabel(id, '该渠道', { allowPoints: customerPointsView }) : id).join('、')}`);
    if (part.exclude?.length) parts.push(`${label}排除：${part.exclude.map(id => customerView ? customerTravelChannelLabel(id, '该渠道', { allowPoints: customerPointsView }) : id).join('、')}`);
  }
  return parts.join('；') || '无额外范围限制';
}
