-- System-wide CNY exchange-rate settings for travel quote conversion.
--
-- Rates are stored as CNY per one unit of foreign currency:
--   1 USD = currency_exchange_rates.cny_per_unit CNY
-- Quotes remain in the supplier's original currency; the CNY amount is an
-- additional reference calculated with these administrator-managed rates.

create table if not exists public.currency_exchange_rates (
  currency_code text primary key check (currency_code ~ '^[A-Z]{3}$' and currency_code <> 'CNY'),
  currency_name text not null,
  cny_per_unit numeric(20, 8) not null check (cny_per_unit > 0),
  source text not null default 'manual' check (source in ('seed', 'manual', 'online')),
  source_updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.currency_exchange_rates_set_updated_at()
returns trigger language plpgsql security invoker set search_path = public
as $$ begin new.updated_at = now(); return new; end; $$;

drop trigger if exists currency_exchange_rates_set_updated_at on public.currency_exchange_rates;
create trigger currency_exchange_rates_set_updated_at
before update on public.currency_exchange_rates
for each row execute function public.currency_exchange_rates_set_updated_at();

alter table public.currency_exchange_rates enable row level security;

drop policy if exists currency_exchange_rates_admin on public.currency_exchange_rates;
create policy currency_exchange_rates_admin on public.currency_exchange_rates
for all to authenticated
using (public.is_current_user_admin())
with check (public.is_current_user_admin());

revoke all on public.currency_exchange_rates from anon;
grant select, insert, update, delete on public.currency_exchange_rates to authenticated;

-- Initial snapshot: open.er-api.com/v6/latest/CNY, provider update time
-- 2027-01-01T00:02:31Z. The "一键更新" action in Settings replaces these with
-- fresh online values. Re-running this migration never overwrites existing
-- manual or online rates.
insert into public.currency_exchange_rates
  (currency_code, currency_name, cny_per_unit, source, source_updated_at)
values
  ('USD', '美元', 6.67628051, 'seed', '2027-01-01T00:02:31Z'),
  ('JPY', '日元', 0.04100493, 'seed', '2027-01-01T00:02:31Z'),
  ('EUR', '欧元', 7.05268355, 'seed', '2027-01-01T00:02:31Z'),
  ('GBP', '英镑', 8.46811754, 'seed', '2027-01-01T00:02:31Z'),
  ('HKD', '港币', 0.85121524, 'seed', '2027-01-01T00:02:31Z'),
  ('SGD', '新加坡元', 5.12213737, 'seed', '2027-01-01T00:02:31Z'),
  ('AUD', '澳大利亚元', 4.31950516, 'seed', '2027-01-01T00:02:31Z'),
  ('CAD', '加拿大元', 4.62184097, 'seed', '2027-01-01T00:02:31Z'),
  ('CHF', '瑞士法郎', 7.64648759, 'seed', '2027-01-01T00:02:31Z'),
  ('THB', '泰铢', 0.19627478, 'seed', '2027-01-01T00:02:31Z'),
  ('KRW', '韩元', 0.00500300, 'seed', '2027-01-01T00:02:31Z'),
  ('MYR', '马来西亚林吉特', 1.60479899, 'seed', '2027-01-01T00:02:31Z'),
  ('TWD', '新台币', 0.20120000, 'seed', '2027-01-01T00:02:31Z'),
  ('NZD', '新西兰元', 3.54945995, 'seed', '2027-01-01T00:02:31Z'),
  ('MOP', '澳门元', 0.82642647, 'seed', '2027-01-01T00:02:31Z'),
  ('AED', '阿联酋迪拉姆', 1.81791739, 'seed', '2027-01-01T00:02:31Z')
on conflict (currency_code) do nothing;

comment on table public.currency_exchange_rates is
  'Admin-managed CNY per unit of foreign currency for travel quote reference conversion. Base currency is CNY.';

comment on column public.currency_exchange_rates.cny_per_unit is
  'CNY amount equal to one unit of currency_code (for example 1 USD -> 6.67628051 CNY).';
