-- 第二轮 05：权限矩阵评审用只读清单。
-- 只读事务，显式回滚；不修改账号、角色、功能开关或策略。

begin read only;
set local statement_timeout = '30s';
set local lock_timeout = '5s';

-- [1] 当前功能目录。
select feature_key, label, description, default_enabled, sort_order
from public.feature_catalog
order by sort_order, feature_key;

-- [2] 当前账号角色与已启用功能（只输出用户 ID，不抄录员工邮箱）。
select p.user_id, p.role, p.account_status,
       coalesce(
         array_agg(ufp.feature_key order by ufp.feature_key)
           filter (where ufp.enabled),
         array[]::text[]
       ) as enabled_features
from public.profiles p
left join public.user_feature_permissions ufp on ufp.user_id = p.user_id
group by p.user_id, p.role, p.account_status
order by p.role, p.account_status, p.user_id;

-- [3] 目标权限矩阵会影响到的现有账号数量。
with current_users as (
  select p.user_id,
         (p.role = 'admin') as is_admin,
         coalesce(
           (select array_agg(distinct u.feature_key)
              from public.user_feature_permissions u
             where u.user_id = p.user_id and u.enabled),
           array[]::text[]
         ) as features
  from public.profiles p
  where p.account_status = 'approved'
)
select
  count(*) filter (where is_admin or 'orders.edit' = any(features)) as order_editors,
  count(*) filter (where (is_admin or 'orders.edit' = any(features)) and not (is_admin or 'ledger.record' = any(features))) as order_editors_without_record,
  count(*) filter (where (is_admin or 'ledger.view' = any(features)) and not (is_admin or 'ledger.record' = any(features))) as ledger_viewers_without_record,
  count(*) filter (where (is_admin or 'ai.use' = any(features)) and not (is_admin or 'orders.edit' = any(features))) as ai_users_without_order_edit,
  count(*) filter (where is_admin or 'orders.import' = any(features)) as importers,
  count(*) filter (where is_admin or 'orders.delete' = any(features)) as order_deleters
from current_users;

-- [4] 当前受影响的 RLS 策略。
select schemaname, tablename, policyname, cmd, roles, qual, with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('orders', 'ledger_transactions', 'import_batches', 'other_income', 'order_intake_drafts')
order by tablename, policyname;

-- [5] AI 批量确认函数的当前授权和搜索路径。
select p.proname, p.prosecdef, p.proconfig, p.proacl,
       pg_get_userbyid(p.proowner) as owner_name
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname = 'confirm_assistant_batch_replace';

-- [6] 尚未确认的 AI 批量修改任务，仅统计，不导出内容。
select action_type, status, count(*) as pending_or_active_count
from public.assistant_pending_actions
where status = 'pending'
group by action_type, status
order by action_type, status;

rollback;
