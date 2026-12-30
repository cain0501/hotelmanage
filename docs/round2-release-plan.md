# 第二轮发布、旧客户端兼容、权限开通与回退方案（待审）

**状态**：本轮只完成本地代码、待审 SQL、隔离数据库和本地浏览器验证；没有部署。以下步骤必须由负责人批准后另行执行，生产数据库不得直接修改。

## 1. 生产升级顺序

1. **前置审批和备份**
   - 负责人确认本轮 05–07 待审 SQL、权限名单、维护窗口和回退负责人；
   - 创建可恢复备份并完成一次隔离恢复演练，记录恢复点和恢复耗时；
   - 在只读会话运行 `scripts/supabase-round2-schema-audit-readonly.sql` 和 `scripts/supabase-round2-permissions-readonly.sql`，确认 04 的三份未登记迁移定义和受影响员工数量；
   - 在只读会话按统一财务规则体检历史订单（未收却有实收、收付款状态与金额不一致、供应商已付超过成本、无需资金模式仍有成本/佣金等），列出需业务核对的订单；**不自动修正历史数据**，并提前告知操作员这些订单在财务字段变更时会被数据库拒绝；
   - 在只读会话核对 `supabase_realtime` publication 是否包含 `orders`、`other_income`、`ledger_transactions`，并读取 `pg_class.relreplident`：RLS 下默认 REPLICA IDENTITY 的 DELETE `old` 通常只含主键列；订单/其它收入主键含 `user_id`，流水主键只有 `id`。**本轮未修改生产数据库的 REPLICA IDENTITY**；如负责人后续批准 `alter table public.ledger_transactions replica identity full`，可恢复流水的服务端 `user_id` 订阅过滤，需单独评审、备份和回退；
   - 未完成定义核对前，不自动补迁移登记、不重放三份本地迁移。
2. **进入维护写入冻结**
   - 停止新的订单/流水/导入/其它收入写入，或限制为只读并通知所有操作员关闭旧页面；
   - 读取不受影响；
   - 记录冻结开始时间，后续对账只按此时间点切分新增变动。
3. **按顺序应用待审 SQL（仅负责人授权的环境）**
   - `supabase/pending/20261230100000_round2_permission_and_order_guards.sql`（权限、版本、财务写保护触发器、统一财务一致性 `assert_order_financial_consistency`、客户端写策略收紧；INSERT 订单必须有财务/导入写入上下文）；
   - `supabase/pending/20261230110000_round2_order_atomic_save.sql`（订单/流水/草稿原子 RPC，7 参数并逐类校验明确的资金发生日期）；
   - `supabase/pending/20261230120000_round2_import_transaction.sql`（导入原子提交、明确的 `import_batches.financial_date`、预览撤回、并发锁和审计快照）。
   三份 SQL 各自以事务包裹；失败时由数据库回滚该份事务，必须停止后续步骤并报告错误，不得用“先恢复旧策略”掩盖失败。
4. **按批准名单开通权限**
   - 新功能 `ledger.record`、`ledger.adjust` 默认均为关闭；
   - 只按管理员审核后的用户 ID 写入 `user_feature_permissions`，不批量授权所有已批准用户；
   - 授权后用只读 SQL 复核每个账号的实际功能集合。
5. **发布前端缓存版本 `20261230-117`**
   - `public/index.html` 的脚本、样式和版本号已更新到 `20261230-117`，用于打破旧缓存；
   - 第三轮没有新增或修改数据库迁移、索引、RLS 策略或 Edge Functions；只新增了只读体检脚本 `scripts/supabase-round3-performance-audit-readonly.sql`，不得把它当作迁移执行；
   - 前端脚本加载顺序为：Supabase 客户端 → `shared/domain.js`、`shared/calculator.js`、`shared/ledger-core.js`、`shared/import-core.js`、`shared/cloud-paging.js`、`shared/vendor-loader.js`、`shared/view-render.js` → `app.js` → `dusk-motion.js`；必须部署完整 `public/shared/` 和 `public/vendor/`；
   - XLSX、Mammoth、ECharts 已从首屏静态脚本改为按需加载，但仍必须随前端一起发布到本地 `public/vendor/`；缺少这些文件会导致导入/Word/图表功能加载失败，但不影响登录和阅读；
   - 先发布静态资源，再通知所有操作员强制刷新/重新打开页面；
   - 旧页面在刷新前禁止继续写入（维护窗口保留到这一步完成）。
6. **发布后冒烟检查（使用已批准的真实业务数据和操作员）**
   - 读取订单、看板、流水；
   - 确认首屏 HTML 不再静态加载 XLSX/Mammoth/ECharts，看板图表能从本地 vendor 异步加载；首次导入才出现 XLSX 脚本且只出现一次；Word 功能未使用时 Mammoth 不加载；
   - 确认切到订单/流水/其它收入时对应页面会补渲染，切回看板月份和图表按当前北京时间更新；
   - 手工新建/编辑订单并通过 RPC 保存；
   - 验证数据库会拒绝付款状态与实收金额、新旧付款状态不一致、供应商状态与已付金额（含 `unknown` 非零已付）、返佣状态与预计/到账金额、结算模式与成本/佣金互相矛盾的写入；仅用测试数据验证，不修改历史异常订单；
   - 登记一笔收款/返佣，确认资金日期为操作日或明确填写日期，流水与订单同一事务；
   - 使用一份已批准的真实导入文件先看预览，再提交；确认无覆盖其他批次；
   - 用两个已批准账号验证导入预览不会跨账号残留；旧账号的延迟响应不得在新账号页面出现预览或可提交按钮；
   - 只在测试批次上验证撤回预览；生产数据不得用测试文件随意导入或撤回；
   - 检查 `save_order_with_ledger`、`commit_import_batch`、`preview_import_batch_revert`、`revert_import_batch` 的失败日志和 `order_save_requests`。
7. **解除写冻结并观察**
   - 负责人确认冒烟检查通过后恢复写入；
   - 对冻结前后的统计口径做对账，记录合法新增变动；出现无法解释的差异、重复写账、跨账号访问或部分提交立即停止写入并升级处理。

## 2. 旧客户端兼容策略

旧版本页面（缓存版本 112 及更早）在数据库应用 05–07 后有意识地进入 **fail-closed** 状态：

- 旧客户端直接删除/修改/插入 `ledger_transactions` 的请求会被 RLS 拒绝；
- 旧客户端直接写 `orders` 金融字段或 AI 权限直接写订单/其它收入会被策略/触发器拒绝；
- 旧客户端删除订单会被 RLS 拒绝（`orders_delete_own` 已移除）；
- 旧客户端（缓存版本 112 及更早）不能提交新版导入或撤回（新版前端调用独立 RPC，并传 `import_batches.financial_date`）；旧订单 RPC 调用缺少 `p_financial_dates`，涉及资金的保存会失败，不得作为兼容写入入口长期保留；
- 旧客户端的订单和流水**读取**保留，不能因为兼容旧写入口而恢复自动删账或绕过服务端校验。

因此发布必须在维护窗口内完成“数据库 → 权限 → 前端缓存版本 113”。旧页面刷新后使用新 RPC；不得同时保留一个允许旧页面直接写资金流水的兼容开关。若操作员仍停留在旧页面，应只读或关闭，等待刷新。

## 3. 权限开通清单（逐账号审核）

| 角色/工作内容 | 必须保留/开通 | 说明 |
|---|---|---|
| 仅看板/流水查看 | 原有 `dashboard.view` / `ledger.view` 等读取权限 | 不授予 `ledger.record` / `ledger.adjust`；不能直接写流水 |
| 普通订单编辑（不登记收付款） | `orders.view` + `orders.edit` | 只能改非资金字段；资金字段保存会被数据库拒绝 |
| 订单编辑兼收付款登记 | `orders.view` + `orders.edit` + `ledger.record` | 原子 RPC 才能增加收款/付款/返佣；不建议只开 `ledger.record` 而关闭 `orders.edit` |
| 财务退款/冲销（当前入口仍暂停） | 预留 `ledger.adjust` | 正式退款/冲销 RPC 完成前不开前端入口；本轮不自动授予 |
| 导入操作员 | `orders.view` + `orders.edit` + `orders.import` | 含实收的批次还需 `ledger.record` |
| 导入撤回操作员 | 上述权限 + `orders.delete`；涉及导入流水撤回还需 `ledger.adjust` | 只允许撤回纯导入且无后续手工修改的批次 |
| AI 工作台用户 | `ai.use`（查询/草稿）；保存订单需 `orders.edit`；保存其它收入需 `other_income.manage` | AI 不再单独放行订单/其它收入写入 |
| 管理员账号 | 保持既有管理员身份 | 管理员功能权限仍由 `has_feature` 既有规则处理；不自动修改员工账号 |

权限开通前先用 `scripts/supabase-round2-permissions-readonly.sql` 输出受影响用户 ID、角色和当前功能集合，逐项由负责人签字确认。不得把本表理解为自动授权命令。

## 4. 失败回退方案

### 4.1 SQL 应用失败（事务内）

- 05、06、07 每份都在显式 `begin ... commit` 中执行；单份语句失败时数据库回滚该份事务；
- 停止后续 SQL 和前端发布，保留错误输出，不执行“整体重放全部迁移”；
- 修复原因后从失败的那一份重新演练隔离环境，再重新走审批。

### 4.2 数据库已升级但前端尚未完成发布

- 保持维护写入冻结，完成前端版本 113 发布；
- 不允许回退到会直接写流水的旧客户端；
- 如果必须中止，先在只读/维护状态评估是否已有新格式数据，再按已批准的回退迁移处理，不能直接依赖旧前端继续写。

### 4.3 前端发布后发现缺陷

- 立即停止写入/先关闭新的收付款、导入、撤回入口；
- **优先修复前向发布**：保持 05–07 数据库保护不变，发布修正后的前端（同缓存版本策略或递增版本）；
- 不通过恢复旧策略来恢复旧前端；旧前端的自动删账/直接写流水路径不得重新启用；
- 如果判断需要回退数据库，必须先导出并核对新 RPC 产生的 `order_save_requests`、`import_batch_items`、新增流水与订单；回退 SQL 必须保留新产生的审计/流水事实，或经负责人批准从备份恢复，禁止无准备地 `drop table`/`drop column`；
- 回退到历史备份时，冻结之后的合法新增交易必须在恢复后核对/补录，并记录差异；不得用旧快照覆盖上线后新交易。

### 4.4 具体回退对象（需另行编写并测试，不能直接在生产手工执行）

如负责人最终批准回退，候选回退范围是：

- 移除 07 的 `commit_import_batch`、`preview_import_batch_revert`、`revert_import_batch`、`import_batch_revert_assessment`，以及 `import_batch_items`、导入批次新增列（含 `financial_date`）和活动指纹索引，恢复旧指纹索引（前提是没有多批次历史冲突）；
- 移除 06 的 `save_order_with_ledger`（7 参数版本）、`order_save_requests`；
- 移除 05 的订单版本触发器、财务写保护触发器、`assert_order_financial_consistency`、`orders.version`、新功能目录项，并恢复 `confirm_assistant_batch_replace` 的旧定义；
- 旧策略的恢复必须重新评估 RLS 权限，**不得恢复 `ledger_transactions` 的 DELETE 删除策略或任何自动删账代码**；
- 上述回退 SQL 当前未生成、未在隔离库验证，属于后续经批准后的独立交付，不在本轮中自动执行。

## 5. 本轮已完成的验证

- `node --experimental-strip-types --test tests/*.mjs`：39 项通过（含第三轮新增的游标分页、按需加载、视图渲染和实时批量测试）；
- `node scripts/check-reconcile-sql.mjs`：通过；
- `node scripts/check-round2-sql.mjs`：空白初始化、模拟现网升级、权限矩阵、原子保存、导入/撤回/重导、1000 行批次通过；
- `node scripts/check-round3-audit-sql.mjs`：只读性能体检 SQL 在空 PGlite schema 上执行通过；未在真实库运行，未改索引/RLS；
- `node scripts/check-round2-browser.mjs`：真实 Edge + 模拟多账号 Supabase 后端 + 固定北京时间时钟，覆盖 Excel 选择/预览/提交失败跨日重试、编辑期间实时更新冲突、新订单/导入/收款跨午夜重试、返佣日期、前端返佣校验、双账号切换清理、旧账号延迟异步返回不污染新账号、5 条实时通知合并为 1 次可见订单渲染/1 次缓存写入，以及 1201 笔订单在服务端上限 500 下完整加载并在分页失败时保留完整旧缓存；另外覆盖延迟流水期间订单 v7/其它收入/流水增删保留、v8 后到 v7 不回退、加载期间删除不复活、同账号重叠刷新旧加载不回退、仅含主键的 v0/v7 删除、其它收入和流水仅主键删除、重复删除、延迟更新不复活、服务端确认恢复与快照缺失后延迟 v7 不恢复，并检查内存、页面与本地缓存一致；
- `node scripts/benchmark-round3-dashboard.mjs`：461 笔合成订单下旧重复全量回调路径 72.9–86.0 ms（中位 76.9 ms）、新仅图表回调路径 39.1–49.7 ms（中位 45.5 ms），均为无头 Edge 同步渲染时间；
- 多会话真实数据库并发锁验证尚未执行，方案见 `docs/round2-import-revert-concurrency.md`。
