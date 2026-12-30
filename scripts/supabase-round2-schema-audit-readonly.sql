-- 第二轮 04：只读核对三份未登记迁移的线上定义。
-- 仅在只读会话执行；显式回滚，不写入任何业务表、权限或迁移登记。
-- 结果只包含结构、约束、策略、函数定义和功能开关，不查询旅客/订单明细。

begin read only;
set local statement_timeout = '30s';
set local lock_timeout = '5s';

-- [1] 迁移登记清单。三份本地未登记版本的 effects 即使存在，也不代表登记。
select version, name
from supabase_migrations.schema_migrations
order by version;

-- [2] public.orders 的订单材料扩展字段定义。
select column_name, data_type, udt_name, is_nullable, column_default,
       character_maximum_length, numeric_precision, numeric_scale
from information_schema.columns
where table_schema = 'public'
  and table_name = 'orders'
  and column_name in (
    'channel', 'platform_order_no', 'guest_names', 'guest_count', 'meal_plan',
    'check_out_date', 'upstream_name', 'payment_deadline', 'cancel_policy', 'free_cancel_until'
  )
order by ordinal_position;

-- [3] 订单字段相关约束。
select con.conname, con.contype, pg_get_constraintdef(con.oid) as definition
from pg_constraint con
join pg_class rel on rel.oid = con.conrelid
join pg_namespace ns on ns.oid = rel.relnamespace
where ns.nspname = 'public'
  and rel.relname = 'orders'
  and (con.conname like 'orders_%channel%' or con.conname like 'orders_%cancel_policy%')
order by con.conname;

-- [4] 索引定义与条件。
select schemaname, tablename, indexname, indexdef
from pg_indexes
where schemaname = 'public'
  and indexname in (
    'orders_user_platform_order_no_unique_idx',
    'orders_user_payment_deadline_idx',
    'order_attachments_order_idx'
  )
order by indexname;

-- [5] 附件表是否存在及其列定义。
select table_name, column_name, data_type, is_nullable, column_default,
       character_maximum_length, numeric_precision, numeric_scale
from information_schema.columns
where table_schema = 'public'
  and table_name = 'order_attachments'
order by ordinal_position;

select con.conname, con.contype, pg_get_constraintdef(con.oid) as definition
from pg_constraint con
join pg_class rel on rel.oid = con.conrelid
join pg_namespace ns on ns.oid = rel.relnamespace
where ns.nspname = 'public' and rel.relname = 'order_attachments'
order by con.conname;

-- [6] 六条附件相关策略（公开表 3 条 + storage.objects 3 条）。
select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where (schemaname = 'public' and tablename = 'order_attachments')
   or (schemaname = 'storage' and tablename = 'objects' and policyname like 'order_attachments%')
order by schemaname, tablename, policyname;

-- [7] 附件桶是否私有。
select id, name, public
from storage.buckets
where id = 'order-attachments';

-- [8] 批量替换函数的完整定义、安全属性和授权。
select pg_get_functiondef('public.confirm_assistant_batch_replace(uuid)'::regprocedure) as function_definition;
select p.proname,
       p.prosecdef,
       p.proconfig,
       p.proacl,
       pg_get_userbyid(p.proowner) as owner_name
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('confirm_assistant_batch_replace', 'has_feature');

-- [9] travel.raw_price 功能目录记录。默认值之外仍需核对实际授权与报价展示。
select feature_key, label, description, default_enabled, sort_order
from public.feature_catalog
where feature_key in ('travel.raw_price', 'ai.use', 'ledger.view', 'orders.edit');

-- [10] 三份未登记版本是否出现在登记表中（0 表示未登记）。
select version,
       exists (
         select 1 from supabase_migrations.schema_migrations m where m.version = v.version
       ) as registered
from (values
  ('20261113090000'),
  ('20261114110000'),
  ('20261229130000')
) as v(version)
order by version;

rollback;
