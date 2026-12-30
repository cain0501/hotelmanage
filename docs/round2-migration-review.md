# 第二轮 04：迁移与部署差异核对（待审）

**边界**：本轮没有连接生产库、没有执行线上查询、没有部署函数或迁移。以下“线上证据”来自 `DEEPSEEK-OPTIMIZATION.md` 记录的只读审查快照；本轮只能核对本地定义与快照的特征是否一致，不能把“特征一致”当作“线上定义逐字一致”。未确认的定义全部保留为“部分相同”或“未验证”，不据此重放迁移，也不写入迁移登记表。

本地迁移 16 个，线上已登记 13 个。差集为以下 3 个版本：

| 本地版本 | 线上登记 | 线上已有证据（快照） | 本轮结论 |
|---|---|---|---|
| 20261113090000_order_intake_fields_and_attachments.sql | 未登记 | 10 个订单扩展字段、附件表、3 个索引、6 条相关策略、私有附件桶 | 部分相同，定义待线上只读核对 |
| 20261114110000_channel_batch_replace.sql | 未登记 | 函数包含渠道更新和 `__ANY__` 分支 | 部分相同，完整定义和授权待核对 |
| 20261229130000_travel_raw_price_permission.sql | 未登记 | `travel.raw_price` 功能存在、默认关闭 | 部分相同，目录字段和实际授权/展示待核对 |

## 1. 20261113090000：订单材料字段与附件

本地定义（`supabase/migrations/20261113090000_order_intake_fields_and_attachments.sql`）：

- `public.orders` 新增 10 列：`channel`、`platform_order_no`、`guest_names`、`guest_count`、`meal_plan`、`check_out_date`、`upstream_name`、`payment_deadline`、`cancel_policy`、`free_cancel_until`。
- 2 个检查约束：渠道白名单和取消策略白名单。
- 3 个索引：平台订单号唯一索引、付款截止时间索引、附件订单索引。
- `public.order_attachments`：UUID 主键、用户归属外键、订单外键、类型/大小检查、存储路径唯一约束。
- 6 条 RLS 策略：`order_attachments` 3 条，`storage.objects` 3 条；附件桶 `order-attachments` 为非公开。

线上快照只确认了“10 个字段、附件表、3 个索引、6 条策略、私有桶”的数量/存在性，未取得：

1. 每列的类型、默认值、`not null` 和检查约束表达式；
2. 3 个索引的列顺序和 `where` 条件；
3. 附件表的唯一约束、外键、检查约束与删除级联；
4. 6 条策略的角色、命令、using/with check 以及附件路径归属规则；
5. 桶的 `public` 值与实际存储策略是否一致。

结论：**部分相同**。必须先在只读会话运行 `scripts/supabase-round2-schema-audit-readonly.sql` 的 [2]–[7]，确认上述定义。没有确认前不生成重放 SQL，不直接补登记。

## 2. 20261114110000：AI 渠道批量替换函数

本地定义：

- `public.confirm_assistant_batch_replace(uuid)` 为 `security definer`、`set search_path = public`；
- 校验登录用户、待确认操作归属、状态、过期时间、`action_type = 'batch_replace'`；
- 允许字段白名单包含 `channel`、`supplier`、`product`、`location`、`booker`、`customer`、`payment_platform`、`confirmation`、`status`；
- 只有 `target_field = 'channel'` 时允许 `from_value = '__ANY__'`；
- 按操作记录中的 `affected_record_ids` 重新核对当前值，确认行数一致后更新，最后将待确认操作标记为 `confirmed`，并在有 `run_id` 时更新运行记录；
- `revoke all ... from public`，仅授权 `authenticated` 执行。

线上快照只确认函数存在并包含渠道更新和 `__ANY__` 分支，未取得完整函数体、`security definer`、`search_path`、ACL 和过期/归属校验的实际实现。结论：**部分相同**。运行审计 SQL 的 [8] 后由负责人核对；线上部署函数源码（Edge Function）仍需另行取得版本信息，不能仅凭数据库函数存在判断。

## 3. 20261229130000：旅行原始报价权限

本地定义只在 `public.feature_catalog` 插入/更新：

```text
feature_key = 'travel.raw_price'
label       = '旅行原始报价'
description = '查看 MCP 原始旅行报价并保留可点击预订链接；未勾选账号按对客价展示且预订入口不可点击'
default_enabled = false
sort_order      = 105
```

线上快照确认功能存在且默认关闭。本地 Edge Function 代码在确认请求时调用 `has_feature('travel.raw_price')`（`supabase/functions/ai-accounting/index.ts` 引用 `TRAVEL_RAW_PRICE_FEATURE`）；线上部署函数是否与本地版本一致、该功能是否真正控制报价展示和预订入口，本轮没有部署源码或浏览器运行验证，结论：**部分相同**。审计 SQL 的 [9] 只核对目录记录；部署函数版本和报价展示仍需负责人提供当前部署版本后核对。

## 4. 登记缺失的处理

- 三份本地版本在线上登记表缺失，不等于完全没有执行。线上字段/函数/功能的证据说明至少其中一部分 effects 已存在；本轮不推断来源，也不自动补登记。
- 禁止整体重放所有本地迁移，禁止直接推送迁移，禁止编辑已应用的历史迁移文件。
- 若只读审计确认某版本定义**完全一致**，登记修复应作为单独的、经负责人审核的操作处理；本轮不生成自动插入登记表的 SQL，以免在定义未核实前制造“已登记”假象。
- 若审计发现定义**部分相同或缺失**，另写增量迁移，并在隔离库演练升级和回退；本轮只在隔离 PGlite 中验证了“旧基线 + 本地全部迁移 + 三份本地版本重复执行 + 待审 05–07 SQL”的可执行性，不代表生产可重放。

## 5. 隔离数据库实测

`node scripts/check-round2-sql.mjs` 在隔离 PGlite 中完成：

1. 按 README 用当前 `supabase-schema.sql` 初始化空白库，再应用 `20261021120000_multi_user_access_control.sql` 及其余本地迁移、待审 SQL；确认新增表、版本列、活动批次部分唯一索引存在，旧指纹索引已移除，订单/流水仍为 0 条。
2. 用历史基线 `tests/sql/fixtures/schema-35eec6b.sql` 加全部 16 个本地迁移构造“模拟现网”（13 个登记 + 3 个效果已存在但缺登记），在隔离库重放三份未登记本地版本后应用待审 05–07 SQL；确认升级链可执行。
3. 以上均为合成库验证，不是生产只读连接，不等于线上定义已经核验。

## 6. 部署前待办（不自动执行）

1. 负责人在生产只读会话运行审计 SQL，保存结构输出；核对三份版本的逐项定义。
2. 根据核对结果决定：登记修复单列审批，或新增增量迁移。任何方案先备份、在隔离环境演练升级/回退，再另行授权发布。
3. 05 权限矩阵和 06/07 待审 SQL 需要单独评审；不因本轮测试通过而自动上线，不自动修改现有员工权限。

