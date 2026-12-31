import type { TravelRate } from './travel-provider.ts';
import {
  travelRateBedClass,
  travelRateBreakfastCount,
  travelRateCancellationClass,
  travelRateGroupKey,
  travelRateMatchesKeyword,
  travelRoomKeywordTerms as sharedTravelRoomKeywordTerms,
  normalizeTravelRoomText,
  type TravelBedClass,
  type TravelCancellationClass,
} from './travel-room-match.ts';

/**
 * Room-rate summaries are intentionally local to the Edge Function.
 * Supplier room-rate responses can contain hundreds of duplicate rate plans
 * for the same room, bed type, meal and cancellation policy. Matching happens
 * before grouping; grouping keeps the lowest plan in each condition class;
 * only a bounded display list is returned, together with raw/matched counts.
 */

const MAX_TRAVEL_RATE_SUMMARY_ITEMS = 60;

export type SummarizedTravelRate = TravelRate & {
  bedClass: TravelBedClass;
  breakfastCount: number | null;
  cancellationClass: TravelCancellationClass;
};

export const travelRoomKeywordTerms = sharedTravelRoomKeywordTerms;

const travelRateMealAmount = (rate: TravelRate): number | null =>
  travelRateBreakfastCount(rate);

const cancellationSort = (value: TravelCancellationClass): number => {
  if (value === 'non_refundable') return 0;
  if (value === 'free_cancel') return 1;
  if (value === 'conditional') return 2;
  return 3;
};

const decorateRate = (rate: TravelRate): SummarizedTravelRate => ({
  ...rate,
  bedClass: travelRateBedClass(rate),
  breakfastCount: travelRateMealAmount(rate),
  cancellationClass: travelRateCancellationClass(rate),
});

const summarizeRoomRates = (rates: TravelRate[]): SummarizedTravelRate[] => {
  const rooms = new Map<string, { roomName: string; minPrice: number; variants: Map<string, SummarizedTravelRate> }>();

  for (const rate of rates) {
    const roomName = String(rate.roomName ?? '').trim() || '未知房型';
    const roomKey = normalizeTravelRoomText(roomName) || '未知房型';
    const decorated = decorateRate(rate);
    const variantKey = travelRateGroupKey(rate);
    let room = rooms.get(roomKey);
    if (!room) {
      room = { roomName, minPrice: Number.MAX_SAFE_INTEGER, variants: new Map() };
      rooms.set(roomKey, room);
    }
    const price = Number(rate.amount);
    if (Number.isFinite(price)) room.minPrice = Math.min(room.minPrice, price);
    const current = room.variants.get(variantKey);
    const currentPrice = current ? Number(current.amount) : Number.MAX_SAFE_INTEGER;
    if (!current || (Number.isFinite(price) && price < currentPrice)) {
      room.variants.set(variantKey, decorated);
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
        const cancellationDelta = cancellationSort(left.cancellationClass) - cancellationSort(right.cancellationClass);
        if (cancellationDelta) return cancellationDelta;
        return Number(left.amount) - Number(right.amount);
      })
    );
};

export function summarizeTravelRates(rates: TravelRate[], keyword = '') {
  const rawRates = Array.isArray(rates) ? rates : [];
  const rawKeyword = String(keyword || '').trim();
  const terms = travelRoomKeywordTerms(rawKeyword);
  const matchedRates = terms.length ? rawRates.filter((rate) => travelRateMatchesKeyword(rate, rawKeyword)) : rawRates;
  const hasRaw = rawRates.length > 0;
  // Empty/error responses are not a keyword miss and must not claim that all
  // returned plans were kept as a fallback.
  const keywordMatched = terms.length && hasRaw ? matchedRates.length > 0 : undefined;
  const fallbackUsed = Boolean(terms.length && hasRaw && keywordMatched === false);
  const selectedRates = keywordMatched === false ? rawRates : matchedRates;
  const groupedRates = summarizeRoomRates(selectedRates);
  const shownRates = groupedRates.slice(0, MAX_TRAVEL_RATE_SUMMARY_ITEMS);
  const roomNames = new Set(
    rawRates.map((rate) => String(rate.roomName ?? '').trim() || '未知房型')
  );
  const matchedRoomNames = new Set(
    selectedRates.map((rate) => String(rate.roomName ?? '').trim() || '未知房型')
  );
  const returnedRoomNames = new Set(
    shownRates.map((rate) => String(rate.roomName ?? '').trim() || '未知房型')
  );

  return {
    rates: shownRates,
    total_rate_plans: rawRates.length,
    matched_rate_plans: terms.length ? (keywordMatched ? matchedRates.length : 0) : rawRates.length,
    room_type_count: roomNames.size,
    matched_room_type_count: terms.length ? (keywordMatched ? matchedRoomNames.size : 0) : roomNames.size,
    returned_room_count: returnedRoomNames.size,
    truncated: groupedRates.length > shownRates.length,
    ...(keywordMatched === undefined ? {} : { keyword_matched: keywordMatched }),
    fallback_used: fallbackUsed,
    ...(rawKeyword ? { room_keyword: rawKeyword } : {}),
  };
}
