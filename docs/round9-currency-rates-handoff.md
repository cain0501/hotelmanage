# Round 9 currency settings and quote display handoff

## Scope

- System-wide CNY exchange rates, admin-managed in Settings → 汇率设置.
- Manual save plus one-click online refresh from `https://open.er-api.com/v6/latest/CNY`.
- Travel quote results keep the supplier currency and add CNY reference fields calculated from the saved rates.
- Public FlyBest rates with no breakfast wording now display **无早** (room only).
- The commission estimate moved inside the price block, below the price rows; the old right-hand internal card is only shown for points/stale internal details.

## Database

- Migration: `20270101133000_currency_exchange_rates.sql`
- Table: `public.currency_exchange_rates`
- Key column: `currency_code` (foreign currency; CNY is the base and is not stored).
- Rate semantics: `cny_per_unit` = CNY for one unit of foreign currency.
  - Example: `1 USD = 6.67628051 CNY`.
- Sources: `seed` (migration snapshot), `manual` (admin save), `online` (one-click refresh).
- Admin-only RLS via `public.is_current_user_admin()`.
- Seed snapshot: 16 currencies from the provider update at 2027-01-01T00:02:31Z.
  - USD, JPY, EUR, GBP, HKD, SGD, AUD, CAD, CHF, THB, KRW, MYR, TWD, NZD, MOP, AED.

## Edge Functions

### New `exchange-rates`

Files:

- `supabase/functions/exchange-rates/index.ts`
- `supabase/functions/exchange-rates/handler.ts`
- `supabase/functions/_shared/currency.ts`

Actions (POST, approved admin only):

- `list`: current rates + schema status.
- `save`: validates all 16 supported currencies and stores manual values.
- `refresh`: fetches the live CNY feed, validates every supported currency, inverts to CNY-per-unit, and replaces all rows only on success.

If the provider fails or misses a supported currency, the endpoint returns 502 and leaves the old rows untouched.

### `ai-accounting`

- `loadTravelComparisonRuntime` loads the saved rate table once per request.
- Hotel offers receive optional fields:
  - `exchange_rate_to_cny`
  - `price_per_night_cny`
  - `total_price_cny`
  - `price_per_room_per_night_cny`
  - `price_all_rooms_per_night_cny`
  - `commission_estimate_cny`, `commission_amount_cny`, `commission_pretax_total_cny`
- Customer quotes receive the corresponding CNY customer fields.
- If the rate table is unavailable, quotes still work in the supplier currency and simply omit CNY reference amounts (fail-open for pricing only).

## Frontend

- New settings panel in `settingsView`: 16 rate inputs, manual save, one-click online update, source and timestamp display.
- New files: `public/exchange-rates.js`, `public/exchange-rates.css`.
- Price table, cards and plan detail show original currency and an `≈ ¥...` line when a rate is configured.
- Price detail shows the applied `1 CCY = rate CNY` line.
- Commission is rendered inside `.r8-rate-detail-block` under the price rows (`.r8-rate-commission`), with CNY reference when available.
- Quote request parameters and historical results are not rewritten; only new results use the current rates.
- Cache versions updated to `20270101-2110` for the touched round-8 assets.

## Tests

- `tests/round9-currency-rates-regression.mjs`: currency arithmetic, validation, online inversion, quote/model retention, customer sanitization and UI hooks.
- `tests/round9-exchange-rates-api-regression.mjs`: admin authorization, list/save/refresh, validation, audit and fail-closed schema behavior.
- `scripts/check-currency-rates-sql.mjs`: migration seed count, constraints, RLS policy, trigger and idempotent rerun.
- `tests/round9-flybest-abbreviations-regression.mjs`: BFAST/BFST, hotel-local cancellation, USD credit and public no-breakfast classification.
- `scripts/check-round8-browser.mjs`: commission-in-price-block assertion and both-currency display assertion.

## Deployment notes

1. Apply only `20270101133000_currency_exchange_rates.sql` to the hosted project. Do not apply `20270102100000_travel_context_protection.sql` as part of this change.
2. Deploy both Edge Functions: `exchange-rates` and `ai-accounting`.
3. Publish the web assets so the settings panel and quote display use the new cache versions.
4. A successful admin refresh replaces the seeded snapshot with the provider's latest rates.
