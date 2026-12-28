import type { TravelHotel, TravelRate } from './travel-provider.ts';

export const TRAVEL_RAW_PRICE_FEATURE = 'travel.raw_price';
export const CUSTOMER_TRAVEL_MARKUP_RATE = 0.07;

/**
 * Customer-facing travel prices are derived only at the Edge Function
 * boundary. Accounts with the travel.raw_price permission keep the MCP price
 * and booking link unchanged.
 */
export function customerTravelAmount(amount: number): number {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return amount;
  return Math.round(amount * (1 + CUSTOMER_TRAVEL_MARKUP_RATE) * 100) / 100;
}

export function applyCustomerTravelHotel<T extends TravelHotel>(hotel: T): T {
  const copy: Record<string, unknown> = { ...hotel };
  delete copy.bookingUrl;
  delete copy.miniProgramInfo;
  const reference = copy.referencePrice;
  if (reference && typeof reference === 'object') {
    const priceCopy = { ...(reference as Record<string, unknown>) };
    if (typeof priceCopy.amount === 'number') priceCopy.amount = customerTravelAmount(priceCopy.amount);
    copy.referencePrice = priceCopy;
  }
  return copy as T;
}

export function applyCustomerTravelRate<T extends TravelRate>(rate: T): T {
  return {
    ...rate,
    amount: customerTravelAmount(rate.amount),
    hotel: applyCustomerTravelHotel(rate.hotel),
  };
}

export function travelReferenceViewFlags(customerPricing: boolean): { customer_pricing: boolean; booking_disabled: boolean } {
  return {
    customer_pricing: customerPricing,
    booking_disabled: customerPricing,
  };
}
