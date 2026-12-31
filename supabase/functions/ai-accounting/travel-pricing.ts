/**
 * One server-side price policy for every travel surface.
 *
 * The table is authoritative for the Round 7 rework:
 * - Trivago / Skiplagged hotels, FlyBest perks, all flights: zero markup.
 * - RollingGo hotel: +7% on the supplier reference total.
 * - LiteAPI hotel: supplier net total (the purchase cost, no commission
 *   rebate) +7%.
 * - Viator activity: temporary +7%.
 * - Directrate / Ctrip Wendao / MyTour / TripDeals: never a customer quote.
 *
 * Customer prices are computed from the authoritative total and the per-room
 * nightly average is derived back from it (never the reverse).
 */
import type { TravelChannelKind } from './travel-channels.ts';
import type { TravelOfferPriceBasis } from './travel-adapter-common.ts';

export type TravelPricingAudience = 'internal' | 'customer';
export type TravelCustomerPricingMode = 'same' | 'markup' | 'net_markup' | 'excluded';

export type TravelPricingRule = {
  channelId: string;
  kind: TravelChannelKind;
  internalBasis: TravelOfferPriceBasis;
  customerMode: TravelCustomerPricingMode;
  markupRate: number;
};

const RULES: TravelPricingRule[] = [
  { channelId: 'rollinggo', kind: 'hotel', internalBasis: 'channel_reference', customerMode: 'markup', markupRate: 0.07 },
  { channelId: 'trivago', kind: 'hotel', internalBasis: 'public_price', customerMode: 'same', markupRate: 0 },
  { channelId: 'skiplagged', kind: 'hotel', internalBasis: 'public_price', customerMode: 'same', markupRate: 0 },
  { channelId: 'flybest', kind: 'hotel', internalBasis: 'perks_rate', customerMode: 'same', markupRate: 0 },
  { channelId: 'liteapi', kind: 'hotel', internalBasis: 'net_estimate', customerMode: 'net_markup', markupRate: 0.07 },
  { channelId: 'directrate', kind: 'hotel', internalBasis: 'points_award', customerMode: 'excluded', markupRate: 0 },
  { channelId: 'ctrip', kind: 'hotel', internalBasis: 'natural_language_reference', customerMode: 'excluded', markupRate: 0 },
  { channelId: 'mytour', kind: 'hotel', internalBasis: 'identity_only', customerMode: 'excluded', markupRate: 0 },
  { channelId: 'tripdeals', kind: 'hotel', internalBasis: 'unavailable', customerMode: 'excluded', markupRate: 0 },
  { channelId: 'skiplagged', kind: 'flight', internalBasis: 'public_price', customerMode: 'same', markupRate: 0 },
  { channelId: 'kiwi', kind: 'flight', internalBasis: 'public_price', customerMode: 'same', markupRate: 0 },
  { channelId: 'viator', kind: 'activity', internalBasis: 'public_price', customerMode: 'markup', markupRate: 0.07 },
];

export function roundTravelMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function travelPricingRule(channelId: string, kind: TravelChannelKind): TravelPricingRule | null {
  return RULES.find(rule => rule.channelId === channelId && rule.kind === kind) || null;
}

/**
 * Latest customer-facing channel names (round 7 rework 02).
 * Internal channel ids and internal labels never change; customer-facing
 * content uses exactly these names and never appends supplier English names,
 * channel ids or parenthetical explanations.
 */
export const CUSTOMER_TRAVEL_CHANNEL_LABELS: Readonly<Record<string, string>> = {
  rollinggo: '奢隐',
  liteapi: '海外优惠价',
  trivago: '海外公开价',
  flybest: '高端权益价',
  ctrip: '携程问道',
  // Channels not mentioned by rework 02 keep their prior neutral labels.
  skiplagged: '公开住宿价渠道二',
  kiwi: '机票渠道',
  viator: '活动渠道',
};

/**
 * Customer-facing label. Directrate is completely hidden from customer
 * content, so it deliberately returns null.
 */
export function customerTravelChannelLabel(channelId: string, fallback?: string): string | null {
  if (channelId === 'directrate') return null;
  return CUSTOMER_TRAVEL_CHANNEL_LABELS[channelId] ?? fallback ?? null;
}

const CUSTOMER_TEXT_UNSAFE = /commission|佣金|返佣|返利|返点|抽成|抽佣|扣佣|净价|采购价|底价|成本|利润|渠道价|代理价|同行价|批发价|内部价|供应商|内部使用|confidential|internal\s*use|supplier|net\s*rate|net\s*price|agent\s*rate|wholesale|b2b|\bcost\b|\bprofit\b|\bmargin\b|\bmarkup\b/i;
const CUSTOMER_TEXT_PERCENT = /%|\bpercent\b/i;
const CUSTOMER_TEXT_SUPPLIER_BRAND = /RollingGo|道旅|Trivago|Skiplagged|LiteAPI|Nuitée|Nuitee|FlyBest|Directrate|携程问道|Trip\.com|Expedia|Booking\.com|Agoda|Sabre|MyTour|SVAMI|Virtuoso/i;

/**
 * Customer-visible offer text must not carry commission rates, cost/margin
 * wording or supplier/channel names. If a supplier free-text field is unsafe
 * we cannot reliably split it, so the caller uses a safe placeholder. Internal
 * views keep the original supplier text and structured commission fields.
 */
export function isCustomerTravelTextUnsafe(value: unknown, options: { allowPercent?: boolean } = {}): boolean {
  const text = String(value ?? '').normalize('NFKC');
  if (!text.trim()) return false;
  return CUSTOMER_TEXT_UNSAFE.test(text)
    || CUSTOMER_TEXT_SUPPLIER_BRAND.test(text)
    || (!options.allowPercent && CUSTOMER_TEXT_PERCENT.test(text));
}

export function customerTravelText(value: unknown, fallback: string, options: { allowPercent?: boolean } = {}): string {
  // Use the NFKC form only for safety matching; display the original text so
  // Chinese punctuation (for example the conflict marker's full-width comma)
  // is not rewritten.
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text || isCustomerTravelTextUnsafe(text, options)) return fallback;
  return text.slice(0, 240);
}

export function travelChannelCustomerEligible(channelId: string, kind: TravelChannelKind): boolean {
  const rule = travelPricingRule(channelId, kind);
  return Boolean(rule && rule.customerMode !== 'excluded');
}

export function travelChannelInternalBasis(channelId: string, kind: TravelChannelKind): TravelOfferPriceBasis {
  return travelPricingRule(channelId, kind)?.internalBasis || 'unknown';
}

/**
 * Price a hotel total for the customer view. `totalPrice` is the channel's
 * internal primary total (public total, perks room total or RollingGo total);
 * LiteAPI must supply its supplier net cost as a total and netKnown=true.
 * Returns null when the channel is not customer-eligible or the basis is
 * incomplete — the caller must show "待核价" instead of guessing.
 */
export function customerHotelTotal(
  channelId: string,
  input: { totalPrice?: number; netTotalPrice?: number; netKnown?: boolean; currency?: string },
): number | null {
  const rule = travelPricingRule(channelId, 'hotel');
  if (!rule || rule.customerMode === 'excluded' || !input.currency) return null;
  if (rule.customerMode === 'net_markup') {
    if (input.netKnown !== true) return null;
    if (typeof input.netTotalPrice !== 'number' || !Number.isFinite(input.netTotalPrice) || input.netTotalPrice <= 0) return null;
    return roundTravelMoney(input.netTotalPrice * (1 + rule.markupRate));
  }
  if (typeof input.totalPrice !== 'number' || !Number.isFinite(input.totalPrice) || input.totalPrice <= 0) return null;
  if (rule.customerMode === 'same') return roundTravelMoney(input.totalPrice);
  return roundTravelMoney(input.totalPrice * (1 + rule.markupRate));
}

/** Flights are product-first: every currently supported flight channel is zero markup. */
export function customerFlightPrice(channelId: string, amount: number | undefined): number | null {
  const rule = travelPricingRule(channelId, 'flight');
  if (!rule || rule.customerMode === 'excluded' || typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return null;
  return rule.customerMode === 'same' ? roundTravelMoney(amount) : roundTravelMoney(amount * (1 + rule.markupRate));
}

export function customerActivityPrice(channelId: string, amount: number | undefined): number | null {
  const rule = travelPricingRule(channelId, 'activity');
  if (!rule || rule.customerMode === 'excluded' || typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return null;
  return rule.customerMode === 'same' ? roundTravelMoney(amount) : roundTravelMoney(amount * (1 + rule.markupRate));
}

/**
 * Derive the three explicit money views from the authoritative total.
 * The nightly numbers are rounded after the total; any tail difference stays
 * with the total, which is the value quoted and compared.
 */
export function stayMoneyViews(
  totalPrice: number,
  nights: number,
  rooms: number,
): { totalPrice: number; allRoomsNightPrice: number; roomNightPrice: number } {
  const total = roundTravelMoney(totalPrice);
  const safeNights = Math.max(1, Math.trunc(nights));
  const safeRooms = Math.max(1, Math.trunc(rooms));
  return {
    totalPrice: total,
    allRoomsNightPrice: roundTravelMoney(total / safeNights),
    roomNightPrice: roundTravelMoney(total / safeNights / safeRooms),
  };
}
