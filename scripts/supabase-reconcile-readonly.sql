-- 00 只读对账报告（PostgreSQL / Supabase）。
-- 仅执行 SELECT，并在只读事务内回滚；不返回旅客姓名、证件、联系方式等个人字段。
-- 输出顺序：
--   1 reconciliation_summary          按账号、订单分组（normal / cancelled / refunded）、
--                                     金额类别汇总；category = ALL 为订单分组总计
--   2 reconciliation_exceptions       金额差异、无流水、净额为零等分类明细
--   3 refund_and_cancelled_cash       取消/退款订单及有退款流水的客户侧原始额、退款额、净额
--   4 ledger_anomalies                无订单关联流水、孤立流水
--   5 duplicate_order_identifiers     同账号重复的订单编号/平台订单号
--   6 suspected_duplicate_orders      同账号、供应商、确认号、业务日期的疑似重复组
--   7 import_batch_rows               导入批次声明行数与实际订单行数
--   8 legacy_import_orders            旧 IM- 编号订单（不推断来源批次）
--
-- 金额单位为分。ledger 金额按原符号汇总；供应商已付与直接费用取反后与订单字段比较。
-- 本脚本不包含任何业务写入；执行前请确认连接是只读副本或只读权限。

begin read only;
set local statement_timeout = '30s';
set local lock_timeout = '5s';

-- [1] 对账汇总
with ledger_by_order as (
  select
    user_id,
    order_id,
    count(*) filter (where kind = 'customer_receipt') as customer_receipt_rows,
    round(coalesce(sum(amount) filter (where kind = 'customer_receipt'), 0) * 100)::bigint as customer_receipt_cents,
    count(*) filter (where kind = 'supplier_payment') as supplier_payment_rows,
    (-round(coalesce(sum(amount) filter (where kind = 'supplier_payment'), 0) * 100))::bigint as supplier_payment_cents,
    count(*) filter (where kind = 'commission_receipt') as commission_receipt_rows,
    round(coalesce(sum(amount) filter (where kind = 'commission_receipt'), 0) * 100)::bigint as commission_receipt_cents,
    count(*) filter (where kind = 'direct_cost') as direct_cost_rows,
    (-round(coalesce(sum(amount) filter (where kind = 'direct_cost'), 0) * 100))::bigint as direct_cost_cents,
    count(*) filter (where kind = 'refund') as refund_rows,
    round(coalesce(sum(amount) filter (where kind = 'refund'), 0) * 100)::bigint as refund_cents
  from public.ledger_transactions
  where order_id is not null and btrim(order_id) <> ''
  group by user_id, order_id
),
order_cash as (
  select
    o.user_id,
    o.id as order_id,
    o.order_code,
    o.status as order_status,
    case when o.status in ('cancelled', 'refunded') then o.status else 'normal' end as order_group,
    case when o.settlement_mode = 'guest_pay_commission' then 'guest_pay_commission'
         when o.settlement_mode = 'no_funds' then 'no_funds'
         else 'agency_pay' end as settlement_mode,
    round(coalesce(o.received, 0) * 100)::bigint as order_customer_receipt_cents,
    round(coalesce(o.supplier_paid, 0) * 100)::bigint as order_supplier_payment_cents,
    round(coalesce(o.commission_received, 0) * 100)::bigint as order_commission_receipt_cents,
    round(coalesce(o.direct_cost, 0) * 100)::bigint as order_direct_cost_cents,
    coalesce(l.customer_receipt_cents, 0) as ledger_customer_receipt_cents,
    coalesce(l.customer_receipt_rows, 0) as ledger_customer_receipt_rows,
    coalesce(l.supplier_payment_cents, 0) as ledger_supplier_payment_cents,
    coalesce(l.supplier_payment_rows, 0) as ledger_supplier_payment_rows,
    coalesce(l.commission_receipt_cents, 0) as ledger_commission_receipt_cents,
    coalesce(l.commission_receipt_rows, 0) as ledger_commission_receipt_rows,
    coalesce(l.direct_cost_cents, 0) as ledger_direct_cost_cents,
    coalesce(l.direct_cost_rows, 0) as ledger_direct_cost_rows,
    coalesce(l.refund_cents, 0) as ledger_refund_cents,
    coalesce(l.refund_rows, 0) as ledger_refund_rows
  from public.orders o
  left join ledger_by_order l on l.user_id = o.user_id and l.order_id = o.id
),
category_facts as (
  select user_id, order_id, order_code, order_status, order_group, settlement_mode,
         'customer_receipt'::text as category,
         order_customer_receipt_cents as order_cents,
         ledger_customer_receipt_cents as ledger_cents,
         ledger_customer_receipt_rows as flow_count
  from order_cash
  where settlement_mode = 'agency_pay'
     or order_customer_receipt_cents <> 0
     or ledger_customer_receipt_cents <> 0
     or ledger_customer_receipt_rows > 0
  union all
  select user_id, order_id, order_code, order_status, order_group, settlement_mode,
         'supplier_payment'::text,
         order_supplier_payment_cents,
         ledger_supplier_payment_cents,
         ledger_supplier_payment_rows
  from order_cash
  where settlement_mode = 'agency_pay'
     or order_supplier_payment_cents <> 0
     or ledger_supplier_payment_cents <> 0
     or ledger_supplier_payment_rows > 0
  union all
  select user_id, order_id, order_code, order_status, order_group, settlement_mode,
         'commission_receipt'::text,
         order_commission_receipt_cents,
         ledger_commission_receipt_cents,
         ledger_commission_receipt_rows
  from order_cash
  where settlement_mode = 'guest_pay_commission'
     or order_commission_receipt_cents <> 0
     or ledger_commission_receipt_cents <> 0
     or ledger_commission_receipt_rows > 0
  union all
  select user_id, order_id, order_code, order_status, order_group, settlement_mode,
         'direct_cost'::text,
         order_direct_cost_cents,
         ledger_direct_cost_cents,
         ledger_direct_cost_rows
  from order_cash
  where settlement_mode = 'guest_pay_commission'
     or order_direct_cost_cents <> 0
     or ledger_direct_cost_cents <> 0
     or ledger_direct_cost_rows > 0
),
reconciliation_base as (
  select *, ledger_cents - order_cents as difference_cents
  from category_facts
),
reconciliation as (
  select *,
    case
      when flow_count = 0 and order_cents = 0 then 'no_flow'
      when flow_count = 0 then 'missing_flow'
      when ledger_cents = 0 and difference_cents = 0 then 'net_zero_match'
      when ledger_cents = 0 then 'net_zero_difference'
      when difference_cents = 0 then 'match'
      else 'amount_mismatch'
    end as classification
  from reconciliation_base
)
select
  user_id,
  order_group,
  case when grouping(category) = 1 then 'ALL' else category end as category,
  count(distinct order_id) as order_count,
  count(*) as category_row_count,
  count(*) filter (where difference_cents <> 0) as difference_row_count,
  count(distinct order_id) filter (where difference_cents <> 0) as difference_order_count,
  sum(order_cents) as order_total_cents,
  sum(ledger_cents) as ledger_total_cents,
  sum(difference_cents) as difference_total_cents,
  sum(abs(difference_cents)) as absolute_difference_cents,
  count(*) filter (where classification = 'no_flow') as no_flow_count,
  count(*) filter (where classification = 'missing_flow') as missing_flow_count,
  count(*) filter (where classification = 'net_zero_match') as net_zero_match_count,
  count(*) filter (where classification = 'net_zero_difference') as net_zero_difference_count,
  count(*) filter (where classification = 'match') as matched_count,
  count(*) filter (where classification = 'amount_mismatch') as amount_mismatch_count
from reconciliation
group by grouping sets ((user_id, order_group, category), (user_id, order_group))
order by user_id, order_group, case when grouping(category) = 1 then 0 else 1 end, category;

-- [2] 差异与待核对明细（不输出旅客信息）
with ledger_by_order as (
  select
    user_id,
    order_id,
    count(*) filter (where kind = 'customer_receipt') as customer_receipt_rows,
    round(coalesce(sum(amount) filter (where kind = 'customer_receipt'), 0) * 100)::bigint as customer_receipt_cents,
    count(*) filter (where kind = 'supplier_payment') as supplier_payment_rows,
    (-round(coalesce(sum(amount) filter (where kind = 'supplier_payment'), 0) * 100))::bigint as supplier_payment_cents,
    count(*) filter (where kind = 'commission_receipt') as commission_receipt_rows,
    round(coalesce(sum(amount) filter (where kind = 'commission_receipt'), 0) * 100)::bigint as commission_receipt_cents,
    count(*) filter (where kind = 'direct_cost') as direct_cost_rows,
    (-round(coalesce(sum(amount) filter (where kind = 'direct_cost'), 0) * 100))::bigint as direct_cost_cents,
    count(*) filter (where kind = 'refund') as refund_rows,
    round(coalesce(sum(amount) filter (where kind = 'refund'), 0) * 100)::bigint as refund_cents
  from public.ledger_transactions
  where order_id is not null and btrim(order_id) <> ''
  group by user_id, order_id
),
order_cash as (
  select
    o.user_id,
    o.id as order_id,
    o.order_code,
    o.status as order_status,
    case when o.status in ('cancelled', 'refunded') then o.status else 'normal' end as order_group,
    case when o.settlement_mode = 'guest_pay_commission' then 'guest_pay_commission'
         when o.settlement_mode = 'no_funds' then 'no_funds'
         else 'agency_pay' end as settlement_mode,
    round(coalesce(o.received, 0) * 100)::bigint as order_customer_receipt_cents,
    round(coalesce(o.supplier_paid, 0) * 100)::bigint as order_supplier_payment_cents,
    round(coalesce(o.commission_received, 0) * 100)::bigint as order_commission_receipt_cents,
    round(coalesce(o.direct_cost, 0) * 100)::bigint as order_direct_cost_cents,
    coalesce(l.customer_receipt_cents, 0) as ledger_customer_receipt_cents,
    coalesce(l.customer_receipt_rows, 0) as ledger_customer_receipt_rows,
    coalesce(l.supplier_payment_cents, 0) as ledger_supplier_payment_cents,
    coalesce(l.supplier_payment_rows, 0) as ledger_supplier_payment_rows,
    coalesce(l.commission_receipt_cents, 0) as ledger_commission_receipt_cents,
    coalesce(l.commission_receipt_rows, 0) as ledger_commission_receipt_rows,
    coalesce(l.direct_cost_cents, 0) as ledger_direct_cost_cents,
    coalesce(l.direct_cost_rows, 0) as ledger_direct_cost_rows
  from public.orders o
  left join ledger_by_order l on l.user_id = o.user_id and l.order_id = o.id
),
category_facts as (
  select user_id, order_id, order_code, order_status, order_group, settlement_mode,
         'customer_receipt'::text as category,
         order_customer_receipt_cents as order_cents,
         ledger_customer_receipt_cents as ledger_cents,
         ledger_customer_receipt_rows as flow_count
  from order_cash
  where settlement_mode = 'agency_pay'
     or order_customer_receipt_cents <> 0
     or ledger_customer_receipt_cents <> 0
     or ledger_customer_receipt_rows > 0
  union all
  select user_id, order_id, order_code, order_status, order_group, settlement_mode,
         'supplier_payment'::text,
         order_supplier_payment_cents,
         ledger_supplier_payment_cents,
         ledger_supplier_payment_rows
  from order_cash
  where settlement_mode = 'agency_pay'
     or order_supplier_payment_cents <> 0
     or ledger_supplier_payment_cents <> 0
     or ledger_supplier_payment_rows > 0
  union all
  select user_id, order_id, order_code, order_status, order_group, settlement_mode,
         'commission_receipt'::text,
         order_commission_receipt_cents,
         ledger_commission_receipt_cents,
         ledger_commission_receipt_rows
  from order_cash
  where settlement_mode = 'guest_pay_commission'
     or order_commission_receipt_cents <> 0
     or ledger_commission_receipt_cents <> 0
     or ledger_commission_receipt_rows > 0
  union all
  select user_id, order_id, order_code, order_status, order_group, settlement_mode,
         'direct_cost'::text,
         order_direct_cost_cents,
         ledger_direct_cost_cents,
         ledger_direct_cost_rows
  from order_cash
  where settlement_mode = 'guest_pay_commission'
     or order_direct_cost_cents <> 0
     or ledger_direct_cost_cents <> 0
     or ledger_direct_cost_rows > 0
),
reconciliation_base as (
  select *, ledger_cents - order_cents as difference_cents
  from category_facts
),
reconciliation as (
  select *,
    case
      when flow_count = 0 and order_cents = 0 then 'no_flow'
      when flow_count = 0 then 'missing_flow'
      when ledger_cents = 0 and difference_cents = 0 then 'net_zero_match'
      when ledger_cents = 0 then 'net_zero_difference'
      when difference_cents = 0 then 'match'
      else 'amount_mismatch'
    end as classification
  from reconciliation_base
)
select
  user_id,
  order_group,
  order_id,
  order_code,
  order_status,
  settlement_mode,
  category,
  order_cents,
  ledger_cents,
  difference_cents,
  flow_count,
  classification,
  case classification
    when 'no_flow' then '订单金额为0且无资金流水'
    when 'missing_flow' then '订单金额有值但无资金流水'
    when 'net_zero_match' then '有流水但净额为0，订单金额也为0'
    when 'net_zero_difference' then '有流水但净额为0，与订单金额不一致'
    when 'amount_mismatch' then '订单金额与流水净额不一致'
    else '需核对'
  end as review_reason
from reconciliation
where classification <> 'match'
order by user_id, order_group, classification, order_id, category;

-- [3] 客户侧原始收款、退款与净额（取消/退款订单，以及存在退款流水的订单）
with ledger_by_order as (
  select
    user_id,
    order_id,
    count(*) filter (where kind = 'customer_receipt') as customer_receipt_rows,
    round(coalesce(sum(amount) filter (where kind = 'customer_receipt'), 0) * 100)::bigint as customer_receipt_cents,
    count(*) filter (where kind = 'refund') as refund_rows,
    round(coalesce(sum(amount) filter (where kind = 'refund'), 0) * 100)::bigint as refund_cents
  from public.ledger_transactions
  where order_id is not null and btrim(order_id) <> ''
  group by user_id, order_id
),
order_refund as (
  select
    o.user_id,
    o.id as order_id,
    o.order_code,
    case when o.status in ('cancelled', 'refunded') then o.status else 'normal' end as order_group,
    round(coalesce(o.received, 0) * 100)::bigint as order_received_cents,
    coalesce(l.customer_receipt_cents, 0) as original_receipt_cents,
    coalesce(l.refund_cents, 0) as refund_cents,
    coalesce(l.customer_receipt_cents, 0) + coalesce(l.refund_cents, 0) as net_customer_cents,
    coalesce(l.customer_receipt_rows, 0) as receipt_rows,
    coalesce(l.refund_rows, 0) as refund_rows
  from public.orders o
  left join ledger_by_order l on l.user_id = o.user_id and l.order_id = o.id
)
select
  user_id,
  order_id,
  order_code,
  order_group,
  order_received_cents,
  original_receipt_cents,
  refund_cents,
  net_customer_cents,
  receipt_rows,
  refund_rows,
  case when order_group <> 'normal' then greatest(0, net_customer_cents) else 0 end as pending_refund_cents
from order_refund
where refund_rows > 0
   or (order_group <> 'normal' and (order_received_cents <> 0 or receipt_rows > 0))
order by user_id, order_group, order_id;

-- [4] 无订单关联流水与孤立流水
with anomalies as (
  select
    'unlinked_order'::text as anomaly_type,
    lt.user_id,
    lt.id as ledger_id,
    lt.order_id,
    lt.kind,
    round(lt.amount * 100)::bigint as amount_cents,
    lt.occurred_at,
    lt.source
  from public.ledger_transactions lt
  where lt.order_id is null or btrim(lt.order_id) = ''
  union all
  select
    'orphan_order'::text,
    lt.user_id,
    lt.id,
    lt.order_id,
    lt.kind,
    round(lt.amount * 100)::bigint,
    lt.occurred_at,
    lt.source
  from public.ledger_transactions lt
  where lt.order_id is not null
    and btrim(lt.order_id) <> ''
    and not exists (
      select 1
      from public.orders o
      where o.user_id = lt.user_id and o.id = lt.order_id
    )
)
select anomaly_type, user_id, ledger_id, order_id, kind, amount_cents, occurred_at, source
from anomalies
order by user_id, anomaly_type, occurred_at, ledger_id;

-- [5] 同账号重复编号（不跨账号合并）
with identifiers as (
  select
    user_id,
    'order_code'::text as identifier_kind,
    btrim(order_code) as identifier_value,
    count(*) as record_count,
    string_agg(id, ', ' order by id) as order_ids
  from public.orders
  where btrim(coalesce(order_code, '')) <> ''
  group by user_id, btrim(order_code)
  union all
  select
    user_id,
    'platform_order_no'::text,
    btrim(platform_order_no),
    count(*),
    string_agg(id, ', ' order by id)
  from public.orders
  where btrim(coalesce(platform_order_no, '')) <> ''
  group by user_id, btrim(platform_order_no)
)
select user_id, identifier_kind, identifier_value, record_count, order_ids
from identifiers
where record_count > 1
order by user_id, identifier_kind, identifier_value;

-- [6] 疑似重复业务组合（仅列复核原因，不自动合并）
select
  o.user_id,
  lower(btrim(coalesce(o.supplier, ''))) as supplier_key,
  lower(btrim(coalesce(o.confirmation, ''))) as confirmation_key,
  o.service_date,
  count(*) as record_count,
  string_agg(o.id, ', ' order by o.id) as order_ids,
  string_agg(distinct nullif(btrim(coalesce(o.product, '')), ''), ' / ') as product_names,
  count(distinct lower(btrim(coalesce(o.customer, '')))) as customer_count,
  sum(round(coalesce(o.gmv, 0) * 100))::bigint as gmv_total_cents,
  sum(round(coalesce(o.received, 0) * 100))::bigint as received_total_cents,
  '同账号、同供应商、同确认号、同业务日期；需人工比较产品、客人、金额和拆单关系，禁止自动合并'::text as review_reason
from public.orders o
where btrim(coalesce(o.confirmation, '')) <> ''
  and o.service_date is not null
group by o.user_id, lower(btrim(coalesce(o.supplier, ''))), lower(btrim(coalesce(o.confirmation, ''))), o.service_date
having count(*) > 1
order by o.user_id, supplier_key, confirmation_key, o.service_date;

-- [7] 导入批次声明行数与实际订单行数
select
  b.user_id,
  b.id as batch_id,
  b.file_name,
  b.sheet_name,
  b.status,
  b.row_count as declared_rows,
  count(o.id) as actual_rows,
  count(distinct o.source_row) as distinct_source_rows,
  b.row_count - count(o.id) as row_difference,
  b.created_at,
  b.reverted_at
from public.import_batches b
left join public.orders o
  on o.user_id = b.user_id and o.import_batch_id = b.id
group by b.user_id, b.id, b.file_name, b.sheet_name, b.status, b.row_count, b.created_at, b.reverted_at
order by b.user_id, b.created_at, b.id;

-- [8] 旧 IM- 编号订单清单（只列现状，不推断来源批次）
select
  o.user_id,
  o.id as order_id,
  o.order_code,
  o.import_batch_id,
  o.source_row,
  o.status,
  o.created_at
from public.orders o
where o.id ~ '^IM-[0-9]+$'
   or o.order_code ~ '^IM-[0-9]+$'
order by o.user_id, o.id;

rollback;
