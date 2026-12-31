/**
 * One server-side price policy for every travel surface.
 *
 * The table is authoritative for the Round 7 rework:
 * - Trivago / Skiplagged hotels, FlyBest perks, all flights: zero markup.
 * - RollingGo hotel: +7% on the supplier reference total.
 * - LiteAPI hotel: trusted net total (gross - commission once) +7%.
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
 * LiteAPI must supply its trusted net total and netKnown=true.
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
