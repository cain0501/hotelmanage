-- AI 工作台经营查询：把订单/其它收入的筛选、汇总和分页下推到 Postgres。
-- 所有对象都保持 RLS：视图使用 security_invoker，RPC 使用 security invoker，
-- 只授予 authenticated 执行/查询权限。

create index if not exists orders_user_type_order_date_idx
  on public.orders (user_id, type, order_date desc);
create index if not exists orders_user_type_service_date_idx
  on public.orders (user_id, type, service_date desc);
create index if not exists orders_user_settlement_mode_idx
  on public.orders (user_id, settlement_mode);
create index if not exists orders_user_invoice_status_idx
  on public.orders (user_id, invoice_status);

create or replace view public.ai_orders
with (security_invoker = true) as
select
  b.*,
  (not b.ai_is_commission and not b.ai_no_funds and not b.ai_is_failed and b.ai_customer_status in ('unpaid', 'partial')) as ai_is_receivable,
  (not b.ai_is_commission and not b.ai_no_funds and not b.ai_is_failed and b.ai_supplier_status in ('unpaid', 'partial')) as ai_is_payable,
  greatest(0, coalesce(b.commission_expected, 0) - coalesce(b.commission_received, 0)) as ai_commission_outstanding,
  greatest(0, coalesce(b.gmv, 0) - coalesce(b.received, 0)) as ai_customer_outstanding,
  greatest(0, coalesce(b.cost, 0) - b.ai_supplier_paid) as ai_supplier_outstanding,
  case
    when b.ai_is_commission then coalesce(b.commission_received, 0) - coalesce(b.direct_cost, 0)
    else coalesce(b.profit_override, coalesce(b.gmv, 0) - coalesce(b.cost, 0))
  end as ai_profit,
  case
    when b.type = 'hotel' then coalesce(nullif(b.rooms, 0), 1) * coalesce(b.nights, 0)
    else 0
  end as ai_room_nights,
  lower(concat_ws(' ', b.id::text, b.order_code, b.confirmation, b.customer, b.booker, b.location, b.supplier, b.product)) as ai_search_text,
  lower(concat_ws(' ', b.id::text, b.order_code, b.confirmation, b.platform_order_no, b.customer, b.booker, b.location, b.supplier, b.product)) as ai_search_text_detail
from (
  select
    o.*,
    coalesce(nullif(btrim(o.settlement_mode), ''), 'agency_pay') as ai_mode,
    (o.status in ('cancelled', 'refunded')) as ai_is_failed,
    (coalesce(nullif(btrim(o.settlement_mode), ''), 'agency_pay') = 'guest_pay_commission') as ai_is_commission,
    (coalesce(nullif(btrim(o.settlement_mode), ''), 'agency_pay') = 'no_funds') as ai_no_funds,
    case
      when coalesce(nullif(btrim(o.settlement_mode), ''), 'agency_pay') in ('guest_pay_commission', 'no_funds') then 'not_applicable'
      else coalesce(nullif(btrim(o.customer_payment_status), ''), nullif(btrim(o.payment_status), ''), 'unknown')
    end as ai_customer_status,
    case
      when coalesce(nullif(btrim(o.settlement_mode), ''), 'agency_pay') in ('guest_pay_commission', 'no_funds') then 'not_required'
      else coalesce(nullif(btrim(o.supplier_payment_status), ''), 'unknown')
    end as ai_supplier_status,
    case
      when coalesce(nullif(btrim(o.settlement_mode), ''), 'agency_pay') in ('guest_pay_commission', 'no_funds') then 0
      else coalesce(o.supplier_paid, 0)
    end as ai_supplier_paid
  from public.orders o
) b;

revoke all on public.ai_orders from public, anon;
grant select on public.ai_orders to authenticated;

create or replace function public.ai_order_query(p_mode text, p_args jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
with params as (
  select
    coalesce(nullif(btrim(p_mode), ''), '') as mode,
    (coalesce(nullif(p_args->>'date_field', ''), 'order_date') = 'service_date') as use_service_date,
    nullif(btrim(p_args->>'start'), '')::date as start_date,
    nullif(btrim(p_args->>'end'), '')::date as end_date,
    case when p_args->>'type' in ('hotel', 'flight') then p_args->>'type' else null end as type_filter,
    nullif(lower(btrim(p_args->>'location')), '') as location_filter,
    nullif(lower(btrim(p_args->>'supplier')), '') as supplier_filter,
    nullif(lower(btrim(p_args->>'booker')), '') as booker_filter,
    nullif(lower(btrim(p_args->>'search_text')), '') as search_filter,
    coalesce((p_args->>'include_failed')::boolean, false) as include_failed,
    coalesce((p_args->>'include_no_invoice')::boolean, false) as include_no_invoice,
    greatest(1, least(10000, coalesce((p_args->>'limit')::int, 20))) as row_limit
),
base as (
  select o.*
  from public.ai_orders o
  cross join params p
  where
    (p.start_date is null or (case when p.use_service_date then o.service_date else o.order_date end) >= p.start_date)
    and (p.end_date is null or (case when p.use_service_date then o.service_date else o.order_date end) <= p.end_date)
    and (p.type_filter is null or o.type = p.type_filter)
    and (p.location_filter is null or position(p.location_filter in lower(coalesce(o.location, ''))) > 0)
    and (p.supplier_filter is null or position(p.supplier_filter in lower(coalesce(o.supplier, ''))) > 0)
    and (p.booker_filter is null or position(p.booker_filter in lower(coalesce(o.booker, ''))) > 0)
    and (p.mode = 'detail' or p.include_failed or not o.ai_is_failed)
    and (p.search_filter is null or position(p.search_filter in case when p.mode = 'detail' then o.ai_search_text_detail else o.ai_search_text end) > 0)
    and (
      p.mode = 'detail'
      or p.mode = 'duplicates'
      or (p.mode = 'unpaid_orders' and o.ai_is_receivable)
      or (p.mode = 'supplier_payables' and o.ai_is_payable)
      or (p.mode = 'commission_outstanding' and o.ai_is_commission and o.ai_commission_outstanding > 0)
      or (
        p.mode = 'invoice_issues'
        and not o.ai_is_failed
        and coalesce(nullif(btrim(o.invoice_status), ''), 'unissued') <> 'issued'
        and (
          p.include_no_invoice
          or (
            coalesce(nullif(btrim(o.invoice_status), ''), 'unissued') <> 'no_invoice'
            and coalesce(o.invoice_company, '') not ilike '%无发票%'
          )
        )
      )
    )
),
stats as (
  select
    count(*)::int as matched_count,
    coalesce(sum(ai_customer_outstanding), 0) as customer_outstanding_total,
    coalesce(sum(ai_supplier_outstanding), 0) as supplier_outstanding_total,
    coalesce(sum(ai_commission_outstanding), 0) as commission_outstanding_total
  from base
),
page as (
  select b.*
  from base b
  cross join params p
  order by
    (case when p.use_service_date then b.service_date else b.order_date end) desc nulls last,
    b.service_date desc nulls last,
    b.order_date desc nulls last,
    b.order_code nulls last,
    b.id
  limit (select row_limit from params)
)
select jsonb_build_object(
  'matched_count', s.matched_count,
  'truncated', s.matched_count > (select count(*) from page),
  'customer_outstanding_total', s.customer_outstanding_total,
  'supplier_outstanding_total', s.supplier_outstanding_total,
  'commission_outstanding_total', s.commission_outstanding_total,
  'rows', coalesce((select jsonb_agg(to_jsonb(pg)) from page pg), '[]'::jsonb)
)
from stats s;
$$;

create or replace function public.ai_business_summary(p_args jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
with params as (
  select
    (coalesce(nullif(p_args->>'date_field', ''), 'order_date') = 'service_date') as use_service_date,
    nullif(btrim(p_args->>'start'), '')::date as start_date,
    nullif(btrim(p_args->>'end'), '')::date as end_date,
    case when p_args->>'type' in ('hotel', 'flight') then p_args->>'type' else null end as type_filter,
    nullif(btrim(p_args->>'location'), '') as location_filter,
    nullif(btrim(p_args->>'supplier'), '') as supplier_filter,
    nullif(btrim(p_args->>'booker'), '') as booker_filter,
    coalesce(nullif(p_args->>'group_by', ''), 'none') as group_by,
    coalesce((p_args->>'include_failed')::boolean, false) as include_failed
),
base as (
  select o.*
  from public.ai_orders o
  cross join params p
  where
    (p.start_date is null or (case when p.use_service_date then o.service_date else o.order_date end) >= p.start_date)
    and (p.end_date is null or (case when p.use_service_date then o.service_date else o.order_date end) <= p.end_date)
    and (p.type_filter is null or o.type = p.type_filter)
    and (p.location_filter is null or o.location = p.location_filter)
    and (p.supplier_filter is null or o.supplier = p.supplier_filter)
    and (p.booker_filter is null or o.booker = p.booker_filter)
    and (p.include_failed or not o.ai_is_failed)
),
order_stats as (
  select
    count(*)::int as orders,
    coalesce(sum(o.gmv), 0) as gmv,
    coalesce(sum(o.ai_profit), 0) as profit,
    coalesce(sum(o.ai_room_nights), 0) as room_nights,
    coalesce(sum(o.tickets), 0) as tickets,
    coalesce(sum(o.received), 0) as received,
    coalesce(sum(case when o.ai_is_receivable then o.ai_customer_outstanding else 0 end), 0) as customer_receivable,
    coalesce(sum(case when o.ai_is_payable then o.ai_supplier_outstanding else 0 end), 0) as supplier_payable,
    coalesce(sum(o.ai_supplier_paid), 0) as supplier_paid,
    coalesce(sum(o.commission_expected), 0) as expected_commission,
    coalesce(sum(o.commission_received), 0) as received_commission
  from base o
),
income_stats as (
  select
    coalesce(sum(oi.amount), 0) as other_income,
    coalesce(sum(oi.expense), 0) as other_expense
  from public.other_income oi
  cross join params p
  where
    (p.start_date is null or oi.income_date >= p.start_date)
    and (p.end_date is null or oi.income_date <= p.end_date)
),
ranking as (
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'name', r.name,
        'orders', r.orders,
        'gmv', r.gmv,
        'profit', r.profit
      )
      order by r.profit desc, r.name
    ),
    '[]'::jsonb
  ) as items
  from (
    select
      case p.group_by
        when 'location' then coalesce(nullif(o.location, ''), '未填写')
        when 'supplier' then coalesce(nullif(o.supplier, ''), '未填写')
        when 'booker' then coalesce(nullif(o.booker, ''), '未填写')
        when 'payment_platform' then coalesce(
          nullif(btrim(case when o.ai_is_commission then o.commission_platform else o.payment_platform end), ''),
          '未填写平台'
        )
        else '未填写'
      end as name,
      count(*)::int as orders,
      coalesce(sum(o.gmv), 0) as gmv,
      coalesce(sum(o.ai_profit), 0) as profit
    from base o
    cross join params p
    where p.group_by <> 'none'
    group by 1
    order by profit desc, name
    limit 10
  ) r
),
top_orders as (
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'code', coalesce(nullif(o.order_code, ''), o.id::text),
        'customer', coalesce(nullif(o.customer, ''), '未填写'),
        'supplier', coalesce(nullif(o.supplier, ''), '未填写'),
        'date', coalesce(o.ai_top_date::text, ''),
        'gmv', coalesce(o.gmv, 0),
        'profit', o.ai_profit
      )
      order by o.ai_profit desc nulls last, o.ai_top_date desc nulls last, o.order_code nulls last, o.id
    ),
    '[]'::jsonb
  ) as items
  from (
    select
      b.*,
      (case when p.use_service_date then b.service_date else b.order_date end) as ai_top_date
    from base b
    cross join params p
    order by
      b.ai_profit desc nulls last,
      (case when p.use_service_date then b.service_date else b.order_date end) desc nulls last,
      b.order_code nulls last,
      b.id
    limit 10
  ) o
)
select jsonb_build_object(
  'summary', jsonb_build_object(
    'orders', s.orders,
    'gmv', s.gmv,
    'profit', s.profit,
    'roomNights', s.room_nights,
    'tickets', s.tickets,
    'received', s.received,
    'customerReceivable', s.customer_receivable,
    'supplierPayable', s.supplier_payable,
    'supplierPaid', s.supplier_paid,
    'expectedCommission', s.expected_commission,
    'receivedCommission', s.received_commission,
    'otherIncome', i.other_income,
    'otherExpense', i.other_expense,
    'otherNet', i.other_income - i.other_expense
  ),
  'ranking', r.items,
  'topOrders', t.items
)
from order_stats s
cross join income_stats i
cross join ranking r
cross join top_orders t;
$$;

create or replace function public.ai_income_query(p_args jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
with params as (
  select
    nullif(btrim(p_args->>'start'), '')::date as start_date,
    nullif(btrim(p_args->>'end'), '')::date as end_date,
    nullif(lower(btrim(p_args->>'search_text')), '') as search_filter,
    case when p_args->>'kind' in ('income', 'expense') then p_args->>'kind' else 'all' end as kind_filter,
    case when jsonb_typeof(p_args->'related_ids') = 'array' then p_args->'related_ids' else '[]'::jsonb end as related_ids,
    greatest(1, least(5000, coalesce((p_args->>'limit')::int, 20))) as row_limit
),
base as (
  select oi.*
  from public.other_income oi
  cross join params p
  where
    (p.start_date is null or oi.income_date >= p.start_date)
    and (p.end_date is null or oi.income_date <= p.end_date)
    and (p.search_filter is null or position(p.search_filter in lower(concat_ws(' ', oi.id::text, oi.income_date::text, oi.name, oi.payer, oi.payee, oi.order_id))) > 0)
    and (
      p.kind_filter = 'all'
      or (p.kind_filter = 'income' and coalesce(oi.amount, 0) > 0)
      or (p.kind_filter = 'expense' and coalesce(oi.expense, 0) > 0)
    )
    and (
      jsonb_array_length(p.related_ids) = 0
      or exists (
        select 1
        from jsonb_array_elements_text(p.related_ids) as rid
        where btrim(rid) = any (
          select btrim(part)
          from unnest(string_to_array(coalesce(oi.order_id, ''), ',')) as part
        )
      )
    )
),
stats as (
  select
    count(*)::int as matched_count,
    coalesce(sum(amount), 0) as income_total,
    coalesce(sum(expense), 0) as expense_total
  from base
),
page as (
  select b.*
  from base b
  order by b.income_date desc nulls last, b.id
  limit (select row_limit from params)
)
select jsonb_build_object(
  'matched_count', s.matched_count,
  'income_total', s.income_total,
  'expense_total', s.expense_total,
  'net_total', s.income_total - s.expense_total,
  'truncated', s.matched_count > (select count(*) from page),
  'rows', coalesce((select jsonb_agg(to_jsonb(pg)) from page pg), '[]'::jsonb)
)
from stats s;
$$;

revoke all on function public.ai_order_query(text, jsonb) from public, anon;
revoke all on function public.ai_business_summary(jsonb) from public, anon;
revoke all on function public.ai_income_query(jsonb) from public, anon;
grant execute on function public.ai_order_query(text, jsonb) to authenticated;
grant execute on function public.ai_business_summary(jsonb) to authenticated;
grant execute on function public.ai_income_query(jsonb) to authenticated;

notify pgrst, 'reload schema';
