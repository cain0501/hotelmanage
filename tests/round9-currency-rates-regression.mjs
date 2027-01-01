import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SUPPORTED_FX_CURRENCIES,
  convertCurrencyToCny,
  exchangeRateMap,
  exchangeRateToCny,
  onlineRateBookFromPayload,
  validateManualExchangeRates,
} from '../supabase/functions/_shared/currency.ts';
import { loadCurrencyExchangeRates } from '../supabase/functions/ai-accounting/exchange-rates.ts';
import {
  attachCnyReferenceToCustomerQuote,
  attachCnyReferenceToOffer,
  runTravelHotelComparison,
} from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { makeMcpServer } from './support/mcp-fake.mjs';
import '../public/round8-quote-model.js';

// Pure rate conversions use CNY per one unit of foreign currency.
assert.equal(SUPPORTED_FX_CURRENCIES.some(item => item.code === 'USD' && item.name === '美元'), true);
assert.equal(SUPPORTED_FX_CURRENCIES.some(item => item.code === 'JPY'), true);
assert.equal(SUPPORTED_FX_CURRENCIES.some(item => item.code === 'EUR'), true);
assert.equal(SUPPORTED_FX_CURRENCIES.some(item => item.code === 'GBP'), true);
assert.equal(convertCurrencyToCny(100, 'USD', { CNY: 1, USD: 6.67628051 }), 667.63);
assert.equal(convertCurrencyToCny(1000, 'JPY', { CNY: 1, JPY: 0.04100493 }), 41);
assert.equal(convertCurrencyToCny(100, 'CNY', { CNY: 1 }), 100);
assert.equal(convertCurrencyToCny(100, 'CAD', { CNY: 1 }), null);
assert.equal(exchangeRateToCny('USD', { USD: 6.67628051 }), 6.67628051);
assert.equal(exchangeRateToCny('CNY', { CNY: 1 }), null);

// Manual input must be complete, positive and limited to supported currencies.
const completeRates = SUPPORTED_FX_CURRENCIES.map((item, index) => ({
  currency_code: item.code,
  cny_per_unit: index === 0 ? 6.5 : 1.25,
}));
const validManual = validateManualExchangeRates(completeRates);
assert.equal(validManual.ok, true);
assert.equal(validManual.rates.length, SUPPORTED_FX_CURRENCIES.length);
assert.equal(validManual.rates.find(item => item.currency_code === 'USD').cny_per_unit, 6.5);
assert.equal(validateManualExchangeRates([]).ok, false);
assert.equal(validateManualExchangeRates(completeRates.filter(item => item.currency_code !== 'USD')).ok, false);
assert.equal(validateManualExchangeRates(completeRates.map(item => item.currency_code === 'EUR' ? { ...item, cny_per_unit: -1 } : item)).ok, false);
assert.equal(validateManualExchangeRates([...completeRates, completeRates[0]]).ok, false);
assert.equal(validateManualExchangeRates([...completeRates, { currency_code: 'ZZZ', cny_per_unit: 2 }]).ok, false);

// The one-click update inverts the provider's "foreign units per CNY" values.
const providerRates = {
  USD: 0.149784, JPY: 24.387309, EUR: 0.14179, GBP: 0.11809,
  HKD: 1.174791, SGD: 0.195231, AUD: 0.231508, CAD: 0.216364,
  CHF: 0.130779, THB: 5.094898, KRW: 199.880072, MYR: 0.623131,
  TWD: 4.970179, NZD: 0.281733, MOP: 1.210029, AED: 0.55008,
};
const online = onlineRateBookFromPayload({
  result: 'success', base_code: 'CNY', time_last_update_unix: 1798761751, rates: providerRates,
});
assert.equal(online.ok, true);
assert.equal(online.rates.USD, 6.67628051);
assert.equal(online.rates.JPY, 0.04100493);
assert.equal(online.sourceUpdatedAt, '2027-01-01T00:02:31.000Z');
assert.equal(onlineRateBookFromPayload({ result: 'success', base_code: 'USD', rates: providerRates }).ok, false);
assert.equal(onlineRateBookFromPayload({ result: 'success', base_code: 'CNY', rates: { ...providerRates, JPY: undefined } }).ok, false);

const fakeRateClient = {
  from(table) {
    assert.equal(table, 'currency_exchange_rates');
    return {
      select: async () => ({
        data: [
          { currency_code: 'USD', cny_per_unit: '6.67628051', source: 'manual', source_updated_at: '2027-01-01T00:02:31Z', updated_at: '2027-01-01T00:02:31Z' },
          { currency_code: 'JPY', cny_per_unit: '0.04100493', source: 'manual', source_updated_at: '2027-01-01T00:02:31Z', updated_at: '2027-01-01T00:02:31Z' },
        ],
        error: null,
      }),
    };
  },
};
const loadedRates = await loadCurrencyExchangeRates(fakeRateClient);
assert.equal(loadedRates.schemaReady, true);
assert.equal(loadedRates.rates.USD, 6.67628051);
assert.equal(loadedRates.rates.CNY, 1);
assert.equal(exchangeRateMap([{ currency_code: 'USD', cny_per_unit: '6.67628051' }]).rates.USD, 6.67628051);

// Conversion helper keeps supplier currency untouched and attaches explicit CNY fields.
const convertedOffer = attachCnyReferenceToOffer({
  price_kind: 'perks', currency: 'USD', price_per_night: 100, total_price: 300,
  price_per_room_per_night: 100, price_all_rooms_per_night: 100,
  commission_estimate: 30, commission_estimate_currency: 'USD', commission_pretax_total: 375,
}, { schemaReady: true, baseCurrency: 'CNY', rates: { CNY: 1, USD: 7 }, sourceUpdatedAt: '2027-01-01T00:00:00Z' });
assert.equal(convertedOffer.currency, 'USD');
assert.equal(convertedOffer.total_price, 300);
assert.equal(convertedOffer.exchange_rate_to_cny, 7);
assert.equal(convertedOffer.price_per_night_cny, 700);
assert.equal(convertedOffer.total_price_cny, 2100);
assert.equal(convertedOffer.commission_estimate_cny, 210);
assert.equal(convertedOffer.commission_pretax_total_cny, 2625);
const convertedCustomerQuote = attachCnyReferenceToCustomerQuote({
  currency: 'USD', average_price: 100, customer_total_price: 321, customer_average_price: 107,
}, { schemaReady: true, baseCurrency: 'CNY', rates: { CNY: 1, USD: 7 }, sourceUpdatedAt: null });
assert.equal(convertedCustomerQuote.customer_total_price_cny, 2247);
assert.equal(convertedCustomerQuote.customer_average_price_cny, 749);

// A real comparison run with a USD Trivago quote gets CNY references in both audiences.
const usdTrivago = makeMcpServer({
  url: 'https://mcp.trivago.com/mcp',
  handlers: {
    'trivago-accommodation-search': () => ({
      accommodations: [{
        accommodation_id: '100-usd',
        accommodation_name: 'The Peninsula New York',
        country_city: '纽约, 美国',
        deals: [{
          advertiser: 'Trip.com',
          price_per_night: 100,
          price_per_stay: 200,
          currency: 'USD',
          deal_url: 'https://www.trivago.com/deal/example',
          price_attributes: [{ id: 'freeCancellation', name: 'Free cancellation' }],
        }],
      }],
    }),
  },
});
const comparisonRequest = {
  hotelName: 'The Peninsula New York', city: 'New York', checkIn: '2027-03-15', checkOut: '2027-03-17',
  adults: 2, rooms: 1, currency: 'USD',
};
const conversionContext = {
  env: () => undefined,
  rows: [],
  fetchImpl: usdTrivago.fetchImpl,
  currencyRates: {
    schemaReady: true, baseCurrency: 'CNY', rates: { CNY: 1, USD: 7 }, sourceUpdatedAt: '2027-01-01T00:00:00Z',
  },
};
const internalRun = await runTravelHotelComparison(comparisonRequest, conversionContext);
assert.equal(internalRun.currency_conversion.base_currency, 'CNY');
assert.equal(internalRun.currency_conversion.rates.USD, 7);
const internalOffer = internalRun.rows[0].offers[0];
assert.equal(internalOffer.currency, 'USD');
assert.equal(internalOffer.total_price, 200);
assert.equal(internalOffer.total_price_cny, 1400);
assert.equal(internalOffer.price_per_night_cny, 700);
const model = globalThis.Round8QuoteModel;
const view = model.offerView(internalRun.rows[0], internalOffer, internalRun, 0, 0);
assert.equal(view.totalCny, 1400);
assert.equal(view.perRoomNightCny, 700);

const customerRun = await runTravelHotelComparison(comparisonRequest, { ...conversionContext, customerTravelView: true });
const sanitizedCustomer = model.sanitizeResultForAudience(customerRun);
assert.equal(sanitizedCustomer.rows[0].offers[0].total_price_cny, 1400);
assert.equal(sanitizedCustomer.currency_conversion.rates.USD, 7);

// Settings UI and quote rendering hooks must stay connected.
const indexHtml = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const quoteModel = readFileSync(new URL('../public/round8-quote-model.js', import.meta.url), 'utf8');
const quoteUi = readFileSync(new URL('../public/round8-quote-ui.js', import.meta.url), 'utf8');
const ratesUi = readFileSync(new URL('../public/exchange-rates.js', import.meta.url), 'utf8');
assert.match(indexHtml, /id="exchangeRatePanel"/);
assert.match(indexHtml, /exchange-rates\.js\?v=20270101-2110/);
assert.match(indexHtml, /round8-quote-ui\.js\?v=20270101-2110/);
assert.match(quoteModel, /exchange_rate_to_cny/);
assert.match(quoteUi, /r8-rate-cny/);
assert.match(quoteUi, /r8-rate-commission/);
assert.match(quoteUi, /cnyAmountHtml\(view\.totalCny\)/);
assert.match(ratesUi, /callRates\('save'/);
assert.match(ratesUi, /callRates\('refresh'/);
assert.match(ratesUi, /window\.confirm\('将联网获取最新汇率并覆盖当前所有手动汇率/);

console.log('Round 9 currency settings regression passed: supported currencies, manual validation, online inversion, quote conversion, model retention, customer sanitization, commission placement hooks and settings UI wiring');
