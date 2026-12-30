# 第二轮 07：导入撤回并发一致性与历史保留方案（待审）

## 1. 撤回事务的锁定顺序

`public.revert_import_batch(uuid)` 在同一个数据库事务中按以下顺序执行：

1. 校验 `auth.uid()` 和 `orders.import` + `orders.delete` 权限；
2. 对当前用户和批次 ID 取 `pg_advisory_xact_lock`；
3. `select ... from import_batches where id = ... and user_id = auth.uid() for update` 锁定批次；
4. 对关联订单执行 `order by id for update`，固定顺序获取订单行锁；
5. 按固定顺序锁定这些订单已有的流水行（`order by id for update`）；
6. 在持有上述锁之后调用 `import_batch_revert_assessment`，重新读取订单快照和流水；
7. 存在手工修改、后续收付款或快照不匹配时返回 `blocked` + 需核对订单，不做删除；
8. 仅在核对通过时，只删除本批次、且流水键属于导入快照的导入流水；随后只删除 `import_batch_id` 等于本批次的订单；
9. 将批次标记为 `reverted`，写入 `reverted_at`、`reverted_by`、`revert_summary`。

资金写入 RPC `save_order_with_ledger` 会先对订单行 `for update`，再插入流水。因此撤回在锁定订单后，其他事务不能在“核对完成”与“删除”之间新增该订单的流水或修改订单；它会先等待订单锁。反之，若其他事务先持有订单锁，撤回会等待，等其提交后重新核对并因快照/流水变化而阻止。

## 2. 历史保留策略

撤回采用“可追溯作废，不扩大物理删除范围”：

- 保留 `import_batches` 原始行，只更新状态、撤回人、撤回时间和摘要；
- 保留 `import_batch_items` 的订单快照、来源行和预期流水键，不因撤回而删除；
- 只物理删除两类精确命中的记录：
  1. 该用户、该批次 `import_batch_id` 的订单；
  2. 这些订单中 `source = 'import'` 且 `transaction_key` 属于快照预期键的流水；
- 任何手工新增流水、手工修改订单、来源快照缺失都会先返回 `blocked`，不会进入删除步骤；
- 不删除其它批次、其它账号、非导入流水、批次审计快照或员工权限记录。

如果负责人希望采用完全不物理删除的“作废/冲销”模式，应作为后续业务规则变更另行评审；本轮不擅自扩大或缩小到其它数据范围。

## 3. 真实并发验证方案（需在隔离测试数据库执行）

本地 `scripts/check-round2-sql.mjs` 使用单连接 PGlite，只能验证顺序重试、阻断返回和隔离逻辑，不能证明真实多会话锁行为。以下方案在一次性 Supabase 测试项目或独立 PostgreSQL 测试库、使用两个 psql 会话执行；**不得在生产库执行**。

准备：创建一个已提交的导入批次 `B`，并记录其中一单 `O`。两个会话均使用同一合成测试用户 JWT/会话上下文（或通过测试专用认证设置 `request.jwt.claim.sub`）。

### 场景 A：另一事务先编辑订单，再让撤回尝试

会话 B（先持有订单行锁，模拟正在保存一笔收款）：

```sql
begin;
select id, version, received
from public.orders
where id = :order_id
for update;

-- 在不提交的情况下，用同一合成用户调用原子保存 RPC：
with target as (
  select * from public.orders where id = :order_id
)
select public.save_order_with_ledger(
  (select to_jsonb(t) || jsonb_build_object(
      'received', t.received + 40,
      'payment_status', 'partial',
      'customer_payment_status', 'partial'
    ) from target t),
  (select version from target),
  :new_request_id,
  null, 0, '[]'::jsonb,
  jsonb_build_object('customer_receipt', current_date::text)
);
```

此时会话 B 持有订单锁且尚未提交。会话 A 设置短锁超时后调用撤回，应得到锁超时（`55P03`），而不是“先通过核对、再删除”：

```sql
begin;
set local lock_timeout = '2s';
select public.revert_import_batch(:batch_id);
rollback;
```

随后会话 B 提交。会话 A 再次调用 `preview_import_batch_revert` / `revert_import_batch`，应返回 `blocked`，并在 `blockers` 中列出订单 `O` 的 `order_changed_after_import` / `ledger_changed_after_import`。确认订单和手工流水仍存在。

### 场景 B：撤回先拿到订单锁，保存 RPC 等待或失败

会话 A 先通过只读预览确认批次可撤回，然后在一个事务中持有订单锁（模拟撤回进入锁定步骤）：

```sql
begin;
select id from public.orders
where user_id = auth.uid() and import_batch_id = :batch_id
order by id
for update;
-- 暂不提交，保持锁
```

会话 B 设置短 `lock_timeout` 后调用 `save_order_with_ledger` 增加收款，应得到锁超时（`55P03`），不能插入流水。会话 A 提交实际撤回后，会话 B 重试时必须因订单不存在/版本冲突失败，或刷新后看到订单已撤回；不得出现撤回后仍可写入的孤儿流水。

### 场景 C：两次撤回并发

两个会话同时调用 `revert_import_batch(:batch_id)`。由于 batches 行锁和 advisory lock 串行化，预期一个返回 `reverted`，另一个返回 `already_reverted`（或阻塞后返回同一批次状态）；`orders` 和 `ledger_transactions` 删除计数只能发生一次，`import_batch_items` 始终保留。

### 验收记录

在测试库执行后记录：会话 ID、锁等待/超时、返回状态、订单/流水删除计数、`import_batch_items` 数量、双方事务隔离级别、执行时间和是否回滚。上述真实多会话结果本轮尚未取得，需负责人测试环境授权后补充。

## 4. 自动化覆盖边界

- `scripts/check-round2-sql.mjs` 已覆盖：正常撤回、后续手工收款导致 `blocked`、订单/流水快照保留、跨账号隔离、撤回后新批次重导。
- `tests/round2-sql-contract-regression.mjs` 已校验 SQL 中存在固定顺序订单锁、流水锁，以及评估调用位于加锁之后。
- 未覆盖：真实两个数据库会话的锁等待、`55P03`、事务隔离级别和并发双击。原因及补充方案见上。
