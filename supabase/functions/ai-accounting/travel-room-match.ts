/**
 * Shared, conservative room/bed/meal/cancellation matching for every hotel
 * rate surface. Supplier text is untrusted data; this module only classifies
 * it. It never invents a bed type, meal count or cancellation class.
 */

export type TravelBedClass = 'two_bedroom' | 'king' | 'twin' | 'double' | 'single' | 'unknown';
export type TravelCancellationClass = 'non_refundable' | 'free_cancel' | 'conditional' | 'unknown';
export type TravelRoomMatchIntent = 'two_bedroom' | 'twin' | 'king' | 'single' | 'general';

type RoomKeywordGroup = {
  intent: TravelRoomMatchIntent;
  aliases: string[];
  terms: string[];
};

const ROOM_KEYWORD_GROUPS: RoomKeywordGroup[] = [
  {
    intent: 'two_bedroom',
    aliases: ['双卧', '两卧', '二卧', '双卧室', '两卧室', '两间卧室', '两间房', '二间房', '2间卧室', '二间卧室', '2间房', '2 bedroom', '2 bedrooms', 'two bedroom', 'two bedrooms', '2-bedroom', 'two-bedroom'],
    terms: ['双卧', '两卧', '二卧', '双卧室', '两卧室', '两间卧室', '两间房', '二间房', '2间卧室', '2 间卧室', '二间卧室', '2 bedroom', '2 bedrooms', 'two bedroom', 'two bedrooms', '2-bedroom', 'two-bedroom', '2br'],
  },
  {
    intent: 'twin',
    aliases: ['双床', '两张床', '两张单人床', 'twin', 'twins', '2 single beds', 'two single beds', '2 beds', 'two beds'],
    terms: ['双床', '两张床', '两张单人床', '2 单人床', '2张单人床', 'twin', 'twins', '2 single beds', 'two single beds', '2 beds', 'two beds'],
  },
  {
    intent: 'king',
    aliases: ['大床', '特大床', '双人床', 'king', 'king bed', '1 king bed', '1张特大床', '1 张特大床', '1张双人床', '1 张双人床', 'double bed', 'double'],
    terms: ['大床', '特大床', 'king', 'king bed', '1 king bed', '1 张特大床', '1张特大床', '1 张双人床', '1张双人床', 'double bed', 'double'],
  },
  {
    intent: 'single',
    aliases: ['单床', '单人床', 'single bed', '1 single bed', '1张单人床', '1 张单人床'],
    terms: ['单床', '单人床', 'single bed', '1 single bed', '1 张单人床', '1张单人床'],
  },
  {
    intent: 'general',
    aliases: ['海景', 'sea view', 'seaview'],
    terms: ['海景', 'sea view', 'seaview'],
  },
  {
    intent: 'general',
    aliases: ['套房', 'suite', 'suites'],
    terms: ['套房', 'suite', 'suites'],
  },
];

export const normalizeTravelRoomText = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[-_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const normalizeCompact = (value: unknown): string => normalizeTravelRoomText(value).replace(/\s+/g, '');
const ASCII_TERM = /^[a-z0-9 ]+$/;

export function travelRoomKeywordTerms(keyword: string): string[] {
  const normalized = normalizeTravelRoomText(keyword);
  if (!normalized) return [];
  const group = ROOM_KEYWORD_GROUPS.find(candidate =>
    candidate.aliases.some(alias => normalized.includes(normalizeTravelRoomText(alias))));
  return group ? Array.from(new Set(group.terms)) : [normalized];
}

export function travelRoomKeywordIntent(keyword: string): TravelRoomMatchIntent {
  const normalized = normalizeTravelRoomText(keyword);
  if (!normalized) return 'general';
  const group = ROOM_KEYWORD_GROUPS.find(candidate =>
    candidate.aliases.some(alias => normalized.includes(normalizeTravelRoomText(alias))));
  return group?.intent || 'general';
}

export function travelValueMatchesTerm(value: string, term: string): boolean {
  const text = normalizeTravelRoomText(value);
  const needle = normalizeTravelRoomText(term);
  if (!text || !needle) return false;
  if (!ASCII_TERM.test(needle)) return text.includes(needle) || normalizeCompact(text).includes(normalizeCompact(needle));
  const pattern = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${pattern}(?=$|[^a-z0-9])`).test(text);
}

export type TravelRateMatchFields = {
  roomName?: string;
  roomNameCn?: string;
  ratePlanName?: string;
  bedTypeDescription?: string;
  bedType?: string;
  mealPlan?: string;
  mealAmount?: number | null;
  perks?: string[];
  cancellationPolicy?: string;
  refundable?: boolean | null;
};

export function travelRateSearchTexts(rate: TravelRateMatchFields): string[] {
  return [rate.roomName, rate.roomNameCn, rate.ratePlanName, rate.bedTypeDescription, rate.bedType]
    .map(normalizeTravelRoomText)
    .filter(Boolean);
}

export function travelOfferSearchTexts(offer: TravelRateMatchFields): string[] {
  return [offer.roomName, offer.roomNameCn, offer.ratePlanName, offer.bedType, offer.bedTypeDescription, offer.mealPlan]
    .map(normalizeTravelRoomText)
    .filter(Boolean);
}

export function travelBedClassFromText(values: Array<string | undefined>): TravelBedClass {
  const text = values.map(normalizeTravelRoomText).filter(Boolean).join(' ');
  if (!text) return 'unknown';
  // Two-bedroom takes priority: "Double" alone is a double bed, never a
  // second bedroom. Twin/bed counts are separate from bedroom counts.
  if (/(?:^|\s)(?:2|two)\s*bedrooms?(?=\s|$)|双卧|两卧|二卧|双卧室|两卧室|两间卧室|两间房|二间房|2\s*间\s*卧室|二间卧室|2\s*间房/.test(text)) return 'two_bedroom';
  if (/(?:^|\s)(?:2|two)\s*(?:single\s*)?beds?(?=\s|$)|(?:^|\s)(?:2|two)\s*single\s*beds?(?=\s|$)|(?:^|\s)twins?(?=\s|$)|双床|两张床|两张单人床|2\s*张?\s*单人床|2\s*张床/.test(text)) return 'twin';
  if (/(?:^|\s)(?:1\s*)?king(?:\s*bed)?(?=\s|$)|(?:^|\s)king\s*bed(?=\s|$)|特大床|大床/.test(text)) return 'king';
  if (/(?:^|\s)(?:1\s*)?double(?:\s*bed)?(?=\s|$)|双人床/.test(text)) return 'double';
  if (/(?:^|\s)(?:1\s*)?single\s*bed(?=\s|$)|(?:^|\s)single\s*bed(?=\s|$)|单人床/.test(text)) return 'single';
  return 'unknown';
}

export function travelRateBedClass(rate: TravelRateMatchFields, extraTexts: string[] = []): TravelBedClass {
  const explicit = travelBedClassFromText([rate.bedTypeDescription]);
  const secondary = travelBedClassFromText([
    ...extraTexts,
    rate.roomName,
    rate.roomNameCn,
    rate.ratePlanName,
    rate.mealPlan,
  ]);
  if (explicit !== 'unknown' && secondary !== 'unknown' && explicit !== secondary) return 'unknown';
  return explicit !== 'unknown' ? explicit : secondary;
}

export function travelOfferBedClass(offer: TravelRateMatchFields, extraTexts: string[] = []): TravelBedClass {
  const explicit = travelBedClassFromText([offer.bedType, offer.bedTypeDescription]);
  const secondary = travelBedClassFromText([
    ...extraTexts,
    offer.roomName,
    offer.roomNameCn,
    offer.ratePlanName,
    offer.mealPlan,
  ]);
  if (explicit !== 'unknown' && secondary !== 'unknown' && explicit !== secondary) return 'unknown';
  return explicit !== 'unknown' ? explicit : secondary;
}

export function travelRateMatchesKeyword(rate: TravelRateMatchFields, keyword: string): boolean {
  const terms = travelRoomKeywordTerms(keyword);
  if (!terms.length) return true;
  const intent = travelRoomKeywordIntent(keyword);
  const bedClass = travelRateBedClass(rate);
  if (intent === 'two_bedroom') return bedClass === 'two_bedroom' || travelRateSearchTexts(rate).some(text => terms.some(term => travelValueMatchesTerm(text, term)));
  if (intent === 'twin') return bedClass === 'twin' || (bedClass === 'unknown' && travelRateSearchTexts(rate).some(text => terms.some(term => travelValueMatchesTerm(text, term))));
  if (intent === 'king') return bedClass === 'king' || bedClass === 'double';
  if (intent === 'single') return bedClass === 'single';
  return travelRateSearchTexts(rate).some(text => terms.some(term => travelValueMatchesTerm(text, term)));
}

export function travelOfferMatchesKeyword(offer: TravelRateMatchFields, keyword: string): boolean {
  const terms = travelRoomKeywordTerms(keyword);
  if (!terms.length) return true;
  const intent = travelRoomKeywordIntent(keyword);
  const bedClass = travelOfferBedClass(offer);
  if (intent === 'two_bedroom') return bedClass === 'two_bedroom' || travelOfferSearchTexts(offer).some(text => terms.some(term => travelValueMatchesTerm(text, term)));
  if (intent === 'twin') return bedClass === 'twin' || (bedClass === 'unknown' && travelOfferSearchTexts(offer).some(text => terms.some(term => travelValueMatchesTerm(text, term))));
  if (intent === 'king') return bedClass === 'king' || bedClass === 'double';
  if (intent === 'single') return bedClass === 'single';
  return travelOfferSearchTexts(offer).some(text => terms.some(term => travelValueMatchesTerm(text, term)));
}

export function travelBreakfastCount(mealAmount: number | null | undefined, mealPlan: string | undefined, ratePlanName?: string): number | null {
  // The public contract has exactly four known buckets: 0 / 1 / 2 / 4. A
  // supplier value such as 3 must be unknown, not emitted as an undocumented
  // fifth bucket or silently rounded.
  if (typeof mealAmount === 'number' && Number.isFinite(mealAmount)) {
    return [0, 1, 2, 4].includes(mealAmount) ? mealAmount : null;
  }
  const text = normalizeTravelRoomText([mealPlan, ratePlanName].filter(Boolean).join(' '));
  if (!text) return null;
  if (/无早|不含早|不含早餐|无早餐|room\s*only|no\s*meal|no\s*breakfast|breakfast\s*not\s*included/.test(text)) return 0;
  if (/4\s*(?:份|位)?\s*早餐|早餐\s*[x×*]?\s*4\s*份?|four\s*breakfasts?|4\s*breakfasts?|breakfast\s*for\s*4/.test(text)) return 4;
  if (/双早|双人早餐|二人早餐|两份早餐|早餐\s*[x×*]?\s*2\s*份?|2\s*(?:份|位)?\s*早餐|breakfast[^.\n]{0,40}\bfor\s+(?:up\s+to\s+)?(?:two|2)\b|(?:two|2)\s+(?:daily\s+)?breakfasts?/.test(text)) return 2;
  if (/单早|一份早餐|早餐\s*[x×*]?\s*1\s*份?|1\s*(?:份|位)?\s*早餐|breakfast\s*for\s*1|1\s*breakfast|one\s*breakfast/.test(text)) return 1;
  return null;
}

export function travelCancellationClass(policy: string | undefined, refundable?: boolean | null): TravelCancellationClass {
  const text = normalizeTravelRoomText(policy);
  // "Free cancellation until X; non-refundable thereafter" has a genuine free
  // window. Check that window before the generic non-refundable wording, while
  // still treating negated forms such as "不可免费取消" as non-refundable.
  const negatedFree = /不可免费取消|不接受免费取消|不支持免费取消|not\s+free\s+cancellation/.test(text);
  const hasFreeWindow = !negatedFree
    && /免费取消|免费变更|free\s*cancellation|free\s*change|可免费退/.test(text);
  if (hasFreeWindow) return 'free_cancel';
  if (/不可退|不可取消|不可免费取消|non[-\s]?refundable|no\s*refund/.test(text)) return 'non_refundable';
  if (refundable === false) return 'non_refundable';
  if (/取消扣费|取消费|扣费|罚金|penalty|cancellation\s*fee|conditional/.test(text)) return 'conditional';
  if (refundable === true) return text ? 'conditional' : 'unknown';
  return 'unknown';
}

export function travelRateCancellationClass(rate: TravelRateMatchFields): TravelCancellationClass {
  return travelCancellationClass(rate.cancellationPolicy, rate.refundable);
}

export function travelOfferCancellationClass(offer: TravelRateMatchFields): TravelCancellationClass {
  return travelCancellationClass(offer.cancellationPolicy, offer.refundable);
}

export function travelRateBreakfastCount(rate: TravelRateMatchFields): number | null {
  return travelBreakfastCount(rate.mealAmount, rate.mealPlan, rate.ratePlanName);
}

export function travelOfferBreakfastCount(offer: TravelRateMatchFields): number | null {
  return travelBreakfastCount(offer.mealAmount, offer.mealPlan, offer.ratePlanName);
}

const cancellationGroupKey = (className: TravelCancellationClass, policy: string | undefined): string => {
  const text = normalizeTravelRoomText(policy);
  // Keep every important cancellation clause (deadline, penalty, timezone)
  // inside the grouping key, including for non-refundable plans: two plans
  // that both say "non-refundable" can still have different penalties.
  if (className === 'non_refundable') {
    const hasPenaltyDetail = /罚金|扣费|取消费|penalty|cancellation\s*fee|\d+\s*%|(?:cny|usd|eur|gbp|hkd|jpy|sgd|thb)\s*\d/.test(text);
    return hasPenaltyDetail ? `${className}:${text}` : 'non_refundable';
  }
  return `${className}:${text || 'unknown'}`;
};

export function travelRateGroupKey(rate: TravelRateMatchFields): string {
  const room = normalizeTravelRoomText(rate.roomName) || '未知房型';
  const bed = travelRateBedClass(rate);
  const breakfast = travelRateBreakfastCount(rate);
  return `${room}|${bed}|${breakfast ?? 'unknown'}|${cancellationGroupKey(travelRateCancellationClass(rate), rate.cancellationPolicy)}`;
}

export function travelOfferGroupKey(offer: TravelRateMatchFields): string {
  const room = normalizeTravelRoomText(offer.roomName) || '未知房型';
  const bed = travelOfferBedClass(offer);
  const breakfast = travelOfferBreakfastCount(offer);
  const perks = (offer.perks || []).map(normalizeTravelRoomText).filter(Boolean).sort().join('|');
  // Different benefit sets are different packages even when room, board and
  // cancellation look the same; the cheapest one must not erase the others.
  return `${room}|${bed}|${breakfast ?? 'unknown'}|${cancellationGroupKey(travelOfferCancellationClass(offer), offer.cancellationPolicy)}|${perks}`;
}
