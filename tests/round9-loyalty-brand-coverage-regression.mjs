import assert from 'node:assert/strict';
import { travelChannelStatuses } from '../supabase/functions/ai-accounting/travel-channels.ts';
import { mergeTravelChannelSettings } from '../supabase/functions/ai-accounting/travel-channel-settings.ts';
import {
  inferLoyaltyChainFromHotelNames,
  planHotelComparisonChannels,
  runTravelHotelComparison,
} from '../supabase/functions/ai-accounting/travel-comparison.ts';
import { makeMcpServer, routerFetch } from './support/mcp-fake.mjs';

const ALL = ['rollinggo', 'trivago', 'mytour', 'flybest', 'directrate', 'ctrip', 'kiwi', 'viator'];
const env = name => ({
  TRAVEL_PROVIDER: 'rollinggo',
  DIRECTRATE_API_KEY: 'dr_test_key',
}[name]);
const rows = ALL.map(id => ({
  channel_id: id,
  preference_configured: true,
  enabled: id === 'directrate',
  is_default: id === 'directrate',
}));
const makeViews = () => mergeTravelChannelSettings(
  travelChannelStatuses(env),
  rows,
  new Date('2027-01-01T00:00:00Z'),
);
const planInput = (overrides = {}) => ({
  hotelName: '时代广场艾迪逊酒店',
  hotelNameEn: 'The Times Square EDITION New York',
  city: 'New York',
  country: 'US',
  checkIn: '2027-01-11',
  checkOut: '2027-01-14',
  adults: 2,
  rooms: 1,
  children: 0,
  childAges: [],
  currency: 'CNY',
  ...overrides,
});
const planFor = overrides => planHotelComparisonChannels(
  makeViews(),
  planInput(overrides),
  { customerView: false },
).plan;
const selectedIds = plan => plan.selected.map(item => item.view.id).sort();

// Real hotel-name shapes for the brands added to the 2026 Marriott, IHG and
// Hyatt families. These are brand keywords, not a property whitelist.
const examples = {
  marriott: [
    'The Times Square EDITION New York',
    '时代广场艾迪逊酒店',
    'W New York - Times Square',
    '上海外滩W酒店',
    'AC Hotel New York Times Square',
    'AC酒店',
    'StudioRes Charlotte Airport',
    'Moxy NYC Times Square',
    'Aloft Guangzhou University Park',
    '雅乐轩酒店',
    'Element New York Times Square West',
    'Delta Hotels by Marriott New York Manhattan Times Square',
    'Courtyard New York Manhattan/Times Square',
    'Renaissance New York Times Square Hotel',
    'Gaylord Opryland Resort & Convention Center',
    '盖洛德国家度假会议中心酒店',
    'SpringHill Suites New York Manhattan/Times Square South',
    '春丘套房酒店',
    'Fairfield Inn & Suites New York Manhattan/Times Square South',
    'Residence Inn New York Manhattan/Times Square',
    'TownePlace Suites New York Manhattan/Times Square West',
    'ITC Grand Chola, a Luxury Collection Hotel',
    'Four Points Flex by Sheraton Guangzhou',
    'Protea Hotel Johannesburg',
    'City Express Plus Cancun',
    'ARIA Resort & Casino, MGM Collection',
    'Postcard Cabins Talladega Valley',
    'Trailborn Hotel',
  ],
  ihg: [
    'Atwell Suites Miami Airport',
    '筑格酒店',
    'Iberostar Waves Cancun',
    '伊贝罗斯塔海滨度假村',
    'Ruby Molly Hotel & Bar',
    '瑰宝酒店',
    'Ruby酒店',
    'Hualuxe Xi\'an',
    '华邑酒店',
    'EVEN Hotel Guangzhou Tianhe',
    'avid hotel Nashville',
    'Garner Hotel Nashville',
    '佳阁酒店',
    'Regent Shanghai on the Bund',
    'The Regent Shanghai',
    'Noted Collection by IHG',
    'Holiday Inn Club Vacations',
    'Candlewood Suites',
    '烛木套房酒店',
    'Staybridge Suites',
    '驻桥套房酒店',
    'Six Senses',
    'voco',
  ],
  hyatt: [
    'Hyatt Studios Dallas',
    'Hyatt Select',
    'Hyatt Vivid Riviera Maya',
    'Hyatt Vacation Club',
    'Caption by Hyatt',
    'Unscripted by Hyatt',
    'Destination by Hyatt',
    'Hyatt Ziva Cancun',
    'Ziva Cancun',
    'Zilara Rose Hall',
    'Thompson Central Park New York',
    '纽约Thompson中央公园酒店',
    '桐森酒店',
    'Dream Midtown',
    'Dreams Playa Mujeres',
    'The Standard, High Line',
    'The StandardX, Bangkok',
    'Bunkhouse Hotel',
    'me and all hotel Dusseldorf',
    'JdV by Hyatt',
    'Joie de Vivre Hotel',
    'The Driskill, The Unbound Collection',
    'Breathless Riviera Cancun',
    'Secrets St. James Montego Bay',
    'Zoëtry Paraiso de la Bonita',
    'Zoetry Agua Punta Cana',
    'AluaSoul Mallorca',
    'AluaSun Far Menorca',
    'Alua Hotels & Resorts',
    'Sunscape Curacao',
    'Impression Moxche by Secrets',
    'Impression Isla Mujeres',
    '逸扉酒店',
    '柏悦酒店',
  ],
};

for (const [chain, names] of Object.entries(examples)) {
  for (const name of names) {
    assert.equal(
      inferLoyaltyChainFromHotelNames([name]),
      chain,
      `${name} should infer ${chain}`,
    );
  }
}

// Independent hotels, street-name false positives and city names in Gaylord,
// Michigan must not trigger a paid points lookup.
for (const name of [
  'Rosewood Guangzhou',
  'The Peninsula New York',
  'Four Seasons Hotel Guangzhou',
  'Mandarin Oriental',
  'Aman Tokyo',
  'Banyan Tree',
  'The Courtyard Hotel',
  'Regent Street Hotel',
  'Ruby Street Hotel',
  'Hotel Ruby',
  '盖洛德品质酒店',
]) {
  assert.equal(inferLoyaltyChainFromHotelNames([name]), '', `${name} must stay unknown`);
}
assert.equal(
  inferLoyaltyChainFromHotelNames(['The Times Square EDITION', 'Park Hyatt New York']),
  '',
  'conflicting brand families must not pick a group',
);

// The Times Square EDITION used to be skipped as missing_points_chain. With
// Directrate enabled/default and channels:["all"], the inferred Marriott
// chain must now select the points channel without any saved hotel profile.
{
  const plan = planFor({ channels: ['all'] });
  assert.deepEqual(selectedIds(plan), ['directrate']);
  assert.equal(
    plan.selected.find(item => item.view.id === 'directrate').selection,
    'all_eligible',
  );
  assert.equal(
    plan.skipped.some(item => item.channel_id === 'directrate' && item.reason_code === 'missing_points_chain'),
    false,
  );

  const chineseOnly = planFor({
    hotelName: '时代广场艾迪逊酒店',
    hotelNameEn: undefined,
    channels: ['all'],
  });
  assert.deepEqual(selectedIds(chineseOnly), ['directrate']);

  const unknown = planFor({
    hotelName: 'Rosewood Guangzhou',
    hotelNameEn: 'Rosewood Guangzhou',
    city: 'Guangzhou',
    channels: ['all'],
  });
  assert.equal(selectedIds(unknown).includes('directrate'), false);
  assert.equal(
    unknown.skipped.find(item => item.channel_id === 'directrate').reason_code,
    'missing_points_chain',
  );
}

// End-to-end: no request chain, no saved profile, no saved Directrate code.
// Both Directrate MCP tools must receive chain=marriott, resolved from the
// hotel brand, and the points offer must be returned.
{
  const server = makeMcpServer({
    url: 'https://api.directrate.dev/mcp',
    requiredHeaders: { 'x-api-key': 'dr_test_key' },
    handlers: {
      hotels: args => {
        assert.equal(args.chain, 'marriott');
        assert.match(String(args.q || ''), /Times Square EDITION/i);
        return {
          homes: [],
          hotels: [{ code: 'NYCED', name: 'The Times Square EDITION', city: 'New York' }],
        };
      },
      award: args => {
        assert.equal(args.chain, 'marriott');
        assert.equal(args.hotel_code, 'NYCED');
        assert.equal(args.checkin, '2027-01-11');
        assert.equal(args.los, 3);
        return {
          chain: 'marriott',
          hotel: { code: 'NYCED', name: 'The Times Square EDITION', brand: 'EDITION', currency: 'USD' },
          status: 'available',
          award_rates: [{
            room_code: 'DLX',
            room_name: 'Deluxe Room',
            rate_name: 'Free Night',
            award_type: 'standard',
            points_per_night: 56000,
            points_total: 168000,
            cash_copay: 0,
            taxes_fees: null,
            currency: 'USD',
            rooms_left: 2,
          }],
          cash_comparison: {
            lowest_cash: 1005.65,
            lowest_cash_after_tax: 3016.96,
            member_rate: 1005.65,
            currency: 'USD',
            fx_to_usd: 1,
          },
          cpp: 1.02,
          lowest_points: 56000,
          credits_charged: 1,
        };
      },
    },
  });

  const result = await runTravelHotelComparison(planInput({ channels: ['all'] }), {
    env,
    fetchImpl: routerFetch([server]),
    settingsReady: true,
    rows,
    confirmedHotelProfiles: [],
  });

  assert.equal(result.query.directrate_chain, 'marriott');
  assert.equal(result.query.directrate_hotel_code, 'NYCED');
  assert.ok(result.planning.selected.some(item => item.channel_id === 'directrate'));
  assert.ok(server.calls.some(call => call.name === 'hotels' && call.args?.chain === 'marriott'));
  assert.ok(server.calls.some(call => call.name === 'award' && call.args?.chain === 'marriott'));
  const row = result.rows.find(item => item.channel_id === 'directrate');
  assert.ok(row, 'points row should be returned');
  assert.equal(row.status, 'ok');
  assert.equal(row.offers[0].price_kind, 'points');
  assert.equal(row.offers[0].points_per_night, 56000);
}

console.log('Loyalty brand coverage regression passed: Marriott/IHG/Hyatt brands, EDITION planning, and inferred Directrate chain all work');
