import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migration = await readFile(
  resolve(root, 'supabase/migrations/20261231120000_round8_hotel_intelligence.sql'),
  'utf8',
);
const db = new PGlite();
try {
  // Minimal shape of the already-deployed private hotel_profiles table. The
  // Round 8 migration must be additive and never rewrite existing rows.
  await db.exec(`
    create table public.hotel_profiles (
      user_id uuid not null,
      match_key text not null,
      city text not null,
      hotel_name text not null,
      hotel_name_en text not null default '',
      provider_id text not null default '',
      address text not null default '',
      stars text not null default '',
      aliases text[] not null default '{}',
      updated_at timestamptz not null default now(),
      primary key (user_id, match_key)
    );
    insert into public.hotel_profiles (user_id, match_key, city, hotel_name, provider_id)
    values ('00000000-0000-0000-0000-000000000001', 'existing-rosewood', 'Guangzhou', 'Rosewood Guangzhou', 'rgz-001');
  `);
  await db.exec(migration);

  const columns = await db.query(`
    select column_name, data_type, column_default, is_nullable
    from information_schema.columns
    where table_schema = 'public' and table_name = 'hotel_profiles'
      and column_name in (
        'chain_code','hotel_code','sabre_code','directrate_hotel_code','loyalty_program',
        'points_eligibility','perks_eligibility','eligibility_verified_at','profile_verified_at'
      )
    order by column_name
  `);
  assert.deepEqual(
    columns.rows.map(row => row.column_name).sort(),
    [
      'chain_code', 'directrate_hotel_code', 'eligibility_verified_at', 'hotel_code', 'loyalty_program',
      'perks_eligibility', 'points_eligibility', 'profile_verified_at', 'sabre_code',
    ],
  );

  const existing = await db.query(`
    select provider_id, points_eligibility, perks_eligibility, chain_code, hotel_code
    from public.hotel_profiles where match_key = 'existing-rosewood'
  `);
  assert.equal(existing.rows.length, 1, 'the migration must not delete existing hotel profiles');
  assert.equal(existing.rows[0].provider_id, 'rgz-001');
  assert.equal(existing.rows[0].points_eligibility, 'unknown', 'existing rows default to unknown eligibility');
  assert.equal(existing.rows[0].perks_eligibility, 'unknown');
  assert.equal(existing.rows[0].chain_code, '');

  await db.query(`
    update public.hotel_profiles
    set chain_code = 'MC', hotel_code = '12345', sabre_code = 'MC 12345',
        directrate_hotel_code = 'GZ001', loyalty_program = 'marriott',
        points_eligibility = 'not_applicable', perks_eligibility = 'confirmed',
        eligibility_verified_at = '2026-12-31T10:00:00Z', profile_verified_at = '2026-12-31T10:00:00Z'
    where match_key = 'existing-rosewood'
  `);
  const updated = await db.query(`select * from public.hotel_profiles where match_key = 'existing-rosewood'`);
  assert.equal(updated.rows[0].perks_eligibility, 'confirmed');
  assert.equal(updated.rows[0].points_eligibility, 'not_applicable');
  assert.equal(updated.rows[0].loyalty_program, 'marriott');

  let invalidRejected = false;
  try {
    await db.query(`update public.hotel_profiles set points_eligibility = 'maybe' where match_key = 'existing-rosewood'`);
  } catch {
    invalidRejected = true;
  }
  assert.equal(invalidRejected, true, 'invalid eligibility values must be rejected by the check constraint');

  await db.exec(migration);
  const afterReplay = await db.query(`select provider_id, perks_eligibility from public.hotel_profiles where match_key = 'existing-rosewood'`);
  assert.equal(afterReplay.rows.length, 1);
  assert.equal(afterReplay.rows[0].provider_id, 'rgz-001');
  assert.equal(afterReplay.rows[0].perks_eligibility, 'confirmed', 'replaying the additive migration must not reset verified eligibility');
} finally {
  await db.close();
}

console.log('Round 8 hotel intelligence SQL regression passed: additive columns, unknown defaults, check constraints, existing-row preservation and idempotent replay');
