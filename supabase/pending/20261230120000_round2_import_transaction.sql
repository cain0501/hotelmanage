-- ROUND 2 PENDING SQL — 未部署、未写入生产。
-- 批量导入：建批次、写本批订单、写导入流水、保存撤回所需快照，一次事务提交。
-- 撤回：只在订单及流水与导入快照完全一致时允许，保留批次和快照审计信息。
-- 依赖 20261230100000_round2_permission_and_order_guards.sql。

begin;

alter table public.import_batches add column if not exists committed_by uuid references auth.users(id) on delete set null;
alter table public.import_batches add column if not exists committed_at timestamptz;
alter table public.import_batches add column if not exists commit_hash text;
alter table public.import_batches add column if not exists request_id text;
alter table public.import_batches add column if not exists reverted_by uuid references auth.users(id) on delete set null;
alter table public.import_batches add column if not exists revert_summary jsonb not null default '{}'::jsonb;
alter table public.import_batches add column if not exists financial_date date;

drop index if exists public.import_batches_user_fingerprint_idx;
create unique index if not exists import_batches_user_active_fingerprint_idx
  on public.import_batches (user_id, file_fingerprint)
  where file_fingerprint <> '' and status = 'active';

create table if not exists public.import_batch_items (
  user_id uuid not null references auth.users(id) on delete cascade,
  batch_id uuid not null references public.import_batches(id) on delete cascade,
  order_id text not null,
  source_row integer not null,
  snapshot jsonb not null,
  ledger_keys text[] not null default '{}',
  created_at timestamptz not null default now(),
  primary key (user_id, batch_id, order_id)
);
create index if not exists import_batch_items_batch_row_idx
  on public.import_batch_items (user_id, batch_id, source_row);
alter table public.import_batch_items enable row level security;
revoke all on table public.import_batch_items from public, anon, authenticated;

create or replace function public.import_batch_revert_assessment(p_batch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_batch public.import_batches%rowtype;
  v_order record;
  v_item public.import_batch_items%rowtype;
  v_blockers jsonb := '[]'::jsonb;
  v_order_count integer := 0;
  v_item_count integer := 0;
  v_ledger_count integer := 0;
  v_total_received numeric := 0;
  v_total_cash_facts numeric := 0;
  v_expected_count integer := 0;
  v_actual_count integer := 0;
  v_expected_present integer := 0;
  v_reasons text[];
begin
  if v_user is null then
    return jsonb_build_object('status', 'unauthenticated');
  end if;
  select * into v_batch
  from public.import_batches
  where id = p_batch_id and user_id = v_user;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if v_batch.status = 'reverted' then
    return jsonb_build_object('status', 'already_reverted', 'batch_id', v_batch.id, 'reverted_at', v_batch.reverted_at);
  end if;

  for v_order in
    select * from public.orders
    where user_id = v_user and import_batch_id = p_batch_id
    order by id
  loop
    v_order_count := v_order_count + 1;
    v_total_received := v_total_received + coalesce(v_order.received, 0);
    v_total_cash_facts := v_total_cash_facts
      + coalesce(v_order.received, 0)
      + coalesce(v_order.supplier_paid, 0)
      + coalesce(v_order.commission_received, 0)
      + coalesce(v_order.direct_cost, 0);
    v_reasons := array[]::text[];
    v_item := null;
    v_expected_count := 0;
    select * into v_item
    from public.import_batch_items
    where user_id = v_user and batch_id = p_batch_id and order_id = v_order.id;
    if v_item.order_id is null then
      v_reasons := array_append(v_reasons, 'missing_import_snapshot');
    else
      v_expected_count := coalesce(cardinality(v_item.ledger_keys), 0);
      if (to_jsonb(v_order) - 'updated_at') is distinct from (v_item.snapshot - 'updated_at') then
        v_reasons := array_append(v_reasons, 'order_changed_after_import');
      end if;
      select count(*)::integer,
             count(*) filter (where transaction_key = any(v_item.ledger_keys))::integer
        into v_actual_count, v_expected_present
      from public.ledger_transactions
      where user_id = v_user and order_id = v_order.id;
      if v_actual_count <> v_expected_count or v_expected_present <> v_expected_count then
        v_reasons := array_append(v_reasons, 'ledger_changed_after_import');
      end if;
      v_ledger_count := v_ledger_count + v_expected_count;
    end if;
    if cardinality(v_reasons) > 0 then
      v_blockers := v_blockers || jsonb_build_array(jsonb_build_object(
        'order_id', v_order.id,
        'order_code', v_order.order_code,
        'reasons', to_jsonb(v_reasons)
      ));
    end if;
  end loop;

  select count(*)::integer into v_item_count
  from public.import_batch_items
  where user_id = v_user and batch_id = p_batch_id;
  if v_item_count <> v_order_count then
    v_blockers := v_blockers || jsonb_build_array(jsonb_build_object(
      'reason', 'order_count_mismatch',
      'expected', v_item_count,
      'actual', v_order_count
    ));
  end if;

  return jsonb_build_object(
    'status', case when jsonb_array_length(v_blockers) = 0 then 'ok' else 'blocked' end,
    'batch_id', v_batch.id,
    'order_count', v_order_count,
    'ledger_count', v_ledger_count,
    'total_received', v_total_received,
    'total_cash_facts', v_total_cash_facts,
    'blockers', v_blockers
  );
end;
$$;
revoke all on function public.import_batch_revert_assessment(uuid) from public, anon, authenticated;

create or replace function public.preview_import_batch_revert(p_batch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'Not authenticated';
  end if;
  if not public.has_feature('orders.import') then
    raise exception using errcode = '42501', message = 'Missing orders.import permission';
  end if;
  return public.import_batch_revert_assessment(p_batch_id);
end;
$$;
revoke all on function public.preview_import_batch_revert(uuid) from public, anon;
grant execute on function public.preview_import_batch_revert(uuid) to authenticated;

create or replace function public.commit_import_batch(
  p_batch jsonb,
  p_orders jsonb,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_batch_id uuid;
  v_fingerprint text;
  v_file_name text;
  v_sheet_name text;
  v_row_count integer;
  v_request_id text;
  v_financial_date date;
  v_commit_hash text;
  v_existing public.import_batches%rowtype;
  v_order jsonb;
  v_new public.orders%rowtype;
  v_saved public.orders%rowtype;
  v_defaults jsonb;
  v_order_id text;
  v_order_code text;
  v_source_row integer;
  v_seen_rows integer[] := array[]::integer[];
  v_seen_ids text[] := array[]::text[];
  v_order_count integer := 0;
  v_ledger_count integer := 0;
  v_ledger_changes jsonb;
  v_change jsonb;
  v_key text;
  v_has_finance boolean := false;
begin
  if v_user is null then
    raise exception using errcode = '42501', message = 'Not authenticated';
  end if;
  if not public.has_feature('orders.import') or not public.has_feature('orders.edit') then
    raise exception using errcode = '42501', message = 'Missing orders.import or orders.edit permission';
  end if;
  if p_batch is null or jsonb_typeof(p_batch) <> 'object' then
    raise exception 'p_batch must be a JSON object';
  end if;
  if p_orders is null or jsonb_typeof(p_orders) <> 'array' then
    raise exception 'p_orders must be a JSON array';
  end if;
  if coalesce(p_batch->>'id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception '导入批次 ID 必须是 UUID';
  end if;
  v_batch_id := (p_batch->>'id')::uuid;
  v_fingerprint := trim(coalesce(p_batch->>'file_fingerprint', ''));
  v_file_name := coalesce(p_batch->>'file_name', '');
  v_sheet_name := coalesce(p_batch->>'sheet_name', '');
  v_row_count := coalesce(nullif(p_batch->>'row_count', '')::integer, 0);
  v_request_id := coalesce(nullif(trim(p_request_id), ''), v_batch_id::text);
  if v_fingerprint = '' then
    raise exception '缺少文件指纹';
  end if;
  if coalesce(p_batch->>'financial_date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception using errcode = '22023', message = '导入批次缺少明确的资金发生日期';
  end if;
  v_financial_date := (p_batch->>'financial_date')::date;
  if v_row_count <= 0 then
    raise exception '导入批次行数必须大于 0';
  end if;
  if jsonb_array_length(p_orders) <> v_row_count then
    raise exception '批次声明行数与订单数量不一致';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_user::text || ':import:' || v_fingerprint));
  v_commit_hash := md5(p_batch::text || '|' || p_orders::text);

  select * into v_existing from public.import_batches where id = v_batch_id;
  if found then
    if v_existing.user_id <> v_user then
      raise exception using errcode = '42501', message = '批次 ID 已被其他账号占用';
    end if;
    if v_existing.status = 'active' then
      if v_existing.commit_hash is distinct from v_commit_hash then
        raise exception using errcode = '22000', message = '同一批次 ID 携带了不同内容';
      end if;
      select count(*)::integer into v_order_count
      from public.orders where user_id = v_user and import_batch_id = v_batch_id;
      select count(*)::integer into v_ledger_count
      from public.ledger_transactions
      where user_id = v_user and source = 'import'
        and transaction_key like ('import:' || v_batch_id::text || ':%');
      return jsonb_build_object(
        'status', 'already_committed',
        'batch_id', v_batch_id,
        'order_count', v_order_count,
        'ledger_count', v_ledger_count
      );
    end if;
    raise exception using errcode = '22000', message = '该批次已撤回；重新导入必须使用新的批次 ID';
  end if;

  select * into v_existing
  from public.import_batches
  where user_id = v_user and file_fingerprint = v_fingerprint and status = 'active'
  limit 1;
  if found then
    raise exception using errcode = '23505', message = '该文件已有进行中的导入批次，请先处理原批次';
  end if;

  -- 导入含实收金额的批次也属于登记收付款，必须同时具备收付款权限。
  select exists (
    select 1
    from jsonb_array_elements(p_orders) item
    where coalesce((item->>'received')::numeric, 0) > 0
       or coalesce((item->>'supplier_paid')::numeric, 0) > 0
       or coalesce((item->>'commission_received')::numeric, 0) > 0
       or coalesce((item->>'direct_cost')::numeric, 0) > 0
  ) into v_has_finance;
  if v_has_finance and not public.has_feature('ledger.record') then
    raise exception using errcode = '42501', message = 'Missing ledger.record permission for imported payment facts';
  end if;

  insert into public.import_batches
    (id, user_id, file_name, sheet_name, file_fingerprint, row_count, status, committed_by, committed_at, commit_hash, request_id, financial_date)
  values
    (v_batch_id, v_user, v_file_name, v_sheet_name, v_fingerprint, v_row_count, 'active', v_user, now(), v_commit_hash, v_request_id, v_financial_date);

  perform set_config('app.import_write', v_batch_id::text, true);

  v_defaults := jsonb_build_object(
    'type', 'hotel', 'customer', '', 'booker', '', 'location', '', 'supplier', '', 'product', '',
    'rooms', 0, 'nights', 0, 'tickets', 0, 'confirmation', '', 'gmv', 0, 'cost', 0, 'received', 0,
    'payment_status', 'paid', 'customer_payment_status', 'paid', 'supplier_paid', 0,
    'supplier_payment_status', 'unknown', 'payment_platform', '', 'settlement_mode', 'agency_pay',
    'guest_payment_to', '', 'commission_platform', '', 'commission_expected', 0, 'commission_received', 0,
    'commission_status', 'none', 'direct_cost', 0, 'commission_received_date', null,
    'guest_names', '', 'meal_plan', '', 'upstream_name', '', 'cancel_policy', 'unknown',
    'invoice_status', 'unissued', 'invoice_company', '', 'status', 'booked', 'issues', '[]'::jsonb
  );

  for v_order in select value from jsonb_array_elements(p_orders) loop
    if v_order is null or jsonb_typeof(v_order) <> 'object' then
      raise exception '导入订单必须是 JSON 对象';
    end if;
    v_order_id := trim(coalesce(v_order->>'id', ''));
    if v_order_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception '新导入订单内部 ID 必须是 UUID：%', v_order_id;
    end if;
    if v_order_id = any(v_seen_ids) then
      raise exception '导入批次内订单 ID 重复：%', v_order_id;
    end if;
    if coalesce(v_order->>'source_row', '') !~ '^[0-9]+$' then
      raise exception '导入订单缺少有效来源行';
    end if;
    v_source_row := (v_order->>'source_row')::integer;
    if v_source_row < 1 then
      raise exception '导入订单来源行必须大于 0';
    end if;
    if v_source_row = any(v_seen_rows) then
      raise exception '导入批次内来源行重复：%', v_source_row;
    end if;
    v_seen_rows := array_append(v_seen_rows, v_source_row);
    v_seen_ids := array_append(v_seen_ids, v_order_id);
    if exists (select 1 from public.orders where user_id = v_user and id = v_order_id) then
      raise exception using errcode = '23505', message = '导入订单 ID 已存在，拒绝覆盖';
    end if;
    v_order_code := 'IMP-' || left(v_batch_id::text, 8) || '-' || lpad(v_source_row::text, 5, '0');
    if exists (select 1 from public.orders where user_id = v_user and order_code = v_order_code) then
      raise exception using errcode = '23505', message = '导入订单展示编号已存在，拒绝覆盖';
    end if;

    v_new := jsonb_populate_record(null::public.orders, v_defaults || v_order);
    v_new.id := v_order_id;
    v_new.user_id := v_user;
    v_new.order_code := v_order_code;
    v_new.import_batch_id := v_batch_id;
    v_new.source_row := v_source_row;
    v_new.version := 0;
    v_new.created_at := now();
    v_new.updated_at := now();
    v_new.gmv := coalesce(v_new.gmv, 0);
    v_new.cost := coalesce(v_new.cost, 0);
    v_new.received := coalesce(v_new.received, 0);
    v_new.supplier_paid := coalesce(v_new.supplier_paid, 0);
    v_new.commission_expected := coalesce(v_new.commission_expected, 0);
    v_new.commission_received := coalesce(v_new.commission_received, 0);
    v_new.direct_cost := coalesce(v_new.direct_cost, 0);
    v_new.issues := coalesce(v_new.issues, '[]'::jsonb);

    if v_new.payment_status in ('unknown', 'refunded')
      or v_new.customer_payment_status in ('unknown', 'refunded') then
      raise exception '导入行付款状态待核对或需退款流程，不能提交：第 % 行', v_source_row;
    end if;
    if v_new.payment_status is distinct from v_new.customer_payment_status then
      raise exception '导入行客户付款状态不一致：第 % 行', v_source_row;
    end if;
    if v_new.payment_status = 'paid' and v_new.received <> v_new.gmv then
      raise exception '导入行已收款状态与实收金额不一致：第 % 行', v_source_row;
    end if;
    if v_new.payment_status = 'partial' and not (v_new.received > 0 and v_new.received < v_new.gmv) then
      raise exception '导入行部分收款缺少或超出实际金额：第 % 行', v_source_row;
    end if;
    if v_new.payment_status in ('unpaid', 'not_applicable') and v_new.received <> 0 then
      raise exception '导入行未收款状态与实收金额不一致：第 % 行', v_source_row;
    end if;
    if v_new.payment_status not in ('paid', 'partial', 'unpaid', 'not_applicable') then
      raise exception '导入行付款状态不受支持：第 % 行', v_source_row;
    end if;

    insert into public.orders select v_new.* returning * into v_saved;
    v_order_count := v_order_count + 1;

    v_ledger_changes := '[]'::jsonb;
    if coalesce(v_saved.received, 0) <> 0 then
      v_ledger_changes := v_ledger_changes || jsonb_build_object('kind', 'customer_receipt', 'amount', v_saved.received, 'note', '导入收款 · ' || v_saved.order_code);
    end if;
    if coalesce(v_saved.supplier_paid, 0) <> 0 then
      v_ledger_changes := v_ledger_changes || jsonb_build_object('kind', 'supplier_payment', 'amount', -v_saved.supplier_paid, 'note', '导入供应商付款 · ' || v_saved.order_code);
    end if;
    if coalesce(v_saved.commission_received, 0) <> 0 then
      v_ledger_changes := v_ledger_changes || jsonb_build_object('kind', 'commission_receipt', 'amount', v_saved.commission_received, 'note', '导入平台返佣 · ' || v_saved.order_code);
    end if;
    if coalesce(v_saved.direct_cost, 0) <> 0 then
      v_ledger_changes := v_ledger_changes || jsonb_build_object('kind', 'direct_cost', 'amount', -v_saved.direct_cost, 'note', '导入直接费用 · ' || v_saved.order_code);
    end if;
    for v_change in select value from jsonb_array_elements(v_ledger_changes) loop
      v_key := 'import:' || v_batch_id::text || ':' || v_source_row::text || ':' || (v_change->>'kind');
      insert into public.ledger_transactions
        (user_id, order_id, kind, amount, occurred_at, note, source, import_key, transaction_key)
      values
        (v_user, v_saved.id, v_change->>'kind', (v_change->>'amount')::numeric,
         v_financial_date,
         v_change->>'note', 'import', v_key, v_key);
      v_ledger_count := v_ledger_count + 1;
    end loop;

    insert into public.import_batch_items (user_id, batch_id, order_id, source_row, snapshot, ledger_keys)
    values (
      v_user, v_batch_id, v_saved.id, v_source_row,
      to_jsonb(v_saved) - 'updated_at',
      array(
        select 'import:' || v_batch_id::text || ':' || v_source_row::text || ':' || (c->>'kind')
        from jsonb_array_elements(v_ledger_changes) c
      )
    );
  end loop;

  return jsonb_build_object(
    'status', 'committed',
    'batch_id', v_batch_id,
    'order_count', v_order_count,
    'ledger_count', v_ledger_count
  );
end;
$$;
revoke all on function public.commit_import_batch(jsonb, jsonb, text) from public, anon;
grant execute on function public.commit_import_batch(jsonb, jsonb, text) to authenticated;

create or replace function public.revert_import_batch(p_batch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_batch public.import_batches%rowtype;
  v_assessment jsonb;
  v_order_ids text[];
  v_ledger_keys text[];
  v_order_count integer := 0;
  v_ledger_deleted integer := 0;
  v_ledger_expected integer := 0;
  v_summary jsonb;
begin
  if v_user is null then
    raise exception using errcode = '42501', message = 'Not authenticated';
  end if;
  if not public.has_feature('orders.import') or not public.has_feature('orders.delete') then
    raise exception using errcode = '42501', message = 'Missing orders.import or orders.delete permission';
  end if;
  perform pg_advisory_xact_lock(hashtext(v_user::text || ':import-revert:' || p_batch_id::text));
  select * into v_batch
  from public.import_batches
  where id = p_batch_id and user_id = v_user
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = '导入批次不存在或不属于当前账号';
  end if;
  if v_batch.status = 'reverted' then
    return jsonb_build_object('status', 'already_reverted', 'batch_id', v_batch.id, 'reverted_at', v_batch.reverted_at);
  end if;

  -- 固定顺序锁定该批次的全部关联订单；重新核对必须在加锁之后进行。
  select coalesce(array_agg(id), array[]::text[]) into v_order_ids
  from (
    select id
    from public.orders
    where user_id = v_user and import_batch_id = p_batch_id
    order by id
    for update
  ) locked_orders;

  -- 同时锁定已有流水行；save_order_with_ledger 会先锁同一订单行再插入新流水，
  -- 因此检查与删除之间不能再穿插新的收款/付款或订单编辑。
  perform 1
  from (
    select id
    from public.ledger_transactions
    where user_id = v_user and order_id = any(v_order_ids)
    order by id
    for update
  ) locked_ledger;

  v_assessment := public.import_batch_revert_assessment(p_batch_id);
  if v_assessment->>'status' <> 'ok' then
    return v_assessment;
  end if;
  v_ledger_expected := coalesce((v_assessment->>'ledger_count')::integer, 0);
  if v_ledger_expected > 0 and not public.has_feature('ledger.adjust') then
    raise exception using errcode = '42501', message = 'Missing ledger.adjust permission for reverting imported ledger rows';
  end if;

  select coalesce(array_agg(k), array[]::text[]) into v_ledger_keys
  from public.import_batch_items i cross join lateral unnest(i.ledger_keys) k
  where i.user_id = v_user and i.batch_id = p_batch_id;
  v_order_count := coalesce(cardinality(v_order_ids), 0);

  delete from public.ledger_transactions
  where user_id = v_user and source = 'import'
    and order_id = any(v_order_ids) and transaction_key = any(v_ledger_keys);
  get diagnostics v_ledger_deleted = row_count;

  delete from public.orders
  where user_id = v_user and import_batch_id = p_batch_id and id = any(v_order_ids);

  v_summary := v_assessment || jsonb_build_object(
    'status', 'reverted',
    'orders_deleted', v_order_count,
    'ledger_deleted', v_ledger_deleted
  );
  update public.import_batches
     set status = 'reverted', reverted_at = now(), reverted_by = v_user, revert_summary = v_summary
   where id = p_batch_id and user_id = v_user;
  return jsonb_build_object(
    'status', 'reverted',
    'batch_id', p_batch_id,
    'orders_deleted', v_order_count,
    'ledger_deleted', v_ledger_deleted,
    'total_received', coalesce((v_assessment->>'total_received')::numeric, 0)
  );
end;
$$;
revoke all on function public.revert_import_batch(uuid) from public, anon;
grant execute on function public.revert_import_batch(uuid) to authenticated;

commit;
