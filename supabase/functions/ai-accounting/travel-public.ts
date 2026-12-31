/**
 * Remove supplier-only fields from tool results before they are sent back to
 * the model. The frontend still receives the original travel reference so its
 * card buttons can open the booking page.
 */
export function travelToolResultForModel(result: Record<string, unknown>): Record<string, unknown> {
  const reference = result.travel_reference;
  if (!reference || typeof reference !== 'object' || Array.isArray(reference)) return result;
  const stripHotel = (value: unknown): unknown => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const hotel = { ...(value as Record<string, unknown>) };
    delete hotel.booking_url;
    delete hotel.bookingUrl;
    delete hotel.image_url;
    delete hotel.imageUrl;
    delete hotel.images;
    delete hotel.mini_program;
    delete hotel.miniProgramInfo;
    delete hotel.provider;
    return hotel;
  };
  const copy = { ...(reference as Record<string, unknown>) };
  if (Array.isArray(copy.hotels)) copy.hotels = copy.hotels.map(stripHotel);
  if (copy.hotel) copy.hotel = stripHotel(copy.hotel);
  delete copy.booking_url;
  delete copy.bookingUrl;
  delete copy.image_url;
  delete copy.imageUrl;
  delete copy.images;
  delete copy.mini_program;
  delete copy.miniProgramInfo;
  delete copy.provider;
  // Internal results also carry employee-facing customer_quotes. Those use
  // customer labels and marked-up totals; the model must answer from the
  // internal rows instead, otherwise it can mix a +7% customer price into an
  // internal cost summary. The UI still receives the original reference.
  delete copy.customer_quotes;
  delete copy.customer_pricing;
  delete copy.booking_disabled;
  return { ...result, travel_reference: copy };
}
