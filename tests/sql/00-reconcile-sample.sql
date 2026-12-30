-- 00 对账用合成样本，数据全部虚构。仅在隔离数据库中执行。
-- 覆盖：两个账号同平台订单号、取消单缺供应商付款流水、两笔互抵流水、
--       部分退款、正常拆单、疑似重复组、批次行数差异、旧 IM- 编号、孤立/无关联流水。

create table public.orders (
  id text not null,
  user_id uuid not null,
  order_code text not null,
  type text not null default 'hotel',
  customer text not null default '',
  supplier text not null default '',
  product text not null default '',
  confirmation text not null default '',
  platform_order_no text,
  gmv numeric not null default 0,
  cost numeric not null default 0,
  received numeric not null default 0,
  supplier_paid numeric not null default 0,
  commission_received numeric not null default 0,
  direct_cost numeric not null default 0,
  settlement_mode text not null default 'agency_pay',
  status text not null default 'booked',
  order_date date,
  service_date date,
  import_batch_id uuid,
  source_row integer,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table public.ledger_transactions (
  id uuid primary key,
  user_id uuid not null,
  order_id text,
  kind text not null,
  amount numeric not null,
  occurred_at date not null,
  source text not null default 'manual'
);

create table public.import_batches (
  id uuid primary key,
  user_id uuid not null,
  file_name text not null default '',
  sheet_name text not null default '',
  file_fingerprint text not null default '',
  row_count integer not null default 0,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  reverted_at timestamptz
);

insert into public.import_batches (id, user_id, file_name, sheet_name, file_fingerprint, row_count, status, created_at)
values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111', 'batch-a.xlsx', '酒店销售', 'sha256:sample-a', 2, 'active', '2026-12-01 10:00:00+08'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '11111111-1111-1111-1111-111111111111', 'batch-b.xlsx', '酒店销售', 'sha256:sample-b', 3, 'active', '2026-12-02 10:00:00+08');

insert into public.orders (
  id, user_id, order_code, type, customer, supplier, product, confirmation, platform_order_no,
  gmv, cost, received, supplier_paid, commission_received, direct_cost, settlement_mode, status,
  order_date, service_date, import_batch_id, source_row, created_at
)
values
  -- 两个账号共享同一个平台订单号；只允许按账号分组。
  ('U1-NORMAL', '11111111-1111-1111-1111-111111111111', 'ORD-00001', 'hotel', '虚构客户甲', '测试酒店', 'Deluxe King', 'CONF-NORMAL', 'S-SHARED-001',
   800, 300, 500, 300, 0, 0, 'agency_pay', 'confirmed', '2026-12-01', '2026-12-10',
   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 4, '2026-12-01 10:01:00+08'),
  ('U1-SPLIT-1', '11111111-1111-1111-1111-111111111111', 'ORD-00002', 'hotel', '虚构客户乙', '测试酒店', 'Deluxe King', 'CONF-SAME', 'S-SPLIT-1',
   1000, 700, 1000, 700, 0, 0, 'agency_pay', 'confirmed', '2026-12-01', '2026-12-10',
   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 8, '2026-12-01 10:02:00+08'),
  ('U1-SPLIT-2', '11111111-1111-1111-1111-111111111111', 'ORD-00003', 'hotel', '虚构客户丙', '测试酒店', 'Deluxe Twin', 'CONF-SAME', 'S-SPLIT-2',
   1200, 800, 1200, 800, 0, 0, 'agency_pay', 'confirmed', '2026-12-02', '2026-12-10',
   'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 6, '2026-12-02 10:01:00+08'),
  -- 取消单：订单字段供应商已付 1,300，但没有任何供应商付款流水。
  ('U1-CANCEL-1300', '11111111-1111-1111-1111-111111111111', 'ORD-00004', 'hotel', '虚构客户丁', '测试酒店', 'Standard Room', 'CONF-CANCEL', null,
   1500, 1300, 0, 1300, 0, 0, 'agency_pay', 'cancelled', '2026-11-01', '2026-11-05',
   null, null, '2026-11-01 10:00:00+08'),
  -- 两笔互抵流水：净额为 0，但不是无流水。
  ('U1-OFFSET', '11111111-1111-1111-1111-111111111111', 'ORD-00005', 'hotel', '虚构客户戊', '测试酒店', 'Offset Room', 'CONF-OFFSET', null,
   0, 0, 0, 0, 0, 0, 'agency_pay', 'confirmed', '2026-10-01', '2026-10-05',
   null, null, '2026-10-01 10:00:00+08'),
  -- 部分退款：原始收款 10,000，退款 8,000，客户净流入 2,000。
  ('U1-REFUND', '11111111-1111-1111-1111-111111111111', 'ORD-00006', 'hotel', '虚构客户己', '测试酒店', 'Refund Room', 'CONF-REFUND', null,
   10000, 9000, 10000, 0, 0, 0, 'agency_pay', 'cancelled', '2026-11-02', '2026-11-08',
   null, null, '2026-11-02 10:00:00+08'),
  -- 取消但还没有退款记录：已收 500 仍留在净额中，等待人工核对。
  ('U1-CANCEL-RECEIPT', '11111111-1111-1111-1111-111111111111', 'ORD-00007', 'hotel', '虚构客户庚', '测试酒店', 'Held Receipt Room', 'CONF-HOLD', null,
   800, 0, 500, 0, 0, 0, 'agency_pay', 'cancelled', '2026-11-03', '2026-11-09',
   null, null, '2026-11-03 10:00:00+08'),
  -- 返佣订单：使用佣金和直接费用类别。
  ('U1-COMMISSION', '11111111-1111-1111-1111-111111111111', 'ORD-00008', 'hotel', '虚构客户辛', '测试酒店', 'Commission Room', 'CONF-COMM', null,
   2000, 0, 0, 0, 100, 20, 'guest_pay_commission', 'confirmed', '2026-12-03', '2026-12-11',
   null, null, '2026-12-03 10:00:00+08'),
  -- 旧 IM- 编号，保留原样；不确定来源批次。
  ('IM-0002', '11111111-1111-1111-1111-111111111111', 'IMP-00002', 'hotel', '虚构客户壬', '测试酒店', 'Legacy Room', 'CONF-LEGACY', null,
   0, 0, 0, 0, 0, 0, 'agency_pay', 'confirmed', '2026-09-01', '2026-09-05',
   null, null, '2026-09-01 10:00:00+08'),
  ('U2-SHARED', '22222222-2222-2222-2222-222222222222', 'ORD-00001', 'hotel', '虚构客户癸', '测试酒店', 'Shared Number Room', 'CONF-SHARED', 'S-SHARED-001',
   900, 0, 0, 0, 0, 0, 'agency_pay', 'confirmed', '2026-12-01', '2026-12-10',
   null, null, '2026-12-01 11:00:00+08'),
  -- 同一账号内的重复平台订单号。
  ('U2-DUP-1', '22222222-2222-2222-2222-222222222222', 'ORD-00002', 'hotel', '虚构客户A', '测试酒店', 'Dup Room A', 'CONF-DUP-A', 'S-DUP-U2',
   400, 0, 0, 0, 0, 0, 'agency_pay', 'confirmed', '2026-11-10', '2026-11-12',
   null, null, '2026-11-10 11:00:00+08'),
  ('U2-DUP-2', '22222222-2222-2222-2222-222222222222', 'ORD-00003', 'hotel', '虚构客户B', '测试酒店', 'Dup Room B', 'CONF-DUP-B', 'S-DUP-U2',
   500, 0, 0, 0, 0, 0, 'agency_pay', 'confirmed', '2026-11-11', '2026-11-13',
   null, null, '2026-11-11 11:00:00+08');

insert into public.ledger_transactions (id, user_id, order_id, kind, amount, occurred_at, source)
values
  ('00000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'U1-NORMAL', 'customer_receipt', 500, '2026-12-01', 'backfill'),
  ('00000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'U1-NORMAL', 'supplier_payment', -300, '2026-12-01', 'backfill'),
  ('00000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'U1-SPLIT-1', 'customer_receipt', 1000, '2026-12-01', 'backfill'),
  ('00000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'U1-SPLIT-1', 'supplier_payment', -700, '2026-12-01', 'backfill'),
  ('00000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'U1-SPLIT-2', 'customer_receipt', 1200, '2026-12-02', 'backfill'),
  ('00000000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'U1-SPLIT-2', 'supplier_payment', -800, '2026-12-02', 'backfill'),
  -- 1,300 差异样本：故意不插入 supplier_payment。
  -- 互抵流水。
  ('00000000-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', 'U1-OFFSET', 'customer_receipt', 100, '2026-10-02', 'manual'),
  ('00000000-0000-0000-0000-000000000008', '11111111-1111-1111-1111-111111111111', 'U1-OFFSET', 'customer_receipt', -100, '2026-10-03', 'manual'),
  -- 部分退款。
  ('00000000-0000-0000-0000-000000000009', '11111111-1111-1111-1111-111111111111', 'U1-REFUND', 'customer_receipt', 10000, '2026-11-02', 'manual'),
  ('00000000-0000-0000-0000-000000000010', '11111111-1111-1111-1111-111111111111', 'U1-REFUND', 'refund', -8000, '2026-11-05', 'manual'),
  -- 取消但已收 500，尚无退款。
  ('00000000-0000-0000-0000-000000000011', '11111111-1111-1111-1111-111111111111', 'U1-CANCEL-RECEIPT', 'customer_receipt', 500, '2026-11-03', 'manual'),
  -- 返佣订单。
  ('00000000-0000-0000-0000-000000000012', '11111111-1111-1111-1111-111111111111', 'U1-COMMISSION', 'commission_receipt', 100, '2026-12-03', 'manual'),
  ('00000000-0000-0000-0000-000000000013', '11111111-1111-1111-1111-111111111111', 'U1-COMMISSION', 'direct_cost', -20, '2026-12-03', 'manual'),
  -- 无订单关联与孤立流水。
  ('00000000-0000-0000-0000-000000000014', '11111111-1111-1111-1111-111111111111', null, 'supplier_payment', -30, '2026-11-21', 'manual'),
  ('00000000-0000-0000-0000-000000000015', '11111111-1111-1111-1111-111111111111', 'MISSING-ORDER', 'customer_receipt', 50, '2026-11-20', 'manual');
