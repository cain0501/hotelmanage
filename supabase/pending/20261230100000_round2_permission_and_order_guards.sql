-- ROUND 2 PENDING SQL — 未部署、未写入生产。
-- 目标：
-- 1) 新增登记收付款与退款/财务调整权限，默认关闭，由管理员显式分配；
-- 2) 资金流水只允许通过受控 RPC 写入，读取权限不再放行增删改；
-- 3) 普通订单编辑不能直接修改金额、收付款状态或结算字段；
-- 4) 订单写入增加版本号，供 06 的原子保存 RPC 做并发校验；
-- 5) AI 工作台不能仅凭 ai.use 直接写订单/其它收入，确认时重新检查业务权限；
-- 6) 订单删除暂不开放客户端直接删除，等待服务端一致性删除 RPC。
-- 本文件不授予任何现有员工新权限，也不修改现有数据。

begin;

insert into public.feature_catalog (feature_key, label, description, default_enabled, sort_order) values
  ('ledger.record', '登记收付款', '登记订单收款、供应商付款、平台返佣等资金事实', false, 71),
  ('ledger.adjust', '退款与财务调整', '退款、冲销和金额更正等财务调整（正式调整 RPC 完成前不开放前端写入）', false, 72)
on conflict (feature_key) do update
set label = excluded.label,
    description = excluded.description,
    sort_order = excluded.sort_order;

alter table public.orders add column if not exists version bigint not null default 0;

create table if not exists public.order_save_requests (
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id text not null,
  order_id text not null,
  request_hash text not null,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, request_id)
);
alter table public.order_save_requests enable row level security;
revoke all on table public.order_save_requests from public, anon, authenticated;

create or replace function public.bump_order_version()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.version := coalesce(old.version, 0) + 1;
  return new;
end;
$$;

create or replace function public.assert_order_financial_consistency(p_order public.orders)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_mode text := coalesce(nullif(btrim(p_order.settlement_mode), ''), 'agency_pay');
  v_customer_status text := coalesce(
    nullif(btrim(p_order.customer_payment_status), ''),
    nullif(btrim(p_order.payment_status), ''),
    'unknown'
  );
  v_legacy_status text := coalesce(nullif(btrim(p_order.payment_status), ''), v_customer_status);
  v_supplier_status text := coalesce(nullif(btrim(p_order.supplier_payment_status), ''), 'unknown');
  v_commission_status text := coalesce(nullif(btrim(p_order.commission_status), ''), 'none');
  v_gmv numeric := coalesce(p_order.gmv, 0);
  v_cost numeric := coalesce(p_order.cost, 0);
  v_received numeric := coalesce(p_order.received, 0);
  v_supplier_paid numeric := coalesce(p_order.supplier_paid, 0);
  v_commission_expected numeric := coalesce(p_order.commission_expected, 0);
  v_commission_received numeric := coalesce(p_order.commission_received, 0);
  v_direct_cost numeric := coalesce(p_order.direct_cost, 0);
begin
  if v_mode not in ('agency_pay', 'guest_pay_commission', 'no_funds') then
    raise exception using errcode = '22000', message = '无效的结算模式：' || v_mode;
  end if;
  if v_customer_status not in ('paid', 'partial', 'unpaid', 'refunded', 'not_applicable', 'unknown') then
    raise exception using errcode = '22000', message = '无效的客户收款状态：' || v_customer_status;
  end if;
  if v_legacy_status not in ('paid', 'partial', 'unpaid', 'refunded', 'not_applicable', 'unknown') then
    raise exception using errcode = '22000', message = '无效的旧付款状态字段：' || v_legacy_status;
  end if;
  if v_legacy_status <> v_customer_status then
    raise exception using errcode = '22000', message = '旧付款状态与客户收款状态必须一致';
  end if;
  if v_supplier_status not in ('unknown', 'unpaid', 'partial', 'paid', 'not_required') then
    raise exception using errcode = '22000', message = '无效的供应商付款状态：' || v_supplier_status;
  end if;
  if v_commission_status not in ('pending', 'partial', 'received', 'none') then
    raise exception using errcode = '22000', message = '无效的佣金状态：' || v_commission_status;
  end if;
  if v_gmv < 0 or v_cost < 0 or v_received < 0 or v_supplier_paid < 0
    or v_commission_expected < 0 or v_commission_received < 0 or v_direct_cost < 0 then
    raise exception using errcode = '22000', message = '财务金额不能为负数';
  end if;
  if v_supplier_paid > v_cost then
    raise exception using errcode = '22000', message = '供应商已付金额不能超过成本金额';
  end if;

  if v_mode in ('guest_pay_commission', 'no_funds') then
    if v_customer_status <> 'not_applicable' then
      raise exception using errcode = '22000', message = '当前结算模式的客户收款状态必须为不适用';
    end if;
    if v_received <> 0 then
      raise exception using errcode = '22000', message = '当前结算模式不能填写客户实收金额';
    end if;
    if v_cost <> 0 then
      raise exception using errcode = '22000', message = '当前结算模式的成本金额必须为 0';
    end if;
    if v_supplier_paid <> 0 or v_supplier_status <> 'not_required' then
      raise exception using errcode = '22000', message = '当前结算模式不能登记供应商付款';
    end if;
    if v_mode = 'no_funds' then
      if v_commission_status <> 'none' or v_commission_expected <> 0
        or v_commission_received <> 0 or v_direct_cost <> 0 then
        raise exception using errcode = '22000', message = '无需资金结算模式不能填写返佣或直接费用';
      end if;
    else
      if v_commission_received > v_commission_expected then
        raise exception using errcode = '22000', message = '返佣到账金额不能超过预计返佣，需先核对';
      end if;
      if v_commission_status = 'pending' then
        if v_commission_received <> 0 then
          raise exception using errcode = '22000', message = '待返佣状态不能填写已收佣金';
        end if;
      elsif v_commission_status = 'partial' then
        if not (v_commission_expected > 0 and v_commission_received > 0 and v_commission_received < v_commission_expected) then
          raise exception using errcode = '22000', message = '部分返佣状态要求预计返佣大于 0 且已收佣金大于 0、小于预计返佣';
        end if;
      elsif v_commission_status = 'received' then
        if not (v_commission_expected > 0 and v_commission_received = v_commission_expected) then
          raise exception using errcode = '22000', message = '已返佣状态要求预计返佣大于 0 且已收佣金等于预计返佣';
        end if;
      elsif v_commission_status = 'none' then
        if v_commission_expected <> 0 or v_commission_received <> 0 then
          raise exception using errcode = '22000', message = '无佣金状态不能填写预计返佣或已收佣金';
        end if;
      end if;
    end if;
  else
    if v_supplier_status = 'not_required' and (v_cost <> 0 or v_supplier_paid <> 0) then
      raise exception using errcode = '22000', message = '有供应商成本时不能标记为无需付款';
    end if;
    if v_commission_status <> 'none' or v_commission_expected <> 0
      or v_commission_received <> 0 or v_direct_cost <> 0 then
      raise exception using errcode = '22000', message = '普通或无需资金结算模式不能填写返佣或直接费用';
    end if;
  end if;

  if v_customer_status = 'unpaid' and v_received <> 0 then
    raise exception using errcode = '22000', message = '未收款订单实收金额必须为 0';
  elsif v_customer_status = 'partial' and not (v_received > 0 and v_received < v_gmv) then
    raise exception using errcode = '22000', message = '部分收款订单实收金额必须大于 0 且小于应收金额';
  elsif v_customer_status = 'paid' and v_received <> v_gmv then
    raise exception using errcode = '22000', message = '已收款订单实收金额必须等于应收金额';
  elsif v_customer_status = 'refunded' and (v_received < 0 or v_received > v_gmv) then
    raise exception using errcode = '22000', message = '已退款订单实收金额不能超过应收金额';
  elsif v_customer_status in ('not_applicable', 'unknown') and v_received <> 0 then
    raise exception using errcode = '22000', message = '不适用或待核对的客户收款状态不能填写实收金额';
  end if;

  if v_supplier_status = 'unpaid' and v_supplier_paid <> 0 then
    raise exception using errcode = '22000', message = '未付款订单的供应商已付金额必须为 0';
  elsif v_supplier_status = 'partial' and not (v_supplier_paid > 0 and v_supplier_paid < v_cost) then
    raise exception using errcode = '22000', message = '部分付款的供应商已付金额必须大于 0 且小于成本金额';
  elsif v_supplier_status = 'paid' and v_supplier_paid <> v_cost then
    raise exception using errcode = '22000', message = '已付款的供应商已付金额必须等于成本金额';
  elsif v_supplier_status = 'not_required' and v_supplier_paid <> 0 then
    raise exception using errcode = '22000', message = '无需付款时供应商已付金额必须为 0';
  elsif v_supplier_status = 'unknown' and v_supplier_paid <> 0 then
    raise exception using errcode = '22000', message = '待核对的供应商付款状态不能填写已付金额';
  end if;
end;
$$;

create or replace function public.guard_order_financial_writes()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  write_context text;
begin
  write_context := coalesce(
    nullif(current_setting('app.finance_write', true), ''),
    nullif(current_setting('app.import_write', true), '')
  );

  if tg_op = 'INSERT' then
    if write_context is null then
      raise exception using errcode = '42501', message = '订单必须通过原子财务 RPC 创建或导入';
    end if;
    if (new.import_batch_id is not null or new.source_row is not null)
      and coalesce(current_setting('app.import_write', true), '') = '' then
      raise exception using errcode = '42501', message = '导入批次关联只能通过导入事务 RPC 写入';
    end if;
    perform public.assert_order_financial_consistency(new);
    return new;
  end if;

  if new.import_batch_id is distinct from old.import_batch_id
    or new.source_row is distinct from old.source_row then
    if coalesce(current_setting('app.import_write', true), '') = '' then
      raise exception using errcode = '42501', message = '导入批次关联只能通过导入事务 RPC 修改';
    end if;
  end if;

  if new.gmv is distinct from old.gmv
    or new.cost is distinct from old.cost
    or new.received is distinct from old.received
    or new.payment_status is distinct from old.payment_status
    or new.customer_payment_status is distinct from old.customer_payment_status
    or new.supplier_paid is distinct from old.supplier_paid
    or new.supplier_payment_status is distinct from old.supplier_payment_status
    or new.settlement_mode is distinct from old.settlement_mode
    or new.commission_expected is distinct from old.commission_expected
    or new.commission_received is distinct from old.commission_received
    or new.commission_status is distinct from old.commission_status
    or new.commission_received_date is distinct from old.commission_received_date
    or new.direct_cost is distinct from old.direct_cost
    or new.profit_override is distinct from old.profit_override then
    if write_context is null then
      raise exception using errcode = '42501', message = '金额、收付款状态与结算字段必须通过原子财务 RPC 修改';
    end if;
    if coalesce(new.received, 0) < coalesce(old.received, 0)
      or coalesce(new.supplier_paid, 0) < coalesce(old.supplier_paid, 0)
      or coalesce(new.commission_received, 0) < coalesce(old.commission_received, 0)
      or coalesce(new.direct_cost, 0) < coalesce(old.direct_cost, 0) then
      raise exception using errcode = '22000', message = '普通订单编辑不得减少已登记的收付款事实；财务更正、退款或冲销须使用专门 RPC';
    end if;
    -- 仅当有效财务字段变化时校验；历史异常订单仍可非财务字段维护。
    if new.gmv is distinct from old.gmv
      or new.cost is distinct from old.cost
      or new.received is distinct from old.received
      or new.customer_payment_status is distinct from old.customer_payment_status
      or new.supplier_paid is distinct from old.supplier_paid
      or new.supplier_payment_status is distinct from old.supplier_payment_status
      or new.settlement_mode is distinct from old.settlement_mode
      or new.commission_expected is distinct from old.commission_expected
      or new.commission_received is distinct from old.commission_received
      or new.commission_status is distinct from old.commission_status
      or new.direct_cost is distinct from old.direct_cost then
      perform public.assert_order_financial_consistency(new);
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists orders_bump_version on public.orders;
create trigger orders_bump_version
  before update on public.orders
  for each row execute function public.bump_order_version();

drop trigger if exists orders_guard_financial_writes on public.orders;
create trigger orders_guard_financial_writes
  before insert or update on public.orders
  for each row execute function public.guard_order_financial_writes();

-- 订单读写：AI 权限只保留查询，不再直接新增/修改订单；非资金字段仍由 orders.edit 管理。
alter table public.orders enable row level security;
drop policy if exists orders_insert_own on public.orders;
drop policy if exists orders_update_own on public.orders;
drop policy if exists orders_delete_own on public.orders;
create policy orders_insert_own on public.orders
  for insert to authenticated
  with check (user_id = auth.uid() and public.has_feature('orders.edit'));
create policy orders_update_own on public.orders
  for update to authenticated
  using (user_id = auth.uid() and public.has_feature('orders.edit'))
  with check (user_id = auth.uid() and public.has_feature('orders.edit'));

-- 资金流水只保留本人只读策略，客户端直接 INSERT/UPDATE/DELETE 全部撤销；
-- 写入统一走 05/06 的 security definer RPC。
drop policy if exists ledger_transactions_insert_own on public.ledger_transactions;
drop policy if exists ledger_transactions_update_own on public.ledger_transactions;
drop policy if exists ledger_transactions_delete_own on public.ledger_transactions;

-- 导入批次客户端只读；建批次、写订单/流水、撤回均由 07 的 RPC 完成。
drop policy if exists import_batches_insert_own on public.import_batches;
drop policy if exists import_batches_update_own on public.import_batches;

-- 其它收入也不允许仅凭 AI 权限直接写入；AI 只能生成草稿，保存仍需其它收入管理权限。
drop policy if exists other_income_insert_own on public.other_income;
drop policy if exists other_income_update_own on public.other_income;
create policy other_income_insert_own on public.other_income
  for insert to authenticated
  with check (user_id = auth.uid() and public.has_feature('other_income.manage'));
create policy other_income_update_own on public.other_income
  for update to authenticated
  using (user_id = auth.uid() and public.has_feature('other_income.manage'))
  with check (user_id = auth.uid() and public.has_feature('other_income.manage'));

-- AI 批量确认必须重新检查 AI 与订单编辑权限。该函数只更新白名单内的非资金字段。
create or replace function public.confirm_assistant_batch_replace(p_action_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  action_row public.assistant_pending_actions%rowtype;
  target_field text;
  from_value text;
  to_value text;
  affected_ids text[];
  expected_count integer;
  matched_count integer;
  updated_count integer;
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'Not authenticated';
  end if;
  if not public.has_feature('ai.use') or not public.has_feature('orders.edit') then
    raise exception using errcode = '42501', message = 'Missing AI or order edit permission';
  end if;

  select * into action_row
  from public.assistant_pending_actions
  where id = p_action_id and user_id = auth.uid()
  for update;

  if not found then
    raise exception using errcode = '42501', message = 'Pending action not found';
  end if;

  if action_row.status = 'confirmed' then
    return jsonb_build_object('status', 'already_confirmed', 'updated_count', 0);
  end if;
  if action_row.status <> 'pending' then
    raise exception 'Pending action is not executable: %', action_row.status;
  end if;
  if action_row.expires_at is not null and action_row.expires_at <= now() then
    update public.assistant_pending_actions set status = 'expired' where id = action_row.id;
    raise exception 'Pending action has expired';
  end if;
  if action_row.action_type <> 'batch_replace' then
    raise exception 'Unsupported action type: %', action_row.action_type;
  end if;

  target_field := action_row.preview ->> 'target';
  from_value := trim(coalesce(action_row.preview ->> 'from_value', ''));
  to_value := trim(coalesce(action_row.preview ->> 'to_value', ''));

  if target_field not in ('channel', 'supplier', 'product', 'location', 'booker', 'customer', 'payment_platform', 'confirmation', 'status') then
    raise exception 'Unsupported target field: %', target_field;
  end if;
  if to_value = '' or from_value = '' or (from_value = '__ANY__' and target_field <> 'channel') then
    raise exception 'Pending action is missing a valid source or target value';
  end if;

  select coalesce(array_agg(value), '{}'::text[])
    into affected_ids
  from jsonb_array_elements_text(coalesce(action_row.affected_record_ids, '[]'::jsonb));
  expected_count := coalesce(cardinality(affected_ids), 0);
  if expected_count = 0 then
    raise exception 'Pending action has no affected orders';
  end if;

  select count(*)::integer into matched_count
  from public.orders o
  where o.user_id = auth.uid()
    and o.id = any(affected_ids)
    and (
      (from_value = '__ANY__' and target_field = 'channel')
      or lower(trim(coalesce(case target_field
        when 'channel' then o.channel
        when 'supplier' then o.supplier
        when 'product' then o.product
        when 'location' then o.location
        when 'booker' then o.booker
        when 'customer' then o.customer
        when 'payment_platform' then o.payment_platform
        when 'confirmation' then o.confirmation
        when 'status' then o.status
      end, ''))) = lower(from_value)
    );

  if matched_count <> expected_count then
    raise exception 'Orders changed before confirmation; generate a new preview';
  end if;

  if target_field = 'channel' then
    update public.orders set channel = to_value where user_id = auth.uid() and id = any(affected_ids);
  elsif target_field = 'supplier' then
    update public.orders set supplier = to_value where user_id = auth.uid() and id = any(affected_ids);
  elsif target_field = 'product' then
    update public.orders set product = to_value where user_id = auth.uid() and id = any(affected_ids);
  elsif target_field = 'location' then
    update public.orders set location = to_value where user_id = auth.uid() and id = any(affected_ids);
  elsif target_field = 'booker' then
    update public.orders set booker = to_value where user_id = auth.uid() and id = any(affected_ids);
  elsif target_field = 'customer' then
    update public.orders set customer = to_value where user_id = auth.uid() and id = any(affected_ids);
  elsif target_field = 'payment_platform' then
    update public.orders set payment_platform = to_value where user_id = auth.uid() and id = any(affected_ids);
  elsif target_field = 'confirmation' then
    update public.orders set confirmation = to_value where user_id = auth.uid() and id = any(affected_ids);
  elsif target_field = 'status' then
    update public.orders set status = to_value where user_id = auth.uid() and id = any(affected_ids);
  end if;
  get diagnostics updated_count = row_count;

  update public.assistant_pending_actions
    set status = 'confirmed', confirmed_by = auth.uid(), confirmed_at = now()
    where id = action_row.id;
  if action_row.run_id is not null then
    update public.assistant_runs
      set status = 'completed', current_step = 'confirmed', completed_at = now()
      where id = action_row.run_id and user_id = auth.uid();
  end if;

  return jsonb_build_object('status', 'confirmed', 'updated_count', updated_count);
end;
$$;

revoke all on function public.confirm_assistant_batch_replace(uuid) from public, anon;
grant execute on function public.confirm_assistant_batch_replace(uuid) to authenticated;

commit;
