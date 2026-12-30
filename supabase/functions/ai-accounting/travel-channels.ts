/**
 * Channel registry for travel price comparison.
 *
 * This is deliberately a status catalogue, not a promise that a channel is
 * integrated. Only channels with a server-side adapter and verified runtime
 * credentials may report `available`. Missing authorization, an unconfirmed
 * tool, or a not-yet-built adapter is reported as such and never filled with
 * sample prices. No credentials belong in the browser.
 */
import { isTravelProviderConfigured, runtimeEnv } from './travel-provider.ts';

export type TravelChannelState = 'available' | 'disabled' | 'missing_authorization' | 'missing_credentials' | 'missing_interface' | 'not_implemented' | 'unavailable';
export type TravelChannelKind = 'hotel' | 'flight' | 'activity';

export interface TravelChannelStatus {
  id: string;
  /** Neutral user-facing label; upstream brand names stay in engineering docs. */
  label: string;
  kind: TravelChannelKind;
  state: TravelChannelState;
  enabled: boolean;
  /** What capability would be required before this channel can be enabled. */
  requirement: string;
  reason: string;
  adapterImplemented: boolean;
  interfaceConfirmed: boolean;
  credentialsConfigured: boolean;
  blockers: string[];
  /** Empty until a verified commission rule exists. Unknown must never become zero. */
  commissionRule: '';
}

interface ChannelDefinition {
  id: string;
  label: string;
  kind: TravelChannelKind;
  requirement: string;
  state: Exclude<TravelChannelState, 'available'>;
  reason: string;
  envSwitch: string;
  adapterImplemented: boolean;
  interfaceConfirmed: boolean;
  credentialsConfigured: boolean;
  blockers: string[];
}

const channelDefinitions: ChannelDefinition[] = [
  {
    id: 'trivago',
    label: '公开住宿价渠道一',
    kind: 'hotel',
    requirement: '官方服务端接口或书面授权、可核对房型与餐食的返回结构、调用配额',
    state: 'missing_interface',
    reason: '当前没有已确认的官方服务端接口或授权；前端不直接抓取网页，未启用。',
    envSwitch: 'TRAVEL_CHANNEL_TRIVAGO_ENABLED',
    adapterImplemented: false, interfaceConfirmed: false, credentialsConfigured: false, blockers: ['interface'],
  },
  {
    id: 'skiplagged',
    label: '公开住宿价渠道二',
    kind: 'hotel',
    requirement: '可用的服务端接口、授权条款、目标房型与取消规则字段',
    state: 'missing_interface',
    reason: '当前没有已确认的服务端接口或授权；不能用酒店最低价冒充同条件报价，未启用。',
    envSwitch: 'TRAVEL_CHANNEL_SKIPLAGGED_ENABLED',
    adapterImplemented: false, interfaceConfirmed: false, credentialsConfigured: false, blockers: ['interface'],
  },
  {
    id: 'mytour',
    label: '权益价渠道一',
    kind: 'hotel',
    requirement: '本人授权的账号、Sabre 酒店代码核对方式与权益条款',
    state: 'missing_authorization',
    reason: '需要本人授权的来源保持关闭，授权完成前不查询权益价。',
    envSwitch: 'TRAVEL_CHANNEL_MYTOUR_ENABLED',
    adapterImplemented: false, interfaceConfirmed: false, credentialsConfigured: false, blockers: ['adapter', 'interface', 'authorization'],
  },
  {
    id: 'flybest',
    label: '权益价渠道二',
    kind: 'hotel',
    requirement: '本人授权账号、Sabre 酒店代码与权益适用条款',
    state: 'missing_authorization',
    reason: '需要本人授权的来源保持关闭，授权完成前不查询权益价。',
    envSwitch: 'TRAVEL_CHANNEL_FLYBEST_ENABLED',
    adapterImplemented: false, interfaceConfirmed: false, credentialsConfigured: false, blockers: ['adapter', 'interface', 'authorization'],
  },
  {
    id: 'liteapi',
    label: '净价渠道',
    kind: 'hotel',
    requirement: 'LiteAPI 服务端密钥、沙盒标识、净价与额度规则',
    state: 'missing_credentials',
    reason: '未提供服务端密钥，且尚未实现适配器；沙盒价必须单独标识，本轮没有调用。',
    envSwitch: 'TRAVEL_CHANNEL_LITEAPI_ENABLED',
    adapterImplemented: false, interfaceConfirmed: false, credentialsConfigured: false, blockers: ['adapter', 'interface', 'credentials'],
  },
  {
    id: 'directrate',
    label: '积分渠道',
    kind: 'hotel',
    requirement: 'Directrate 服务端密钥、集团积分口径与额度确认',
    state: 'missing_credentials',
    reason: '未提供服务端密钥与积分查询额度授权，且尚未实现适配器；本轮没有调用。',
    envSwitch: 'TRAVEL_CHANNEL_DIRECTRATE_ENABLED',
    adapterImplemented: false, interfaceConfirmed: false, credentialsConfigured: false, blockers: ['adapter', 'interface', 'credentials'],
  },
  {
    id: 'ctrip',
    label: '独立授权渠道一',
    kind: 'hotel',
    requirement: '独立 HTTPS 适配器、书面授权与可核对的房型/餐食字段',
    state: 'missing_authorization',
    reason: '尚未取得独立 HTTPS 适配及授权，保持关闭。',
    envSwitch: 'TRAVEL_CHANNEL_CTRIP_ENABLED',
    adapterImplemented: false, interfaceConfirmed: false, credentialsConfigured: false, blockers: ['adapter', 'interface', 'authorization'],
  },
  {
    id: 'tripdeals',
    label: '独立授权渠道二',
    kind: 'hotel',
    requirement: '确认是否提供有效服务端工具、授权方式与结果口径',
    state: 'unavailable',
    reason: '尚未确认存在有效服务端工具，保持关闭。',
    envSwitch: 'TRAVEL_CHANNEL_TRIPDEALS_ENABLED',
    adapterImplemented: false, interfaceConfirmed: false, credentialsConfigured: false, blockers: ['interface', 'tool_unconfirmed'],
  },
  {
    id: 'kiwi',
    label: '机票渠道',
    kind: 'flight',
    requirement: 'Kiwi 服务端密钥、机票查询授权与明确航班需求',
    state: 'missing_authorization',
    reason: '仅用于明确机票需求，未获授权且不加入普通酒店询价。',
    envSwitch: 'TRAVEL_CHANNEL_KIWI_ENABLED',
    adapterImplemented: false, interfaceConfirmed: false, credentialsConfigured: false, blockers: ['adapter', 'credentials', 'authorization'],
  },
  {
    id: 'viator',
    label: '活动渠道',
    kind: 'activity',
    requirement: 'Viator 服务端密钥、活动查询授权与明确活动需求',
    state: 'missing_authorization',
    reason: '仅用于明确活动需求，未获授权且不加入普通酒店询价。',
    envSwitch: 'TRAVEL_CHANNEL_VIATOR_ENABLED',
    adapterImplemented: false, interfaceConfirmed: false, credentialsConfigured: false, blockers: ['adapter', 'credentials', 'authorization'],
  },
];

const exactTrue = (env: (name: string) => string | undefined, name: string) => String(env(name) || '').trim().toLowerCase() === 'true';
const exactFalse = (env: (name: string) => string | undefined, name: string) => ['false', '0', 'off'].includes(String(env(name) || '').trim().toLowerCase());

export function travelChannelStatuses(env: (name: string) => string | undefined = runtimeEnv): TravelChannelStatus[] {
  const rollinggoConfigured = isTravelProviderConfigured(env);
  const rollinggoDisabled = exactFalse(env, 'TRAVEL_SEARCH_ENABLED');
  const rollinggo: TravelChannelStatus = {
    id: 'rollinggo',
    label: '奢隐主渠道',
    kind: 'hotel',
    state: rollinggoConfigured ? 'available' : rollinggoDisabled ? 'disabled' : 'missing_authorization',
    enabled: rollinggoConfigured,
    requirement: 'TRAVEL_PROVIDER=rollinggo 与服务端 ROLLINGGO_API_KEY；仅只读参考价',
    reason: rollinggoConfigured
      ? '已配置只读参考价；不是锁定价，预订/锁价/取消仍未启用。'
      : rollinggoDisabled
        ? '实时旅行查询已被配置关闭。'
        : '服务端实时查询配置未完整设置（缺凭据或提供方名称），不会返回模拟价格。',
    commissionRule: '',
    adapterImplemented: true,
    interfaceConfirmed: true,
    credentialsConfigured: rollinggoConfigured,
    blockers: rollinggoConfigured ? [] : rollinggoDisabled ? ['disabled'] : ['credentials'],
  };
  const others = channelDefinitions.map(definition => {
    const switchRequested = exactTrue(env, definition.envSwitch);
    return {
      id: definition.id,
      label: definition.label,
      kind: definition.kind,
      state: switchRequested && definition.state === 'not_implemented' ? 'not_implemented' : definition.state,
      enabled: false,
      requirement: definition.requirement,
      reason: switchRequested
        ? `${definition.reason} 已检测到开关请求，但没有服务端适配器，仍按关闭处理。`
        : definition.reason,
      commissionRule: '',
      adapterImplemented: definition.adapterImplemented,
      interfaceConfirmed: definition.interfaceConfirmed,
      credentialsConfigured: definition.credentialsConfigured,
      blockers: switchRequested ? [...new Set([...definition.blockers, 'adapter'])] : definition.blockers,
    } satisfies TravelChannelStatus;
  });
  return [rollinggo, ...others];
}

export function travelChannelLabels() {
  return travelChannelStatuses().map(channel => channel.label);
}
