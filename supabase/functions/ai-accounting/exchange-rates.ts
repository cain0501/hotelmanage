/**
 * Runtime loader for the admin-managed CNY exchange rates. This is intentionally
 * fail-open: if the rate table is unavailable, travel quotes still work in the
 * supplier's currency and simply omit the CNY reference amounts.
 */
import {
  CNY_CURRENCY,
  CURRENCY_EXCHANGE_RATE_TABLE,
  exchangeRateMap,
  normalizeExchangeRateRows,
} from '../_shared/currency.ts';
import type { ExchangeRateBook } from '../_shared/currency.ts';

function isMissingRelationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = String((error as { code?: unknown }).code || '');
  return code === '42P01' || code === 'PGRST205';
}

export async function loadCurrencyExchangeRates(clientLike: any): Promise<ExchangeRateBook> {
  const empty: ExchangeRateBook = {
    schemaReady: false,
    baseCurrency: 'CNY',
    rates: { [CNY_CURRENCY]: 1 },
    sourceUpdatedAt: null,
    error: '汇率表不可用，本次报价不显示人民币换算',
  };
  if (!clientLike?.from) return empty;
  try {
    const { data, error } = await clientLike
      .from(CURRENCY_EXCHANGE_RATE_TABLE)
      .select('currency_code,currency_name,cny_per_unit,source,source_updated_at,updated_at');
    if (error) {
      return {
        ...empty,
        error: isMissingRelationError(error)
          ? '尚未配置系统汇率，本次报价不显示人民币换算'
          : '汇率读取失败，本次报价不显示人民币换算',
      };
    }
    const rows = normalizeExchangeRateRows(data);
    const book = exchangeRateMap(rows);
    return {
      schemaReady: true,
      baseCurrency: 'CNY',
      rates: book.rates,
      sourceUpdatedAt: book.sourceUpdatedAt,
    };
  } catch {
    return empty;
  }
}
