/**
 * One server-side price policy for every travel surface.
 *
 * The table is authoritative for the Round 7 rework:
 * - Trivago hotels, FlyBest perks, all flights: zero markup.
 * - RollingGo hotel: +7% on the supplier reference total.
 * - Viator activity: temporary +7%.
 * - Directrate / Ctrip Wendao / MyTour: never a customer quote.
 *
 * Customer prices are computed from the authoritative total and the per-room
 * nightly average is derived back from it (never the reverse).
 */
import type { TravelChannelKind } from './travel-channels.ts';
import type { TravelOfferPriceBasis } from './travel-adapter-common.ts';

export type TravelPricingAudience = 'internal' | 'customer';

/** Optional customer-audience visibility. Ordinary customers keep points hidden. */
export type TravelCustomerVisibilityOptions = { allowPoints?: boolean };

/** Internal only. Never substitute GMV or a tax-inclusive stay total. */
export function flyBestEstimate(base?: number, currency?: string, ratePercent = 8) {
  const rate = ratePercent === 9 ? 9 : 8;
  if (base === undefined || !Number.isFinite(base) || base <= 0 || !currency || !/^[A-Z]{3}$/.test(currency)) {
    return { commission_estimate_percent: rate };
  }
  return { commission_estimate_percent: rate, commission_pretax_total: base,
    commission_estimate: roundTravelMoney(base * rate / 100), commission_estimate_currency: currency };
}

/**
 * FlyBest estimates use 9% only when the payment terms or amount prove the
 * whole stay is prepaid at booking. Keywords such as "全款" or "预订时付款"
 * are not enough on their own: "无需预付全款" and "预订时付款 10%，到店付
 * 余款" are both partial/guarantee cases and stay at 8%.
 */
function flyBestCurrencyMinorUnits(currency?: string): number {
  return ['JPY', 'KRW', 'VND', 'CLP'].includes(String(currency || '').toUpperCase()) ? 0 : 2;
}

/**
 * Compare a booking-time charge with the whole-stay total using the currency's
 * minor unit. No percentage tolerance is allowed: 990 != 1000 for a full
 * prepayment, and differing currencies never prove full prepayment merely by
 * having the same numeric value.
 */
export function flyBestAmountsMatchFull(
  charge: number | undefined,
  total: number | undefined,
  chargeCurrency?: string,
  totalCurrency?: string,
): boolean {
  if (charge === undefined || total === undefined || !Number.isFinite(charge) || !Number.isFinite(total) || charge <= 0 || total <= 0) return false;
  const chargedCurrency = String(chargeCurrency || '').trim().toUpperCase();
  const stayCurrency = String(totalCurrency || '').trim().toUpperCase();
  if (chargedCurrency && stayCurrency && chargedCurrency !== stayCurrency) return false;
  const currency = chargedCurrency || stayCurrency;
  const digits = flyBestCurrencyMinorUnits(currency);
  const scale = 10 ** digits;
  return Math.round(charge * scale) === Math.round(total * scale);
}

export function flyBestFullPrepaymentText(text: string, defaultCurrency = ''): boolean {
  const raw = String(text || '').normalize('NFKC').replace(/\r/g, '\n');
  if (!raw.trim()) return false;
  const quotedCurrency = raw.match(/quote currency\s*=\s*([A-Z]{3})/i)?.[1] || defaultCurrency;

  // Amount first: a charge_at_booking equal to the stay total is full
  // prepayment; a smaller explicit charge is not.
  const charge = raw.match(/charge_at_booking\s*[=:]\s*(?:([A-Z]{3})\s*)?([\d,]+(?:\.\d+)?)/i);
  if (charge) {
    const charged = Number(charge[2].replace(/,/g, ''));
    if (!Number.isFinite(charged) || charged <= 0) return false;
    const total = raw.match(/(?:total(?:_price)?|approx(?:imate)?\s*total(?:_price)?|tax[- ]?in(?:clusive)?\s*total|含税总价|总价)\s*(?:\([^)]*\))?\s*[=:]?\s*(?:([A-Z]{3}|CNY|RMB)\s*)?(?:¥\s*)?([\d,]+(?:\.\d+)?)/i);
    if (total) {
      const amount = Number(total[2].replace(/,/g, ''));
      return flyBestAmountsMatchFull(charged, amount, charge[1] || total[1] || quotedCurrency, total[1] || quotedCurrency);
    }
  }

  // Explicit "no full prepayment", guarantee-only and pay-at-hotel wording.
  if (/(?:无需|无须|不需要|不用|不必)\s*(?:预付|预先支付|提前支付|支付|付清)\s*(?:全部)?\s*(?:房费|全款|全额)?/i.test(raw)
    || /(?:无需|无须|不需要|不用|不必)\s*全款/i.test(raw)
    || /(?:仅需|只需|只需要|仅|只)\s*(?:提供|提交|刷|冻结|做)?\s*(?:信用卡)?\s*担保/i.test(raw)
    || /(?:到店|入住时|前台|离店时)\s*(?:再)?\s*(?:付|支付|付款|结清|结算)/i.test(raw)
    || /(?:余款|尾款|剩余房费)[^。；;\n]{0,20}(?:到店|入住时|前台|离店时)?\s*(?:再)?\s*(?:付|支付|结清|结算)/i.test(raw)
    || /(?:pay\s+at\s+(?:the\s+)?(?:hotel|property|destination)|pay\s+(?:upon|at)\s+arrival|payment\s+(?:at|upon)\s+arrival|no\s+prepay(?:ment)?|no\s+full\s+prepay(?:ment)?|without\s+full\s+prepay(?:ment)?|not\s+required\s+to\s+prepay(?:\s+in\s+full)?|guarantee\s+only|credit\s+card\s+guarantee\s+only)/i.test(raw)) {
    return false;
  }

  // A partial deposit/percentage at booking is never full prepayment.
  const partialPatterns = [
    /(?:预订时|下单时|现在|立即|提前|预付|预付款|定金|订金)[^。；;\n]{0,24}?(\d{1,3}(?:\.\d+)?)\s*%/gi,
    /(?:deposit|prepay(?:ment)?|pay(?:ment)?|payable|due)[^.;\n]{0,24}?(\d{1,3}(?:\.\d+)?)\s*%/gi,
    /(\d{1,3}(?:\.\d+)?)\s*%[^.;\n]{0,24}?(?:deposit|prepay(?:ment)?|payable|due|at\s+(?:the\s+)?time\s+of\s+booking)/gi,
  ];
  for (const pattern of partialPatterns) {
    for (const match of raw.matchAll(pattern)) {
      if (Number(match[1]) < 100) return false;
    }
  }
  if (/(?:预订时|下单时|现在|立即|提前|预付|支付|付清)[^。；;\n]{0,24}?100(?:\.0+)?\s*%/i.test(raw)) return true;

  return [
    /(?:预订时|下单时|现在|立即|提前)\s*(?:付清|结清|一次性付清|全额支付|支付全款|支付全额|预付全款|付全款)/i,
    /(?:预付|预先支付|预交)\s*(?:全部房费|房费全额|全款|全额)/i,
    /(?:一次性|现在|立即)\s*(?:付清|结清|支付)(?:全部)?(?:房费|全款|全额)?/i,
    /(?:全款|全额|房费全额)\s*(?:预付|预交|支付|付清|交清|已付|已支付)/i,
    /(?:付清|结清)\s*(?:全部)?(?:房费|全款|全额)/i,
    /(?:payment|amount|balance|total)\s+(?:will\s+be|is|to\s+be)?\s*(?:taken|charged|paid|collected)\s+(?:in\s+full\s+)?at\s+(?:the\s+)?time\s+of\s+booking/i,
    /(?:full\s+prepay(?:ment)?|prepay(?:ment)?\s+in\s+full|pay(?:ment)?\s+in\s+full|paid\s+in\s+full|full\s+payment\s+(?:at|upon)\s+booking)/i,
  ].some(pattern => pattern.test(raw));
}

// Only explicit, single, whole-stay room subtotals. Never pick a price
// from a list of alternatives, a nightly amount, or ambiguous currency symbols.
export function flyBestTextBase(text: string) {
  const label = /(?:全程税前(?:基础)?房费|税前(?:基础)?房费(?:合计|总额|总计)|(?:pre[- ]?tax room total|room total before tax(?:es)?))/gi;
  if ((text.match(label) || []).length !== 1) return;
  const line = text.split(/\r?\n/).map(s => s.trim().replace(/\*\*/g, '')).find(s => s.search(label) === 0);
  if (!line) return;
  const value = line.replace(label, '').trim().replace(/^[:：]\s*/, '')
    .replace(/^([\d,.]+)\s*(?:元|人民币)$/,'CNY $1')
    .replace(/^([\d,.]+)\s*(CNY|RMB|USD|EUR|GBP|HKD|JPY|SGD|THB)$/i,'$2 $1');
  const match = value.match(/^(CNY|RMB|人民币|USD|EUR|GBP|HKD|JPY|SGD|THB)\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)$/i);
  if (!match) return;
  return { amount:Number(match[2].replace(/,/g,'')), currency:match[1].toUpperCase().replace(/^(RMB|人民币)$/, 'CNY') };
}

export function estimateFlyBestDraft(draft: Record<string, unknown>, text: string, internal: boolean) {
  if (!internal || draft.intent !== 'order' || !draft.order || typeof draft.order !== 'object') return draft;
  const order = draft.order as Record<string, unknown>;
  if (order.type !== 'hotel' || order.settlement_mode !== 'guest_pay_commission' ||
      !/^(?:返佣平台|佣金平台|供应商|渠道|预订平台)\s*[:：]\s*flybest\s*$/im.test(text) ||
      (order.commission_platform && !/^flybest$/i.test(String(order.commission_platform))) ||
      order.commission_expected != null || order.commission != null || /(?:佣金|返佣)(?:比例|金额|率)|预计佣金|无佣金|不返佣/.test(text)) return draft;
  const base = flyBestTextBase(text);
  if (!base || base.currency !== 'CNY') return draft;
  const fullPayment = flyBestFullPrepaymentText(text, base.currency);
  const ratePercent = fullPayment ? 9 : 8;
  const expected = flyBestEstimate(base.amount, base.currency, ratePercent).commission_estimate;
  if (!expected) return draft;
  return { ...draft, order:{ ...order, commission_expected:expected, commission_platform:'FlyBest' },
    notes:[...(Array.isArray(draft.notes) ? draft.notes : []), '预计佣金按税前房费 ' + base.amount + ' 元 × ' + ratePercent + '% 估算' + (fullPayment ? '（全款）' : '') + '，待核对。'] };
}
export type TravelCustomerPricingMode = 'same' | 'markup' | 'excluded';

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
  { channelId: 'flybest', kind: 'hotel', internalBasis: 'perks_rate', customerMode: 'same', markupRate: 0 },
  { channelId: 'directrate', kind: 'hotel', internalBasis: 'points_award', customerMode: 'excluded', markupRate: 0 },
  { channelId: 'ctrip', kind: 'hotel', internalBasis: 'natural_language_reference', customerMode: 'excluded', markupRate: 0 },
  { channelId: 'mytour', kind: 'hotel', internalBasis: 'identity_only', customerMode: 'excluded', markupRate: 0 },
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
  trivago: '海外公开价',
  flybest: '高端权益价',
  ctrip: '携程问道',
  kiwi: '机票渠道',
  viator: '活动渠道',
};

/** Public name for a VIP customer's hotel award search; never the supplier name. */
export const CUSTOMER_TRAVEL_POINTS_LABEL = '积分兑换';

/**
 * Customer-facing label. Directrate is completely hidden from customer
 * content, so it deliberately returns null.
 */
export function customerTravelChannelLabel(
  channelId: string,
  fallback?: string,
  options: TravelCustomerVisibilityOptions = {},
): string | null {
  if (channelId === 'directrate') return options.allowPoints === true ? CUSTOMER_TRAVEL_POINTS_LABEL : null;
  return CUSTOMER_TRAVEL_CHANNEL_LABELS[channelId] ?? fallback ?? null;
}

const CUSTOMER_TEXT_UNSAFE = /commission|佣金|返佣|返利|返点|返现|回扣|返款|抽成|抽佣|扣佣|净价|采购价|底价|结算价|直销价|成本|利润|渠道价|代理价|同行价|批发价|内部价|供应商|内部使用|confidential|internal\s*use|supplier|net\s*rate|net\s*price|agent\s*rate|wholesale|b2b|\bcost\b|\bprofit\b|\bmargin\b|\bmarkup\b/i;
const CUSTOMER_TEXT_PERCENT = /%|\bpercent\b/i;
// Removed supplier names remain in this deny-list only to sanitize stored
// legacy text; they are no longer registered travel channels.
const CUSTOMER_TEXT_SUPPLIER_BRAND = /RollingGo|道旅|Trivago|Skiplagged|LiteAPI|Nuitée|Nuitee|FlyBest|Directrate|携程问道|Trip\.com|Expedia|Booking\.com|Agoda|Sabre|MyTour|SVAMI|Virtuoso|飞猪|去哪儿|美团|同程|艺龙|马蜂窝|驴妈妈|TripAdvisor|Priceline|Kayak|Skyscanner|Hotelscombined|Hotels\.com/i;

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

export function travelChannelCustomerEligible(
  channelId: string,
  kind: TravelChannelKind,
  options: TravelCustomerVisibilityOptions = {},
): boolean {
  const rule = travelPricingRule(channelId, kind);
  return Boolean(rule && rule.customerMode !== 'excluded')
    || (options.allowPoints === true && channelId === 'directrate' && kind === 'hotel');
}

/**
 * Customer surface eligibility for a natural-language reference. Ctrip Wendao
 * may be requested explicitly by a customer, but it is never converted into a
 * structured price or customer quote. Directrate and helper channels remain
 * excluded from the customer surface entirely.
 */
export function travelChannelCustomerReferenceEligible(
  channelId: string,
  kind: TravelChannelKind,
  options: TravelCustomerVisibilityOptions = {},
): boolean {
  return travelChannelCustomerEligible(channelId, kind, options) || (channelId === 'ctrip' && kind === 'hotel');
}

export function travelChannelInternalBasis(channelId: string, kind: TravelChannelKind): TravelOfferPriceBasis {
  return travelPricingRule(channelId, kind)?.internalBasis || 'unknown';
}

/**
 * Price a hotel total for the customer view. `totalPrice` is the channel's
 * internal primary total (public total, perks room total or RollingGo total);
 * Net-cost callers (legacy compatibility) must supply a total and netKnown=true.
 * Returns null when the channel is not customer-eligible or the basis is
 * incomplete — the caller must show "待核价" instead of guessing.
 */
export function customerHotelTotal(
  channelId: string,
  input: { totalPrice?: number; netTotalPrice?: number; netKnown?: boolean; currency?: string },
): number | null {
  const rule = travelPricingRule(channelId, 'hotel');
  if (!rule || rule.customerMode === 'excluded' || !input.currency) return null;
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
