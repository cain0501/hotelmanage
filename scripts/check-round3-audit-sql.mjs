import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sql = await readFile(resolve(root, 'scripts/supabase-round3-performance-audit-readonly.sql'), 'utf8');
assert.match(sql, /begin read only;/i, 'the performance audit must run in a read-only transaction');
assert.match(sql, /rollback;/i, 'the performance audit must explicitly roll back');
assert.doesNotMatch(sql, /^\s*(insert|update|delete|grant|revoke|create|alter|drop)\b/im, 'the performance audit must not contain write statements');

const db = new PGlite();
try {
  await db.exec(sql);
  console.log('Round 3 read-only performance audit SQL executed on empty PGlite schema');
} finally {
  await db.close();
}
