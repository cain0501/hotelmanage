import {
  runTravelActivityComparison, runTravelFlightComparison, runTravelHotelComparison,
} from '../ai-accounting/travel-comparison.ts';
import type { TravelComparisonContext } from '../ai-accounting/travel-comparison.ts';

const samples: Record<string, string> = {
  rollinggo: '广州瑰丽酒店', liteapi: 'Rosewood Guangzhou', flybest: 'Rosewood Guangzhou',
  trivago: 'Rosewood Guangzhou', skiplagged: 'Bellagio', directrate: 'Grand Hyatt Guangzhou',
  ctrip: '广州瑰丽酒店', kiwi: 'LHR → JFK', viator: 'Paris',
};

export function trialSample(id: string, now: Date) {
  if (!Object.hasOwn(samples, id)) return null;
  const date = (days: number) => new Date(now.getTime() + days * 86400000).toISOString().slice(0, 10);
  const start = date(74), end = date(76);
  const plan = id === 'kiwi' ? start + ' · 单程 1 成人' : id === 'viator' ? start + ' 至 ' + end
    : start + ' 至 ' + end + ' · 1 间 2 成人';
  return { start, end, name: samples[id], label: samples[id] + ' · ' + plan };
}

// Enforce at most one request per tool, including on a stale MCP session.
// Identity discovery and pricing are separate tools. Never persist the override.
export async function runTrial(id: string, sample: NonNullable<ReturnType<typeof trialSample>>, base: TravelComparisonContext) {
  const calls = new Set<string>();
  let commissionMentioned = false;
  let commissionField = false;
  let rateToolCalled = false;
  const once: typeof fetch = async (url, init) => {
    let tool = '';
    if (typeof init?.body === 'string') {
      try {
        const rpc = JSON.parse(init.body);
        if (rpc.method === 'tools/call') tool = String(rpc.params.name);
      } catch { /* OAuth form or non-RPC request */ }
    }
    if (id === 'ctrip') tool = 'wendao';
    if (tool) {
      if (calls.has(tool)) throw new Error('不允许重复试查');
      calls.add(tool);
    }
    const res = await (base.fetchImpl || fetch)(url, init);
    if (id === 'flybest' && tool === 'sabre_hotel_rates_coded') {
      // No raw supplier data is returned to the browser or logged.
      rateToolCalled = true;
      const text = (await res.clone().text()).replaceAll('\\"','"');
      commissionMentioned = /commission|佣金|返佣/i.test(text);
      commissionField = /"\w*commission\w*"\s*:/i.test(text);
    }
    return res;
  };
  const context = { ...base, fetchImpl: once, allowSandboxTest: true,
    rows: [...(base.rows || []), { channel_id:id, preference_configured:true, enabled:true, is_default:false }] };
  const channels = [id];
  const { name, start, end } = sample;
  const currency = (value?: string) => value && /^[A-Z]{3}$/.test(value) ? value : undefined;
  const numeric = (value?: number) => Number.isFinite(value) ? value : undefined;
  if (id === 'kiwi') {
    const [row] = (await runTravelFlightComparison({ origin:'LHR', destination:'JFK', departureDate:start,
      adults:1, currency:'USD', channels, limit:2 }, context)).rows;
    return { status:row.status, offers:row.itineraries.map(o => ({ total:numeric(o.price), currency:currency(o.currency) })) };
  }
  if (id === 'viator') {
    const [row] = (await runTravelActivityComparison({ searchTerm:name, startDate:start, endDate:end,
      currency:'USD', channels, limit:2 }, context)).rows;
    return { status:row.status, offers:row.experiences.map(o => ({ from:numeric(o.from_price), currency:currency(o.currency) })) };
  }
  const vegas = id === 'skiplagged';
  const [row] = (await runTravelHotelComparison({ hotelName:name, city:vegas ? 'Las Vegas' : 'Guangzhou',
    country:vegas ? 'US' : 'CN', checkIn:start, checkOut:end, adults:2, rooms:1, children:0,
    childAges:[], currency:vegas ? 'USD' : 'CNY', channels,
    ...(id === 'directrate' ? { directrateChain:'hyatt' } : {}) }, context)).rows;
  return { status:row.status, commissionMentioned, commissionField, rateToolCalled,
    errorCode:row.error_code && /^[A-Z_]{2,40}$/.test(row.error_code) ? row.error_code : undefined,
    offers:row.offers.map(o => ({
    currency:currency(o.currency), total:numeric(o.total_price), estimated:o.total_is_estimate === true,
    nightly:numeric(o.price_per_night), points:numeric(o.points_total), nightlyPoints:numeric(o.points_per_night),
    copay:numeric(o.cash_copay), sandbox:o.is_sandbox === true, summary:o.price_kind === 'reference_text',
    ...(id === 'flybest' ? { commission:numeric(o.commission_amount), commissionCurrency:currency(o.commission_currency),
      rate:numeric(o.commission_rate_percent), estimate:numeric(o.commission_estimate),
      estimateRate:numeric(o.commission_estimate_percent), base:numeric(o.commission_pretax_total),
      estimateCurrency:currency(o.commission_estimate_currency) } : {}),
  })) };
}
