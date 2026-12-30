-- 在目标项目的只读会话中整体执行。只返回结构信息及一个权限项的默认值。
-- 不存在或不可见的对象可能显示为缺失。结果不代表实际账号权限。
begin read only;
set local statement_timeout = '10s';
with expected(tbl, col) as (
  values ('orders','import_batch_id'), ('orders','source_row'),
         ('ledger_transactions','import_key'), ('ledger_transactions','transaction_key'),
         ('import_batches','file_fingerprint'), ('import_batches','status'),
         ('order_intake_drafts','applied_field_changes'),
         ('order_intake_drafts','applied_changed_fields'),
         ('feature_catalog','feature_key'), ('feature_catalog','default_enabled')
), checks as (
  select 'column' as category, e.tbl || '.' || e.col as item,
         coalesce(c.data_type, 'missing or not visible') as result
  from expected e left join information_schema.columns c
    on c.table_schema='public' and c.table_name=e.tbl and c.column_name=e.col
  union all
  select 'rls', t.relname::text, t.relrowsecurity::text
  from pg_catalog.pg_class t
  where t.relnamespace='public'::regnamespace
    and t.relname in (select tbl from expected union select 'other_income')
  union all
  select 'index', i.relname::text,
         concat('unique=', x.indisunique, ', valid=', x.indisvalid)
  from pg_catalog.pg_index x join pg_catalog.pg_class i on i.oid=x.indexrelid
  where x.indrelid=to_regclass('public.ledger_transactions')
  union all
  select 'migration_history', 'supabase_migrations.schema_migrations',
         (exists (select 1 from pg_catalog.pg_class c
                  join pg_catalog.pg_namespace n on n.oid=c.relnamespace
                  where n.nspname='supabase_migrations' and c.relname='schema_migrations'))::text
)
select * from checks order by category, item;
rollback;

-- 单独执行以下查询，前提是上面两个 feature_catalog 字段可见且有读取权限。
-- select count(*) as matching_rows, bool_or(default_enabled) as raw_price_default
-- from public.feature_catalog where feature_key = 'travel.raw_price';
