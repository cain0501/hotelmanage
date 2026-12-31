import type { TravelOffer } from './travel-adapter-common.ts';

const sourceText = (value: unknown): string => value === undefined || value === null ? '' : String(value);

/**
 * Stable, opaque identifiers for UI selection and incremental events. They
 * are deterministic for the same channel/source offer so internal and customer
 * projections of the same offer can be matched without array indexes.
 */
export function travelStableId(prefix: string, parts: unknown[]): string {
  const value = parts.map(sourceText).join('\u001f');
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ (code + index), 0x85ebca6b) >>> 0;
  }
  return `${prefix}_${first.toString(16).padStart(8, '0')}${second.toString(16).padStart(8, '0')}`;
}

export function travelRowId(channelId: string, salt = ''): string {
  return travelStableId('row', salt ? [salt, channelId] : [channelId]);
}

export function travelOfferSourceKey(offer: TravelOffer): string {
  return [
    offer.priceKind,
    offer.currency,
    offer.totalPrice,
    offer.pricePerNight,
    offer.netTotalPrice,
    offer.netKnown,
    offer.roomName,
    offer.ratePlanName,
    offer.bedType,
    offer.mealPlan,
    offer.mealAmount,
    offer.cancellationPolicy,
    offer.refundable,
    offer.cancelDeadline,
    offer.cancelPenalty,
    offer.taxIncluded,
    offer.pretaxRoomTotal,
    offer.pointsTotal,
    offer.cashCopay,
    offer.cashFees,
    offer.lowestCash,
    offer.awardProgram,
    offer.isSandbox,
    Array.isArray(offer.perks) ? offer.perks.slice().sort().join('\u001e') : '',
  ].map(sourceText).join('|');
}

export function travelOfferId(channelId: string, offer: TravelOffer, salt = ''): string {
  const parts = [channelId, travelOfferSourceKey(offer)];
  return travelStableId('offer', salt ? [salt, ...parts] : parts);
}
