/**
 * Shared CNY exchange-rate metadata and pure conversion helpers.
 *
 * Rates are stored as CNY per one unit of foreign currency:
 *   amount_in_cny = amount_in_foreign_currency * cny_per_unit
 * The table is system-wide and admin-managed. Quotes stay in the supplier's
 * original currency; CNY values are an additional reference, not a repricing.
 */

export const CNY_CURRENCY = 'CNY';
export const CURRENCY_EXCHANGE_RATE_TABLE = 'currency_exchange_rates';
export const ONLINE_EXCHANGE_RATE_URL = 'https://open.er-api.com/v6/latest/CNY';
export const ONLINE_EXCHANGE_RATE_PROVIDER = 'ExchangeRate-API';

export type CurrencyDefinition = { code: string; name: string };
export const SUPPORTED_FX_CURRENCIES: readonly CurrencyDefinition[] = [
  { code: 'USD', name: '美元' },
  { code: 'JPY', name: '日元' },
  { code: 'EUR', name: '欧元' },
  { code: 'GBP', name: '英镑' },
  { code: 'HKD', name: '港币' },
  { code: 'SGD', name: '新加坡元' },
  { code: 'AUD', name: '澳大利亚元' },
  { code: 'CAD', name: '加拿大元' },
  { code: 'CHF', name: '瑞士法郎' },
  { code: 'THB', name: '泰铢' },
  { code: 'KRW', name: '韩元' },
  { code: 'MYR', name: '马来西亚林吉特' },
  { code: 'TWD', name: '新台币' },
  { code: 'NZD', name: '新西兰元' },
  { code: 'MOP', name: '澳门元' },
  { code: 'AED', name: '阿联酋迪拉姆' },
];

export type ExchangeRateSource = 'seed' | 'manual' | 'online' | 'unset';
export type ExchangeRateRow = {
  currency_code: string;
  currency_name?: string;
  cny_per_unit: number;
  source?: ExchangeRateSource;
  source_updated_at?: string | null;
  updated_at?: string | null;
};

export type ExchangeRateBook = {
  schemaReady: boolean;
  baseCurrency: 'CNY';
  rates: Record<string, number>;
  sourceUpdatedAt: string | null;
  error?: string;
};

export function normalizeCurrencyCode(value: unknown): string {
  return String(value || '').trim().toUpperCase();
}

export function supportedCurrencyDefinition(code: string): CurrencyDefinition | undefined {
  return SUPPORTED_FX_CURRENCIES.find(item => item.code === normalizeCurrencyCode(code));
}

export function normalizeExchangeRateRows(input: unknown): ExchangeRateRow[] {
  if (!Array.isArray(input)) return [];
  const rows: ExchangeRateRow[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const code = normalizeCurrencyCode(record.currency_code);
    const rate = Number(record.cny_per_unit);
    if (!supportedCurrencyDefinition(code) || !Number.isFinite(rate) || rate <= 0) continue;
    rows.push({
      currency_code: code,
      currency_name: typeof record.currency_name === 'string' ? record.currency_name : undefined,
      cny_per_unit: roundExchangeRate(rate),
      source: ['seed', 'manual', 'online', 'unset'].includes(String(record.source || ''))
        ? String(record.source) as ExchangeRateSource
        : 'manual',
      source_updated_at: typeof record.source_updated_at === 'string' ? record.source_updated_at : null,
      updated_at: typeof record.updated_at === 'string' ? record.updated_at : null,
    });
  }
  return rows;
}

export function exchangeRateMap(input: unknown): { rates: Record<string, number>; sourceUpdatedAt: string | null } {
  const rows = normalizeExchangeRateRows(input);
  const rates: Record<string, number> = { [CNY_CURRENCY]: 1 };
  let sourceUpdatedAt: string | null = null;
  for (const row of rows) {
    rates[row.currency_code] = row.cny_per_unit;
    if (row.source_updated_at && (!sourceUpdatedAt || row.source_updated_at > sourceUpdatedAt)) {
      sourceUpdatedAt = row.source_updated_at;
    }
  }
  return { rates, sourceUpdatedAt };
}

export function roundExchangeRate(value: number): number {
  return Math.round((value + Number.EPSILON) * 100000000) / 100000000;
}

export function roundCnyAmount(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Return the CNY equivalent only when the currency has a configured positive rate. */
export function convertCurrencyToCny(
  amount: number | null | undefined,
  currency: string | null | undefined,
  rates: Record<string, number> | null | undefined,
): number | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  const code = normalizeCurrencyCode(currency);
  if (!code) return null;
  if (code === CNY_CURRENCY) return roundCnyAmount(amount);
  const rate = Number(rates?.[code]);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  return roundCnyAmount(amount * rate);
}

export function exchangeRateToCny(currency: string | null | undefined, rates: Record<string, number> | null | undefined): number | null {
  const code = normalizeCurrencyCode(currency);
  if (!code || code === CNY_CURRENCY) return null;
  const rate = Number(rates?.[code]);
  return Number.isFinite(rate) && rate > 0 ? roundExchangeRate(rate) : null;
}

export function onlineRateBookFromPayload(payload: unknown): {
  ok: true;
  rates: Record<string, number>;
  sourceUpdatedAt: string | null;
} | { ok: false; error: string } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: '在线汇率服务返回格式不正确' };
  }
  const record = payload as Record<string, unknown>;
  if (String(record.result || '').toLowerCase() !== 'success') {
    return { ok: false, error: '在线汇率服务本次更新失败，请不要使用旧值覆盖' };
  }
  if (normalizeCurrencyCode(record.base_code) !== CNY_CURRENCY) {
    return { ok: false, error: '在线汇率服务的基础币种不是人民币，已拒绝写入' };
  }
  const perCny = record.rates && typeof record.rates === 'object' && !Array.isArray(record.rates)
    ? record.rates as Record<string, unknown>
    : {};
  const rates: Record<string, number> = {};
  const missing: string[] = [];
  for (const definition of SUPPORTED_FX_CURRENCIES) {
    const foreignPerCny = Number(perCny[definition.code]);
    if (!Number.isFinite(foreignPerCny) || foreignPerCny <= 0) {
      missing.push(definition.code);
      continue;
    }
    const cnyPerUnit = roundExchangeRate(1 / foreignPerCny);
    if (!Number.isFinite(cnyPerUnit) || cnyPerUnit <= 0) {
      return { ok: false, error: `在线汇率 ${definition.code} 的数值无效` };
    }
    rates[definition.code] = cnyPerUnit;
  }
  if (missing.length) {
    return { ok: false, error: `在线汇率缺少币种：${missing.join('、')}，本次不覆盖现有汇率` };
  }
  const unix = Number(record.time_last_update_unix);
  const updatedAt = Number.isFinite(unix) && unix > 0
    ? new Date(unix * 1000).toISOString()
    : typeof record.time_last_update_utc === 'string' && Number.isFinite(Date.parse(record.time_last_update_utc))
      ? new Date(record.time_last_update_utc).toISOString()
      : null;
  return { ok: true, rates, sourceUpdatedAt: updatedAt };
}

export function validateManualExchangeRates(input: unknown): {
  ok: true;
  rates: Array<{ currency_code: string; cny_per_unit: number }>;
} | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: '请提交完整的汇率列表' };
  const byCode = new Map<string, number>();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '汇率列表格式不正确' };
    const record = raw as Record<string, unknown>;
    const code = normalizeCurrencyCode(record.currency_code);
    if (!supportedCurrencyDefinition(code)) return { ok: false, error: `不支持币种：${code || '（空）'}` };
    if (byCode.has(code)) return { ok: false, error: `币种重复：${code}` };
    const rate = Number(record.cny_per_unit);
    if (!Number.isFinite(rate) || rate < 0.000001 || rate > 1000000) {
      return { ok: false, error: `${code} 的汇率必须是大于 0 的有效数字` };
    }
    byCode.set(code, roundExchangeRate(rate));
  }
  const missing = SUPPORTED_FX_CURRENCIES.filter(item => !byCode.has(item.code)).map(item => item.code);
  if (missing.length) return { ok: false, error: `缺少币种：${missing.join('、')}` };
  return {
    ok: true,
    rates: SUPPORTED_FX_CURRENCIES.map(item => ({ currency_code: item.code, cny_per_unit: byCode.get(item.code)! })),
  };
}
