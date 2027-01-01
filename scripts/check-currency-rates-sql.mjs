import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sql = await readFile(resolve(root, 'supabase/migrations/20270101133000_currency_exchange_rates.sql'), 'utf8');
const db = new PGlite();
try {
  await db.exec('create schema if not exists auth;');
  await db.exec('create table if not exists auth.users (id uuid primary key);');
  await db.exec('create role anon;');
  await db.exec('create role authenticated;');
  await db.exec("create or replace function public.is_current_user_admin() returns boolean language sql stable as $$ select false $$;");
  await db.exec(sql);

  const seeded = await db.query('select currency_code, cny_per_unit, source, source_updated_at from public.currency_exchange_rates order by currency_code');
  assert.equal(seeded.rows.length, 16);
  const usd = seeded.rows.find(row => row.currency_code === 'USD');
  assert.equal(Number(usd.cny_per_unit), 6.67628051);
  assert.equal(usd.source, 'seed');
  assert.equal(new Date(usd.source_updated_at).toISOString(), '2027-01-01T00:02:31.000Z');
  assert.equal(seeded.rows.some(row => row.currency_code === 'CNY'), false, 'CNY is the base and is not stored as a foreign-currency row');

  await assert.rejects(
    () => db.exec("insert into public.currency_exchange_rates (currency_code, currency_name, cny_per_unit) values ('USD', '美元', 1)"),
    /duplicate key|unique/i,
    'currency code must be the primary key',
  );
  await assert.rejects(
    () => db.exec("insert into public.currency_exchange_rates (currency_code, currency_name, cny_per_unit) values ('ZZZ', '测试', -1)"),
    /check constraint/i,
    'rates must remain positive',
  );
  await assert.rejects(
    () => db.exec("insert into public.currency_exchange_rates (currency_code, currency_name, cny_per_unit) values ('cny', '人民币', 1)"),
    /check constraint/i,
    'CNY must not be inserted as a foreign rate',
  );

  const policy = await db.query("select policyname from pg_policies where tablename = 'currency_exchange_rates'");
  assert.equal(policy.rows.some(row => row.policyname === 'currency_exchange_rates_admin'), true);

  await db.exec("update public.currency_exchange_rates set cny_per_unit = 7.77, source = 'manual', updated_at = '2020-01-01T00:00:00Z' where currency_code = 'USD'");
  const updated = await db.query("select cny_per_unit, updated_at from public.currency_exchange_rates where currency_code = 'USD'");
  assert.equal(Number(updated.rows[0].cny_per_unit), 7.77);
  assert.ok(new Date(updated.rows[0].updated_at).getUTCFullYear() >= 2026, 'update trigger must set updated_at');

  // Rerunning the migration must not overwrite manually updated rates.
  await db.exec(sql);
  const afterRerun = await db.query("select cny_per_unit, source from public.currency_exchange_rates where currency_code = 'USD'");
  assert.equal(Number(afterRerun.rows[0].cny_per_unit), 7.77);
  assert.equal(afterRerun.rows[0].source, 'manual');

  console.log('Currency exchange-rate SQL regression passed: seeded 16 currencies, uniqueness, positivity, CNY exclusion, admin policy, update trigger and idempotent seed');
} finally {
  await db.close();
}
