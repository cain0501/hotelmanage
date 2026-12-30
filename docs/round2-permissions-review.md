# 第二轮 05：权限矩阵评审（待审核，不修改现有账号）

**边界**：本轮没有连接生产库、没有修改任何员工账号或功能授权。只生成只读审计 SQL 和待审迁移 `supabase/pending/20261230100000_round2_permission_and_order_guards.sql`，并在隔离 PGlite 中用合成账号验证。现有权限的变更必须由负责人逐账号确认后再执行。

## 1. 当前实现的问题（本地证据）

1. `20261023120000_ledger_transactions_and_import_batches.sql` 第 61–73 行：
   - `ledger_transactions` 的 SELECT 允许 `ledger.view`、`dashboard.view` 或 `ai.use`；
   - INSERT/UPDATE/DELETE 允许 `orders.edit`、`ledger.view` 或 `ai.use`。
   结果是“只读流水”“只编辑订单”或“只使用 AI”的员工都可直接写资金流水。
2. `20261021120000_multi_user_access_control.sql` 第 180–193 行：
   - `orders` 的 INSERT/UPDATE 允许 `orders.edit` 或 `ai.use`，AI 权限可绕过订单编辑授权直接改订单；
   - `other_income` 的 INSERT/UPDATE 允许 `other_income.manage` 或 `ai.use`；
   - `orders` 的 DELETE 仅要求 `orders.delete`，没有服务端一致性校验。
3. `20261114110000_channel_batch_replace.sql` 的 `confirm_assistant_batch_replace` 只校验操作归属、状态和字段白名单，没有在确认时重新检查 `ai.use` 与 `orders.edit`。
4. 订单读取策略允许 `orders.view`、`dashboard.view`、`ledger.view` 或 `ai.use`，这是目前各岗位查看业务数据的基础；目标矩阵不扩大任何人的读取范围。
5. `supabase/functions/ai-accounting` 的 AI 查询 RPC 使用 `security invoker`，仍受订单/其它收入 RLS 限制；它们不是本次越权问题来源。`ai.use` 账号能否查询哪些范围仍由管理员功能授权决定。

## 2. 目标权限矩阵与验收要求

| 仅具有的能力 | 建议允许 | 验收时必须验证 |
|---|---|---|
| 看板或流水查看 | 业务所需的本人数据读取 | 无法通过界面、直接数据请求或 AI 确认写账 |
| AI 工作台 | 查询获准范围、生成草稿 | 确认时重新校验订单和资金权限 |
| 订单编辑 | 修改获准的非资金字段 | 不得借修改订单金额绕过收付款授权 |
| 收付款、退款与冲销 | 按明确授权分别登记 | 保留原始事实、操作者和操作标识 |

## 3. 待审方案（与 SQL 文件对应）

### 3.1 新增默认关闭的功能权限

在 `feature_catalog` 增加：

- `ledger.record`：登记收款、供应商付款、平台返佣等资金事实，默认关闭；
- `ledger.adjust`：退款、冲销、金额更正等财务调整，默认关闭，前端退款入口在正式调整 RPC 完成前继续暂停。

待审 SQL 只插入/更新功能目录，不修改任何现有用户的 `user_feature_permissions`，不自动授权现有账号。

### 3.2 数据库层权限边界

| 对象/操作 | 待审后的规则 |
|---|---|
| `ledger_transactions` SELECT | 维持本人且 `ledger.view` / `dashboard.view` / `ai.use` |
| `ledger_transactions` INSERT/UPDATE/DELETE | 删除客户端直接策略；只能由受控 security definer RPC 写入 |
| `orders` SELECT | 维持本人且原有查看权限 |
| `orders` INSERT/UPDATE | 只允许本人且有 `orders.edit`；`ai.use` 不再直接放行 |
| `orders` DELETE | 删除客户端直接删除策略；等待服务端一致性删除 RPC 后再开放 |
| 普通订单编辑财务字段 | `gmv`、`cost`、`received`、收付款状态、结算方式、返佣、直接费用等改动必须走原子 RPC；直接 UPDATE 被触发器拒绝 |
| 普通订单编辑减少已登记事实 | 数据库触发器和原子 RPC 双重拒绝；财务更正、退款、冲销需专门 RPC |
| `import_batches` | 客户端只读；创建/提交/撤回走导入 RPC |
| `other_income` 写 | 需要 `other_income.manage`；`ai.use` 不再直接放行 |
| AI 批量确认 | `confirm_assistant_batch_replace` 重新校验 `ai.use` + `orders.edit`，且字段白名单仍不包含金额/收付款/结算字段 |
| 订单保存请求日志、导入批次明细 | 客户端无直接读权限；由 security definer RPC 维护，审计用途 |

### 3.3 对现有账号和工作流的影响（必须人工审核）

1. **只读流水 / 看板查看人员**：失去直接写流水能力，读取范围不变。这是本次修复的目标。
2. **只有 `orders.edit` 的订单编辑人员**：仍可编辑非资金字段；涉及收款/付款/返佣等资金事实保存前，管理员需为其确认是否授予 `ledger.record`。未授权时原子 RPC 会返回权限错误，不能静默写订单。
3. **兼任财务的操作员**：如同时需要登记收付款，需同时保留 `orders.edit` 并授予 `ledger.record`；退款/冲销还需 `ledger.adjust`，且正式调整 RPC 尚未开放。
4. **只有 `ai.use` 的 AI 用户**：不能再直接新增/修改订单或其它收入；可由管理员按业务需要额外授予 `orders.edit` / `other_income.manage`，或仅保留查询和草稿能力。
5. **订单删除人员**：本轮不改变其 `orders.delete` 授权，但客户端直接删除入口暂时关闭；需等待带服务端一致性校验的删除 RPC。
6. **导入人员**：提交导入需要 `orders.import` + `orders.edit`，含实收金额的批次还需要 `ledger.record`；撤回还需要 `orders.delete`，删除导入流水还需要 `ledger.adjust`。这些组合需管理员逐账号确认。
7. **管理员**：`has_feature` 仍按既有规则对管理员放行；管理员也仍需走受控 RPC 写资金流水，不能绕过 RLS 直接写表。

本轮未上线、未修改任何现有账号；上线前应先用 `scripts/supabase-round2-permissions-readonly.sql` 生成受影响账号数量与清单，提交负责人确认，再另行执行授权。

## 4. 隔离测试实证

`node scripts/check-round2-sql.mjs` 使用合成账号和合成数据验证：

- 只有 `ledger.view`：能读取本人流水，直接 INSERT 被 RLS 拒绝，直接 UPDATE/DELETE 返回 0 行；
- 只有 `orders.edit`：能通过 RPC 创建零资金订单、能改非资金字段；直接改收付款字段被触发器拒绝；通过原子 RPC 增加实收因缺少 `ledger.record` 被拒绝；
- 同时有 `orders.edit` + `ledger.record`：原子保存成功，订单和流水同一事务写入；直接写流水仍被拒绝；
- 只有 `ai.use`：不能直接创建订单/其它收入；AI 批量确认缺少 `orders.edit` 被拒绝，授权后由服务端函数确认成功；
- 有 `orders.delete` 的账号直接删除订单返回 0 行；其他账号读取不到订单；
- 版本冲突、请求编号重复/内容冲突、流水失败回滚、草稿失败回滚均在隔离库验证。

以上是 RLS/触发器/安全函数的行为测试，不等于生产账号授权或线上实际配置已验证。实际员工权限调整保留为待审核方案。
