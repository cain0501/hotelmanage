/**
 * Channel registry for read-only travel price comparison.
 *
 * A channel may report `available` only when its server-side adapter exists,
 * its interface has been verified, and any required credential/authorization
 * is present. This file never reads, returns or logs credential values; the
 * optional credential-derived environment flag below is limited to a boolean.
 *
 * The normal travel cards intentionally keep neutral labels. The richer
 * service metadata is for the admin-only channel manager and diagnostics.
 */
import { isTravelProviderConfigured, runtimeEnv } from './travel-provider.ts';

export type TravelChannelState =
  | 'available'
  | 'disabled'
  | 'missing_authorization'
  | 'missing_credentials'
  | 'missing_interface'
  | 'not_implemented'
  | 'unavailable';

export type TravelChannelKind = 'hotel' | 'flight' | 'activity';

export type TravelChannelCapability =
  | 'hotel_search'
  | 'hotel_static'
  | 'hotel_tags'
  | 'hotel_rates'
  | 'hotel_public_price'
  | 'hotel_net_rate'
  | 'hotel_award'
  | 'hotel_perks'
  | 'hotel_identity'
  | 'hotel_nl_reference'
  | 'flight_search'
  | 'activity_search';

export type TravelChannelPricingNature =
  | 'channel_reference'
  | 'public_price'
  | 'channel_net'
  | 'points_award'
  | 'perks_rate'
  | 'identity_only'
  | 'natural_language_reference'
  | 'unavailable';

export type TravelCredentialKind = 'none' | 'api_key' | 'token' | 'oauth';

export interface TravelChannelStatus {
  id: string;
  /** Neutral user-facing label; upstream brand names stay in serviceName. */
  label: string;
  kind: TravelChannelKind;
  state: TravelChannelState;
  enabled: boolean;
  /** Server fallback when no admin preference row exists. Paid/unclear channels are false. */
  defaultEnabled: boolean;
  /** The admin connection test may consume supplier quota/credits. */
  testMayCharge: boolean;
  requirement: string;
  reason: string;
  adapterImplemented: boolean;
  interfaceConfirmed: boolean;
  credentialsConfigured: boolean;
  blockers: string[];
  /** Empty until a verified commission rule exists. Unknown must never become zero. */
  commissionRule: '';
  // Admin/diagnostic metadata. No values of credentials are ever included.
  serviceName: string;
  capabilities: TravelChannelCapability[];
  pricingNature: TravelChannelPricingNature;
  credentialKind: TravelCredentialKind;
  credentialEnvNames: string[];
  docsUrl: string;
  setupUrl: string;
  isHelper: boolean;
  isDefault: boolean;
  sandbox: boolean;
}

export interface TravelChannelOverrides {
  /** Set after checking a server-only token store (for example an OAuth grant). */
  authorized?: Partial<Record<string, boolean>>;
  /** Optional expiry returned from a token store for the admin reminder. */
  authExpiresAt?: Partial<Record<string, string | null>>;
}

interface TravelChannelDefinition {
  id: string;
  label: string;
  serviceName: string;
  kind: TravelChannelKind;
  capabilities: TravelChannelCapability[];
  pricingNature: TravelChannelPricingNature;
  requirement: string;
  reason: string;
  envSwitch: string;
  adapterImplemented: boolean;
  interfaceConfirmed: boolean;
  credentialKind: TravelCredentialKind;
  credentialEnvNames: string[];
  docsUrl: string;
  setupUrl: string;
  isHelper: boolean;
  /** Whether a configured, available channel participates by default in its own service comparison. */
  defaultParticipating: boolean;
  defaultEnabled: boolean;
  testMayCharge: boolean;
  blockers: string[];
  paused?: boolean;
}

const definitions: TravelChannelDefinition[] = [
  {
    id: 'rollinggo',
    label: '奢隐主渠道',
    serviceName: '道旅 RollingGo',
    kind: 'hotel',
    capabilities: ['hotel_search', 'hotel_static', 'hotel_tags', 'hotel_rates'],
    pricingNature: 'channel_reference',
    requirement: 'TRAVEL_PROVIDER=rollinggo 与服务端 ROLLINGGO_API_KEY；仅只读参考价',
    reason: '已配置只读参考价；不是锁定价，预订/锁价/取消仍未启用。',
    envSwitch: 'TRAVEL_SEARCH_ENABLED',
    adapterImplemented: true,
    interfaceConfirmed: true,
    credentialKind: 'api_key',
    credentialEnvNames: ['ROLLINGGO_API_KEY'],
    docsUrl: 'https://docs.rollinggo.store/zh/guides/redirect-mode',
    setupUrl: 'https://docs.rollinggo.store/zh/guides/redirect-mode',
    isHelper: false,
    defaultParticipating: true,
    defaultEnabled: true,
    testMayCharge: false,
    blockers: ['credentials'],
  },
  {
    id: 'trivago',
    label: '公开住宿价渠道一',
    serviceName: 'Trivago',
    kind: 'hotel',
    capabilities: ['hotel_public_price'],
    pricingNature: 'public_price',
    requirement: '免 Key 的官方 MCP 接口；按酒店名查询公开住宿价',
    reason: '公开住宿价只读适配器已实现；价格可能不含税或随广告商变化，需核对页面。',
    envSwitch: 'TRAVEL_CHANNEL_TRIVAGO_ENABLED',
    adapterImplemented: true,
    interfaceConfirmed: true,
    credentialKind: 'none',
    credentialEnvNames: [],
    docsUrl: 'https://mcp.trivago.com/mcp',
    setupUrl: 'https://mcp.trivago.com/mcp',
    isHelper: false,
    defaultParticipating: true,
    defaultEnabled: true,
    testMayCharge: false,
    blockers: [],
  },
  {
    id: 'skiplagged',
    label: '公开住宿价渠道二',
    serviceName: 'Skiplagged',
    kind: 'hotel',
    capabilities: ['hotel_public_price', 'flight_search'],
    pricingNature: 'public_price',
    requirement: '免 Key 的官方 MCP 接口；酒店公开价与机票低价',
    reason: '公开住宿价与机票低价只读适配器已实现；酒店最低价必须按酒店和日期核对。',
    envSwitch: 'TRAVEL_CHANNEL_SKIPLAGGED_ENABLED',
    adapterImplemented: true,
    interfaceConfirmed: true,
    credentialKind: 'none',
    credentialEnvNames: [],
    docsUrl: 'https://mcp.skiplagged.com/mcp',
    setupUrl: 'https://mcp.skiplagged.com/mcp',
    isHelper: false,
    defaultParticipating: true,
    defaultEnabled: true,
    testMayCharge: false,
    blockers: [],
  },
  {
    id: 'mytour',
    label: '权益价渠道一',
    serviceName: 'SVAMI / MyTour',
    kind: 'hotel',
    capabilities: ['hotel_identity'],
    pricingNature: 'identity_only',
    requirement: '免 Key 的 SVAMI MCP；只解析酒店身份和 GDS 代码，不报价',
    reason: '酒店身份解析适配器已实现；只作为权益价查询的辅助步骤，不参与价格排序。',
    envSwitch: 'TRAVEL_CHANNEL_MYTOUR_ENABLED',
    adapterImplemented: true,
    interfaceConfirmed: true,
    credentialKind: 'none',
    credentialEnvNames: [],
    docsUrl: 'https://mytour.travel/mcp',
    setupUrl: 'https://mytour.travel/mcp',
    isHelper: true,
    defaultParticipating: false,
    defaultEnabled: true,
    testMayCharge: false,
    blockers: [],
  },
  {
    id: 'flybest',
    label: '权益价渠道二',
    serviceName: 'FlyBest',
    kind: 'hotel',
    capabilities: ['hotel_perks'],
    pricingNature: 'perks_rate',
    requirement: 'FlyBest 的 OAuth 邮箱授权；只查权益价，当前按单间入住人数查询，不在该处下单',
    reason: '权益价只读适配器已实现；尚未完成 OAuth 授权，授权前不查询权益价。',
    envSwitch: 'TRAVEL_CHANNEL_FLYBEST_ENABLED',
    adapterImplemented: true,
    interfaceConfirmed: true,
    credentialKind: 'oauth',
    credentialEnvNames: ['FLYBEST_ACCESS_TOKEN'],
    docsUrl: 'https://ai.flybest.org/mcp',
    setupUrl: 'https://ai.flybest.org/mcp',
    isHelper: false,
    defaultParticipating: false,
    defaultEnabled: false,
    testMayCharge: false,
    blockers: ['authorization'],
  },
  {
    id: 'liteapi',
    label: '净价渠道',
    serviceName: 'LiteAPI / Nuitée',
    kind: 'hotel',
    capabilities: ['hotel_net_rate', 'hotel_search'],
    pricingNature: 'channel_net',
    requirement: 'LiteAPI 服务端密钥 LITEAPI_API_KEY；沙盒价单独标识',
    reason: '净价只读适配器已实现；沙盒价不承诺真实可订，需核对环境与取消条款。',
    envSwitch: 'TRAVEL_CHANNEL_LITEAPI_ENABLED',
    adapterImplemented: true,
    interfaceConfirmed: true,
    credentialKind: 'api_key',
    credentialEnvNames: ['LITEAPI_API_KEY'],
    docsUrl: 'https://docs.liteapi.travel/reference/mcp-for-ai-agents',
    setupUrl: 'https://docs.liteapi.travel/reference/mcp-for-ai-agents',
    isHelper: false,
    defaultParticipating: false,
    defaultEnabled: false,
    testMayCharge: false,
    blockers: ['credentials'],
  },
  {
    id: 'directrate',
    label: '积分渠道',
    serviceName: 'Directrate',
    kind: 'hotel',
    capabilities: ['hotel_award'],
    pricingNature: 'points_award',
    requirement: 'Directrate 服务端密钥 DIRECTRATE_API_KEY；需提供酒店集团/代码，积分房查询会消耗额度',
    reason: '积分房只读适配器已实现；需提供酒店集团/代码才能查价，查询会消耗额度，免费额度按供应商规则。',
    envSwitch: 'TRAVEL_CHANNEL_DIRECTRATE_ENABLED',
    adapterImplemented: true,
    interfaceConfirmed: true,
    credentialKind: 'api_key',
    credentialEnvNames: ['DIRECTRATE_API_KEY'],
    docsUrl: 'https://directrate.dev/docs/mcp',
    setupUrl: 'https://directrate.dev/dashboard/keys',
    isHelper: false,
    defaultParticipating: false,
    defaultEnabled: false,
    testMayCharge: false,
    blockers: ['credentials'],
  },
  {
    id: 'ctrip',
    label: '独立授权渠道一',
    serviceName: '携程问道',
    kind: 'hotel',
    capabilities: ['hotel_nl_reference'],
    pricingNature: 'natural_language_reference',
    requirement: '携程问道 Bearer Token，配置名 CTRIP_WENDAO_TOKEN；返回自然语言摘要',
    reason: '问道只读适配器已实现；结果是自然语言摘要，不是结构化房型报价，精确条件需到携程页面核对。',
    envSwitch: 'TRAVEL_CHANNEL_CTRIP_ENABLED',
    adapterImplemented: true,
    interfaceConfirmed: true,
    credentialKind: 'token',
    credentialEnvNames: ['CTRIP_WENDAO_TOKEN'],
    docsUrl: 'https://wendao-skill-prod.ctrip.com/skill/query',
    setupUrl: 'https://ctrip.com/wendao/openclaw',
    isHelper: false,
    defaultParticipating: false,
    defaultEnabled: false,
    testMayCharge: true,
    blockers: ['credentials'],
  },
  {
    id: 'tripdeals',
    label: '独立授权渠道二',
    serviceName: 'Trip Deals',
    kind: 'hotel',
    capabilities: ['hotel_public_price', 'flight_search'],
    pricingNature: 'unavailable',
    requirement: '官方 MCP 恢复并重新返回可用工具后，再补齐适配器和核对规则',
    reason: '官方服务升级暂停：真实握手成功但工具列表为空，当前不可查询。',
    envSwitch: 'TRAVEL_CHANNEL_TRIPDEALS_ENABLED',
    adapterImplemented: false,
    interfaceConfirmed: false,
    credentialKind: 'none',
    credentialEnvNames: [],
    docsUrl: 'https://ext-agent-api.trip.com/mcp',
    setupUrl: 'https://ext-agent-api.trip.com/mcp',
    isHelper: false,
    defaultParticipating: false,
    defaultEnabled: false,
    testMayCharge: false,
    blockers: ['interface', 'tool_unconfirmed', 'paused'],
    paused: true,
  },
  {
    id: 'kiwi',
    label: '机票渠道',
    serviceName: 'Kiwi',
    kind: 'flight',
    capabilities: ['flight_search'],
    pricingNature: 'public_price',
    requirement: '免 Key 的 Kiwi MCP；仅查询机票，不修改或预订',
    reason: '机票只读适配器已实现；仅用于明确机票需求，不加入普通酒店询价。',
    envSwitch: 'TRAVEL_CHANNEL_KIWI_ENABLED',
    adapterImplemented: true,
    interfaceConfirmed: true,
    credentialKind: 'none',
    credentialEnvNames: [],
    docsUrl: 'https://mcp.kiwi.com',
    setupUrl: 'https://mcp.kiwi.com',
    isHelper: false,
    defaultParticipating: true,
    defaultEnabled: true,
    testMayCharge: false,
    blockers: [],
  },
  {
    id: 'viator',
    label: '活动渠道',
    serviceName: 'Viator',
    kind: 'activity',
    capabilities: ['activity_search'],
    pricingNature: 'public_price',
    requirement: '免 Key 的 Viator MCP；仅用于明确活动需求',
    reason: '活动只读适配器已实现；仅用于明确玩乐体验需求，不加入普通酒店询价。',
    envSwitch: 'TRAVEL_CHANNEL_VIATOR_ENABLED',
    adapterImplemented: true,
    interfaceConfirmed: true,
    credentialKind: 'none',
    credentialEnvNames: [],
    docsUrl: 'https://exp-app-mcp.prod.ep.viator.com/mcp',
    setupUrl: 'https://www.viator.com/',
    isHelper: false,
    defaultParticipating: true,
    defaultEnabled: true,
    testMayCharge: false,
    blockers: [],
  },
];

const exactTrue = (env: (name: string) => string | undefined, name: string) => String(env(name) || '').trim().toLowerCase() === 'true';
const exactFalse = (env: (name: string) => string | undefined, name: string) => ['false', '0', 'off'].includes(String(env(name) || '').trim().toLowerCase());

const hasCredential = (env: (name: string) => string | undefined, definition: TravelChannelDefinition): boolean => {
  if (definition.credentialKind === 'none') return true;
  return definition.credentialEnvNames.some(name => Boolean(String(env(name) || '').trim()));
};

/**
 * Build the status catalogue. `overrides.authorized` allows a caller that read a
 * server-only OAuth token store to mark a channel as authorized without ever
 * putting access tokens in environment reads or API responses.
 */
export function travelChannelStatuses(
  env: (name: string) => string | undefined = runtimeEnv,
  overrides: TravelChannelOverrides = {},
): TravelChannelStatus[] {
  const rollinggoConfigured = isTravelProviderConfigured(env);
  const rollinggoKeyPresent = Boolean(String(env('ROLLINGGO_API_KEY') || '').trim());
  const rollinggoDisabled = exactFalse(env, 'TRAVEL_SEARCH_ENABLED');
  const rollinggo: TravelChannelStatus = {
    id: 'rollinggo',
    label: '奢隐主渠道',
    kind: 'hotel',
    state: rollinggoDisabled
      ? 'disabled'
      : rollinggoConfigured
        ? 'available'
        : 'missing_authorization',
    enabled: rollinggoConfigured,
    defaultEnabled: true,
    testMayCharge: false,
    requirement: 'TRAVEL_PROVIDER=rollinggo 与服务端 ROLLINGGO_API_KEY；仅只读参考价',
    reason: rollinggoDisabled
      ? '实时旅行查询已被配置关闭。'
      : rollinggoConfigured
        ? '已配置只读参考价；不是锁定价，预订/锁价/取消仍未启用。'
        : '服务端实时查询配置未完整设置（缺凭据或提供方名称），不会返回模拟价格。',
    commissionRule: '',
    adapterImplemented: true,
    interfaceConfirmed: true,
    credentialsConfigured: rollinggoKeyPresent && String(env('TRAVEL_PROVIDER') || '').trim().toLowerCase() === 'rollinggo',
    blockers: rollinggoConfigured ? [] : rollinggoDisabled ? ['disabled'] : ['credentials'],
    serviceName: '道旅 RollingGo',
    capabilities: ['hotel_search', 'hotel_static', 'hotel_tags', 'hotel_rates'],
    pricingNature: 'channel_reference',
    credentialKind: 'api_key',
    credentialEnvNames: ['ROLLINGGO_API_KEY'],
    docsUrl: 'https://docs.rollinggo.store/zh/guides/redirect-mode',
    setupUrl: 'https://docs.rollinggo.store/zh/guides/redirect-mode',
    isHelper: false,
    isDefault: rollinggoConfigured,
    sandbox: false,
  };

  const others = definitions.filter(definition => definition.id !== 'rollinggo').map((definition) => {
    const switchDisabled = exactFalse(env, definition.envSwitch) || exactFalse(env, 'TRAVEL_SEARCH_ENABLED');
    const switchRequested = exactTrue(env, definition.envSwitch);
    const authorized = overrides.authorized?.[definition.id];
    const credentialPresent = definition.credentialKind === 'none'
      || authorized === true
      || hasCredential(env, definition);
    let state: TravelChannelState;
    let reason = definition.reason;
    if (!definition.adapterImplemented) {
      state = switchRequested ? 'not_implemented' : definition.paused ? 'unavailable' : 'not_implemented';
    } else if (!definition.interfaceConfirmed) {
      state = 'missing_interface';
    } else if (definition.credentialKind === 'oauth') {
      state = credentialPresent ? (switchDisabled ? 'disabled' : 'available') : 'missing_authorization';
      if (!credentialPresent) reason = '尚未完成 OAuth 授权，授权前不查询权益价。';
    } else if (!credentialPresent) {
      state = definition.paused ? 'unavailable' : 'missing_credentials';
    } else {
      state = switchDisabled ? 'disabled' : 'available';
    }
    if (switchDisabled) {
      state = 'disabled';
      reason = `${definition.reason} 已通过环境开关关闭。`;
    } else if (switchRequested && !definition.adapterImplemented) {
      reason = `${definition.reason} 已检测到开关请求，但没有服务端适配器，仍按关闭处理。`;
    }
    const ready = state === 'available';
    const liteKey = definition.id === 'liteapi' ? String(env('LITEAPI_API_KEY') || '').trim() : '';
    return {
      id: definition.id,
      label: definition.label,
      kind: definition.kind,
      state,
      enabled: ready,
      defaultEnabled: definition.defaultEnabled,
      testMayCharge: definition.testMayCharge,
      requirement: definition.requirement,
      reason,
      commissionRule: '',
      adapterImplemented: definition.adapterImplemented,
      interfaceConfirmed: definition.interfaceConfirmed,
      credentialsConfigured: credentialPresent,
      blockers: ready ? [] : switchDisabled
        ? ['disabled']
        : definition.credentialKind !== 'none' && !credentialPresent
          ? [...new Set([...definition.blockers, definition.credentialKind === 'oauth' ? 'authorization' : 'credentials'])]
          : [...definition.blockers],
      serviceName: definition.serviceName,
      capabilities: definition.capabilities,
      pricingNature: definition.pricingNature,
      credentialKind: definition.credentialKind,
      credentialEnvNames: definition.credentialEnvNames,
      docsUrl: definition.docsUrl,
      setupUrl: definition.setupUrl,
      isHelper: definition.isHelper,
      isDefault: ready && definition.defaultParticipating,
      sandbox: definition.id === 'liteapi' && /^sand_/i.test(liteKey),
    } satisfies TravelChannelStatus;
  });

  return [rollinggo, ...others];
}

export function travelChannelById(
  id: string,
  env: (name: string) => string | undefined = runtimeEnv,
  overrides: TravelChannelOverrides = {},
): TravelChannelStatus | undefined {
  return travelChannelStatuses(env, overrides).find(channel => channel.id === id);
}

export function travelChannelLabels() {
  return travelChannelStatuses().map(channel => channel.label);
}

/** Adapter-level availability used by the query planner. */
export function availableTravelChannels(
  env: (name: string) => string | undefined = runtimeEnv,
  overrides: TravelChannelOverrides = {},
): TravelChannelStatus[] {
  return travelChannelStatuses(env, overrides).filter(channel => channel.enabled && channel.state === 'available');
}

/** True when at least one keyless or configured channel can serve live queries. */
export function hasAnyTravelChannel(
  env: (name: string) => string | undefined = runtimeEnv,
  overrides: TravelChannelOverrides = {},
): boolean {
  return availableTravelChannels(env, overrides).length > 0;
}
