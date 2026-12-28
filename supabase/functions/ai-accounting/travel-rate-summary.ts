import type { TravelRate } from './travel-provider.ts';

/**
 * Room-rate summaries are intentionally local to the Edge Function.
 * Supplier room-rate responses can contain hundreds of duplicate rate plans
 * for the same room, meal and cancellation policy. The model only needs the
 * lowest reference price per room type, meal amount and cancellation class.
 */

const ROOM_KEYWORD_SYNONYMS: string[][] = [
  ['双卧', '两卧', '双卧室', '2间卧室', '2 间卧室', '2 bedroom', '2 bedrooms', 'two bedroom', 'two bedrooms'],
  ['套房', 'suite', 'suites'],
  ['海景', 'sea view', 'seaview'],
  ['大床', 'king'],
  ['双床', 'twin', 'twins'],
];

const MAX_TRAVEL_RATE_SUMMARY_ITEMS = 60;

const normalizeKeyword = (value: unknown): string =>
  String(value ?? '').trim().toLowerCase().replace(/[-_/]+/g, ' ').replace(/\s+/g, ' ');

export function travelRoomKeywordTerms(keyword: string): string[] {
  const normalized = normalizeKeyword(keyword);
  if (!normalized) return [];
  const matchedGroup = ROOM_KEYWORD_SYNONYMS.find((group) =>
    group.some((alias) => normalized.includes(normalizeKeyword(alias)))
  );
  return matchedGroup ? matchedGroup.map(normalizeKeyword) : [normalized];
}

function travelRateText(rate: TravelRate): string[] {
  return [rate.roomName, rate.roomNameCn, rate.ratePlanName]
    .map(normalizeKeyword)
    .filter(Boolean);
}

function travelRateMatchesKeyword(rate: TravelRate, terms: string[]): boolean {
  if (!terms.length) return true;
  const text = travelRateText(rate);
  return terms.some((term) => text.some((value) => travelValueMatchesTerm(value, term)));
}

const ASCII_TERM = /^[a-z0-9 ]+$/;

function travelValueMatchesTerm(value: string, term: string): boolean {
  if (!ASCII_TERM.test(term)) return value.includes(term);
  const pattern = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${pattern}(?=$|[^a-z0-9])`).test(value);
}

function travelRateMealAmount(rate: TravelRate): number | null {
  return typeof rate.mealAmount === 'number' && Number.isFinite(rate.mealAmount)
    ? rate.mealAmount
    : null;
}

function travelRateIsNonRefundable(rate: TravelRate): boolean {
  return String(rate.cancellationPolicy ?? '').includes('不可');
}

function summarizeRoomRates(rates: TravelRate[]): TravelRate[] {
  const rooms = new Map<string, { roomName: string; minPrice: number; variants: Map<string, TravelRate> }>();

  for (const rate of rates) {
    const roomName = String(rate.roomName ?? '').trim() || '未知房型';
    const mealAmount = travelRateMealAmount(rate);
    const mealTier = mealAmount === null ? 'unknown' : String(mealAmount);
    const cancellationTier = travelRateIsNonRefundable(rate) ? 'non_refundable' : 'refundable';
    const variantKey = `${mealTier}|${cancellationTier}`;
    let room = rooms.get(roomName);
    if (!room) {
      room = { roomName, minPrice: Number.MAX_SAFE_INTEGER, variants: new Map() };
      rooms.set(roomName, room);
    }
    const price = Number(rate.amount);
    if (Number.isFinite(price)) room.minPrice = Math.min(room.minPrice, price);
    const current = room.variants.get(variantKey);
    const currentPrice = current ? Number(current.amount) : Number.MAX_SAFE_INTEGER;
    if (!current || (Number.isFinite(price) && price < currentPrice)) {
      room.variants.set(variantKey, rate);
    }
  }

  return [...rooms.values()]
    .sort((left, right) =>
      left.minPrice - right.minPrice || left.roomName.localeCompare(right.roomName, 'zh-CN')
    )
    .flatMap((room) =>
      [...room.variants.values()].sort((left, right) => {
        const leftMeal = travelRateMealAmount(left);
        const rightMeal = travelRateMealAmount(right);
        const mealDelta = (leftMeal ?? Number.MAX_SAFE_INTEGER) - (rightMeal ?? Number.MAX_SAFE_INTEGER);
        if (mealDelta) return mealDelta;
        return Number(left.amount) - Number(right.amount);
      })
    );
}

export function summarizeTravelRates(rates: TravelRate[], keyword = '') {
  const rawRates = Array.isArray(rates) ? rates : [];
  const terms = travelRoomKeywordTerms(keyword);
  const matchingRates = terms.length ? rawRates.filter((rate) => travelRateMatchesKeyword(rate, terms)) : rawRates;
  const keywordMatched = terms.length ? matchingRates.length > 0 : undefined;
  const selectedRates = keywordMatched === false ? rawRates : matchingRates;
  const groupedRates = summarizeRoomRates(selectedRates);
  const shownRates = groupedRates.slice(0, MAX_TRAVEL_RATE_SUMMARY_ITEMS);
  const roomNames = new Set(
    rawRates.map((rate) => String(rate.roomName ?? '').trim() || '未知房型')
  );
  const returnedRoomNames = new Set(
    shownRates.map((rate) => String(rate.roomName ?? '').trim() || '未知房型')
  );

  return {
    rates: shownRates,
    total_rate_plans: rawRates.length,
    room_type_count: roomNames.size,
    returned_room_count: returnedRoomNames.size,
    truncated: groupedRates.length > shownRates.length,
    ...(keywordMatched === undefined ? {} : { keyword_matched: keywordMatched }),
  };
}
