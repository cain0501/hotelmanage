-- ROUND 2 PENDING SQL — 未部署、未写入生产。
-- 订单 + 资金事实 + 可选 AI 草稿应用状态一次事务提交。
-- 依赖 20261230100000_round2_permission_and_order_guards.sql。

begin;

create unique index if not exists ledger_transactions_transaction_key_unique_idx
  on public.ledger_transactions (user_id, transaction_key)
  where transaction_key is not null and transaction_key <> '';

drop function if exists public.save_order_with_ledger(jsonb, bigint, text, uuid, integer, jsonb);

create or replace function public.save_order_with_ledger(
  p_order jsonb,
  p_expected_version bigint default null,
  p_request_id text default null,
  p_draft_id uuid default null,
  p_draft_field_changes integer default 0,
  p_draft_changed_fields jsonb default '[]'::jsonb,
  p_financial_dates jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_order_id text;
  v_request_id text;
  v_request_hash text;
  v_existing_hash text;
  v_existing_result jsonb;
  v_old public.orders%rowtype;
  v_new public.orders%rowtype;
  v_saved public.orders%rowtype;
  v_exists boolean;
  v_defaults jsonb;
  v_draft_applied boolean := false;
  v_old_received numeric := 0;
  v_old_supplier numeric := 0;
  v_old_commission numeric := 0;
  v_old_direct numeric := 0;
  v_new_received numeric;
  v_new_supplier numeric;
  v_new_commission numeric;
  v_new_direct numeric;
  v_received_delta numeric;
  v_supplier_delta numeric;
  v_commission_delta numeric;
  v_direct_delta numeric;
  v_ledger_changes jsonb := '[]'::jsonb;
  v_change jsonb;
  v_existing_ledger public.ledger_transactions%rowtype;
  v_ledger_inserted integer := 0;
  v_ledger_reused integer := 0;
  v_result jsonb;
begin
  if v_user is null then
    raise exception using errcode = '42501', message = 'Not authenticated';
  end if;
  if p_order is null or jsonb_typeof(p_order) <> 'object' then
    raise exception 'p_order must be a JSON object';
  end if;
  if p_financial_dates is null then
    p_financial_dates := '{}'::jsonb;
  end if;
  if jsonb_typeof(p_financial_dates) <> 'object' then
    raise exception 'p_financial_dates must be a JSON object';
  end if;
  v_order_id := trim(coalesce(p_order->>'id', ''));
  v_request_id := trim(coalesce(p_request_id, ''));
  if v_order_id = '' then
    raise exception 'Order id is required';
  end if;
  if v_request_id = '' or length(v_request_id) > 200 then
    raise exception 'A request id of 1..200 characters is required';
  end if;
  if not public.has_feature('orders.edit') then
    raise exception using errcode = '42501', message = 'Missing orders.edit permission';
  end if;
  if p_draft_id is not null and not public.has_feature('ai.use') then
    raise exception using errcode = '42501', message = 'Missing ai.use permission for draft update';
  end if;
  if coalesce(p_draft_field_changes, 0) < 0 then
    raise exception 'Draft field change count cannot be negative';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_user::text || ':order-save:' || v_request_id));

  v_request_hash := md5(
    p_order::text || '|' || coalesce(p_expected_version::text, '') || '|' ||
    coalesce(p_draft_id::text, '') || '|' || coalesce(p_draft_field_changes, 0)::text || '|' ||
    coalesce(p_draft_changed_fields, '[]'::jsonb)::text || '|' ||
    p_financial_dates::text
  );

  select request_hash, result into v_existing_hash, v_existing_result
  from public.order_save_requests
  where user_id = v_user and request_id = v_request_id;
  if found then
    if v_existing_hash <> v_request_hash then
      raise exception using errcode = '22000', message = '同一请求编号携带了不同内容';
    end if;
    return v_existing_result;
  end if;

  select * into v_old
  from public.orders
  where user_id = v_user and id = v_order_id
  for update;
  v_exists := found;
  if v_exists then
    if p_expected_version is null or v_old.version <> p_expected_version then
      raise exception using errcode = '40001', message = '订单已被其他设备修改，请刷新后重试';
    end if;
  else
    if p_expected_version is not null then
      raise exception using errcode = '40001', message = '订单不存在或已被删除，请刷新后重试';
    end if;
  end if;

  v_defaults := jsonb_build_object(
    'order_code', v_order_id,
    'type', 'hotel', 'customer', '', 'booker', '', 'location', '', 'supplier', '', 'product', '',
    'rooms', 0, 'nights', 0, 'tickets', 0, 'confirmation', '', 'gmv', 0, 'cost', 0, 'received', 0,
    'payment_status', 'paid', 'customer_payment_status', 'paid', 'supplier_paid', 0,
    'supplier_payment_status', 'unknown', 'payment_platform', '', 'settlement_mode', 'agency_pay',
    'guest_payment_to', '', 'commission_platform', '', 'commission_expected', 0, 'commission_received', 0,
    'commission_status', 'none', 'direct_cost', 0, 'commission_received_date', null,
    'guest_names', '', 'meal_plan', '', 'upstream_name', '', 'cancel_policy', 'unknown',
    'invoice_status', 'unissued', 'invoice_company', '', 'status', 'booked', 'issues', '[]'::jsonb
  );
  if v_exists then
    v_new := jsonb_populate_record(v_old, p_order);
    v_new.import_batch_id := v_old.import_batch_id;
    v_new.source_row := v_old.source_row;
    v_new.created_at := v_old.created_at;
  else
    v_new := jsonb_populate_record(null::public.orders, v_defaults || p_order);
    v_new.created_at := now();
    v_new.version := 0;
  end if;
  v_new.id := v_order_id;
  v_new.user_id := v_user;
  v_new.updated_at := now();
  if v_new.order_code is null or btrim(v_new.order_code) = '' then
    v_new.order_code := v_order_id;
  end if;
  if v_new.type is null then
    v_new.type := 'hotel';
  end if;
  if v_new.issues is null then
    v_new.issues := '[]'::jsonb;
  end if;
  v_new.gmv := coalesce(v_new.gmv, 0);
  v_new.cost := coalesce(v_new.cost, 0);
  v_new.received := coalesce(v_new.received, 0);
  v_new.supplier_paid := coalesce(v_new.supplier_paid, 0);
  v_new.commission_expected := coalesce(v_new.commission_expected, 0);
  v_new.commission_received := coalesce(v_new.commission_received, 0);
  v_new.direct_cost := coalesce(v_new.direct_cost, 0);

  v_old_received := case when v_exists then coalesce(v_old.received, 0) else 0 end;
  v_old_supplier := case when v_exists then coalesce(v_old.supplier_paid, 0) else 0 end;
  v_old_commission := case when v_exists then coalesce(v_old.commission_received, 0) else 0 end;
  v_old_direct := case when v_exists then coalesce(v_old.direct_cost, 0) else 0 end;
  v_new_received := coalesce(v_new.received, 0);
  v_new_supplier := coalesce(v_new.supplier_paid, 0);
  v_new_commission := coalesce(v_new.commission_received, 0);
  v_new_direct := coalesce(v_new.direct_cost, 0);

  if v_new_received < 0 or v_new_supplier < 0 or v_new_commission < 0 or v_new_direct < 0 then
    raise exception using errcode = '22000', message = '收付款事实不能为负数';
  end if;
  if v_new_received < v_old_received
    or v_new_supplier < v_old_supplier
    or v_new_commission < v_old_commission
    or v_new_direct < v_old_direct then
    raise exception using errcode = '22000', message = '普通订单保存不能减少已登记的收付款事实；金额更正、退款或冲销须使用专门财务 RPC';
  end if;
  if (v_new_received <> v_old_received
    or v_new_supplier <> v_old_supplier
    or v_new_commission <> v_old_commission
    or v_new_direct <> v_old_direct)
    and not public.has_feature('ledger.record') then
    raise exception using errcode = '42501', message = 'Missing ledger.record permission for payment changes';
  end if;

  perform set_config('app.finance_write', v_request_id, true);

  if v_exists then
    update public.orders set
      order_code = v_new.order_code,
      type = v_new.type,
      customer = v_new.customer,
      booker = v_new.booker,
      order_date = v_new.order_date,
      service_date = v_new.service_date,
      location = v_new.location,
      supplier = v_new.supplier,
      product = v_new.product,
      rooms = v_new.rooms,
      nights = v_new.nights,
      tickets = v_new.tickets,
      confirmation = v_new.confirmation,
      gmv = v_new.gmv,
      cost = v_new.cost,
      received = v_new.received,
      payment_status = v_new.payment_status,
      customer_payment_status = v_new.customer_payment_status,
      supplier_paid = v_new.supplier_paid,
      supplier_payment_status = v_new.supplier_payment_status,
      payment_platform = v_new.payment_platform,
      settlement_mode = v_new.settlement_mode,
      guest_payment_to = v_new.guest_payment_to,
      commission_platform = v_new.commission_platform,
      commission_expected = v_new.commission_expected,
      commission_received = v_new.commission_received,
      commission_status = v_new.commission_status,
      direct_cost = v_new.direct_cost,
      commission_received_date = v_new.commission_received_date,
      channel = v_new.channel,
      platform_order_no = v_new.platform_order_no,
      guest_names = v_new.guest_names,
      guest_count = v_new.guest_count,
      meal_plan = v_new.meal_plan,
      check_out_date = v_new.check_out_date,
      upstream_name = v_new.upstream_name,
      payment_deadline = v_new.payment_deadline,
      cancel_policy = v_new.cancel_policy,
      free_cancel_until = v_new.free_cancel_until,
      invoice_status = v_new.invoice_status,
      invoice_company = v_new.invoice_company,
      profit_override = v_new.profit_override,
      status = v_new.status,
      issues = v_new.issues,
      updated_at = now()
    where user_id = v_user and id = v_order_id
    returning * into v_saved;
  else
    v_new.created_at := now();
    v_new.updated_at := now();
    v_new.version := 0;
    v_new.import_batch_id := null;
    v_new.source_row := null;
    insert into public.orders select v_new.* returning * into v_saved;
  end if;

  v_received_delta := coalesce(v_saved.received, 0) - v_old_received;
  v_supplier_delta := coalesce(v_saved.supplier_paid, 0) - v_old_supplier;
  v_commission_delta := coalesce(v_saved.commission_received, 0) - v_old_commission;
  v_direct_delta := coalesce(v_saved.direct_cost, 0) - v_old_direct;

  if v_received_delta <> 0 then
    v_ledger_changes := v_ledger_changes || jsonb_build_object('kind', 'customer_receipt', 'amount', v_received_delta, 'note', '订单收款 · ' || v_saved.order_code);
  end if;
  if v_supplier_delta <> 0 then
    v_ledger_changes := v_ledger_changes || jsonb_build_object('kind', 'supplier_payment', 'amount', -v_supplier_delta, 'note', '供应商结算 · ' || v_saved.order_code);
  end if;
  if v_commission_delta <> 0 then
    v_ledger_changes := v_ledger_changes || jsonb_build_object('kind', 'commission_receipt', 'amount', v_commission_delta, 'note', '佣金到账 · ' || v_saved.order_code);
  end if;
  if v_direct_delta <> 0 then
    v_ledger_changes := v_ledger_changes || jsonb_build_object('kind', 'direct_cost', 'amount', -v_direct_delta, 'note', '返佣订单直接费用 · ' || v_saved.order_code);
  end if;

  for v_change in select value from jsonb_array_elements(v_ledger_changes) loop
    declare
      v_transaction_key text := p_request_id || ':' || (v_change->>'kind');
      v_kind text := v_change->>'kind';
      v_amount numeric := (v_change->>'amount')::numeric;
      v_date_text text;
      v_occurred date;
      v_note text := v_change->>'note';
    begin
      v_date_text := nullif(trim(coalesce(p_financial_dates->>v_kind, '')), '');
      if v_date_text is null then
        raise exception using errcode = '22023', message = '缺少资金发生日期：' || v_kind;
      end if;
      if v_date_text !~ '^\d{4}-\d{2}-\d{2}$' then
        raise exception using errcode = '22023', message = '资金发生日期格式必须为 YYYY-MM-DD：' || v_kind;
      end if;
      v_occurred := v_date_text::date;
      select * into v_existing_ledger
      from public.ledger_transactions
      where user_id = v_user and transaction_key = v_transaction_key;
      if found then
        if v_existing_ledger.order_id is distinct from v_saved.id
          or v_existing_ledger.kind is distinct from v_kind
          or v_existing_ledger.amount is distinct from v_amount
          or v_existing_ledger.occurred_at is distinct from v_occurred
          or v_existing_ledger.note is distinct from v_note
          or v_existing_ledger.source is distinct from 'manual' then
          raise exception using errcode = '23505', message = '同一流水操作标识携带不同内容';
        end if;
        v_ledger_reused := v_ledger_reused + 1;
      else
        begin
          insert into public.ledger_transactions
            (user_id, order_id, kind, amount, occurred_at, note, source, transaction_key)
          values
            (v_user, v_saved.id, v_kind, v_amount, v_occurred, v_note, 'manual', v_transaction_key);
          v_ledger_inserted := v_ledger_inserted + 1;
        exception when unique_violation then
          select * into v_existing_ledger
          from public.ledger_transactions
          where user_id = v_user and transaction_key = v_transaction_key;
          if not found
            or v_existing_ledger.order_id is distinct from v_saved.id
            or v_existing_ledger.kind is distinct from v_kind
            or v_existing_ledger.amount is distinct from v_amount
            or v_existing_ledger.occurred_at is distinct from v_occurred
            or v_existing_ledger.note is distinct from v_note
            or v_existing_ledger.source is distinct from 'manual' then
            raise exception using errcode = '23505', message = '同一流水操作标识携带不同内容';
          end if;
          v_ledger_reused := v_ledger_reused + 1;
        end;
      end if;
    end;
  end loop;

  if p_draft_id is not null then
    update public.order_intake_drafts
       set status = 'applied',
           applied_at = now(),
           applied_field_changes = coalesce(p_draft_field_changes, 0),
           applied_changed_fields = coalesce(p_draft_changed_fields, '[]'::jsonb)
     where id = p_draft_id and user_id = v_user and status = 'pending';
    if not found then
      raise exception using errcode = 'P0002', message = 'AI 草稿不存在、已处理或不属于当前账号';
    end if;
    v_draft_applied := true;
  end if;

  v_result := jsonb_build_object(
    'status', 'saved',
    'order_id', v_saved.id,
    'version', v_saved.version,
    'ledger_inserted', v_ledger_inserted,
    'ledger_reused', v_ledger_reused,
    'draft_applied', v_draft_applied
  );
  insert into public.order_save_requests (user_id, request_id, order_id, request_hash, result)
  values (v_user, v_request_id, v_saved.id, v_request_hash, v_result);
  return v_result;
end;
$$;

revoke all on function public.save_order_with_ledger(jsonb, bigint, text, uuid, integer, jsonb, jsonb) from public, anon;
grant execute on function public.save_order_with_ledger(jsonb, bigint, text, uuid, integer, jsonb, jsonb) to authenticated;

commit;
