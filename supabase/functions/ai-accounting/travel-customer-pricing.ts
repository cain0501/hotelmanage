import type { TravelHotel, TravelRate } from './travel-provider.ts';
import { customerTravelText } from './travel-pricing.ts';
import { travelRateBedClass, travelRateBreakfastCount, travelRateCancellationClass } from './travel-room-match.ts';

export const TRAVEL_RAW_PRICE_FEATURE = 'travel.raw_price';
export const CUSTOMER_TRAVEL_MARKUP_RATE = 0.07;
export type TravelRatePriceNature = 'channel_cost_reference' | 'customer_reference';

/**
 * Legacy single-channel RollingGo helpers, retained for the four old hotel
 * tools and Round 6 compatibility. They are NOT a general channel markup:
 * every new multi-source result uses the per-channel policy in
 * `travel-pricing.ts` (Trivago/Skiplagged/FlyBest/flights zero markup, LiteAPI
 * supplier net cost +7%, Viator +7%, Directrate/Ctrip excluded from customer view).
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

/**
 * Price nature is decided at the privileged boundary. The browser must never
 * derive it from an amount or reverse the customer markup to guess cost.
 */
export function travelRatePriceBasis(customerPricing: boolean): {
  price_nature: TravelRatePriceNature;
  cost_basis_available: boolean;
} {
  return {
    price_nature: customerPricing ? 'customer_reference' : 'channel_cost_reference',
    cost_basis_available: !customerPricing,
  };
}

/**
 * Serialize a visible rate for the browser and the model. `rate` must already
 * be in the caller's price view (applyCustomerTravelRate for customer accounts).
 * Missing supplier fields remain unknown/null so they are never turned into
 * "false" or "in stock" by the next layer.
 */
export function shapeTravelRateResult(rate: TravelRate, customerPricing: boolean) {
  const inventoryRemaining = typeof rate.inventoryRemaining === 'number'
    && Number.isInteger(rate.inventoryRemaining)
    && rate.inventoryRemaining >= 0
    ? rate.inventoryRemaining
    : null;
  const inventoryKnown = rate.inventoryStatus === 'known' && inventoryRemaining !== null;
  const roomName = customerPricing ? customerTravelText(rate.roomName, '房型信息待核实') : rate.roomName;
  const ratePlanName = customerPricing && rate.ratePlanName
    ? customerTravelText(rate.ratePlanName, '套餐信息待核实')
    : rate.ratePlanName;
  const bedType = customerPricing && rate.bedTypeDescription
    ? customerTravelText(rate.bedTypeDescription, '床型待核实')
    : rate.bedTypeDescription;
  const mealPlan = customerPricing && rate.mealPlan
    ? customerTravelText(rate.mealPlan, '餐食以确认单为准')
    : rate.mealPlan;
  const cancellationPolicy = customerPricing && rate.cancellationPolicy
    ? customerTravelText(rate.cancellationPolicy, '取消条款以确认单为准', { allowPercent: true })
    : rate.cancellationPolicy;
  return {
    rate_plan_id: rate.providerRateId,
    room_name: roomName,
    rate_plan_name: ratePlanName,
    bed_type: bedType,
    average_price: rate.amount,
    currency: rate.currency,
    meal_plan: mealPlan,
    meal_amount: rate.mealAmount,
    bed_class: rate.bedClass ?? travelRateBedClass(rate),
    breakfast_count: rate.breakfastCount ?? travelRateBreakfastCount(rate),
    cancellation_class: rate.cancellationClass ?? travelRateCancellationClass(rate),
    cancel_policy: cancellationPolicy,
    is_on_request: typeof rate.isOnRequest === 'boolean' ? rate.isOnRequest : null,
    inventory_status: inventoryKnown ? 'known' : 'unknown',
    inventory_remaining: inventoryKnown ? inventoryRemaining : null,
    room_info: rate.roomInfo,
    ...travelRatePriceBasis(customerPricing),
  };
}

export function travelReferenceViewFlags(customerPricing: boolean): { customer_pricing: boolean; booking_disabled: boolean } {
  return {
    customer_pricing: customerPricing,
    booking_disabled: customerPricing,
  };
}
