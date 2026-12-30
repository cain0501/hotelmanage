# 第四轮执行记录（4.0–4.3，待 Codex 独立复审）

执行人：DS  
执行日期：2026-12-30  
状态：4.0–4.3 已按顺序完成；未改 UI 设计、未操作 `ui-lab/`、未连接生产库、未部署。

## 1. 4.0 现场保留与基线

- 当前提交：`b793138 feat: 管理员可直接开通账号`，分支 `main`。
- 本轮开始前工作区已很脏：16 个已跟踪文件修改、3 个已跟踪文件删除、50 个未跟踪条目（含上轮共享模块、文档、测试、`ui-lab/` 等）。本轮没有把工作区还原到 Git 提交。
- 逐文件备份放在项目目录外：`E:\hotelmanage-round4-backup-20261230-120536`。
  - `files/` 保存本轮可能涉及的 55 个现有文件副本（`public/app.js`、`public/index.html`、`public/shared/*.js`、全部 `tests/*.mjs`、SQL/浏览器/基准脚本等）。
  - `manifest.csv` 记录每个文件的相对路径、Git 跟踪状态、SHA-256、字节数与修改时间；本轮计划新建但当时不存在的文件标记为 `PLANNED-NEW-absent-at-start`。
  - `git-head.txt`、`git-status.txt`、`git-status-ignored.txt`、`git-diff-stat.txt`、`git-diff.patch` 保留 Git 现场。
  - 仅备份源码/测试文件，不含密钥、令牌或客户资料。
- 基线日志位于备份目录 `baseline-logs/`，汇总为 `baseline-summary.json`。基线 10 条命令（含基准三次）全部退出码 0；前端测试 39/39 通过。
- 拆分前用旧 `public/app.js` 对固定合成样本生成对照结果：`dashboard-oracle-before.json`。它只作为回归期望值来源和本地证据，不进入提交；新测试内嵌对应金额/ID 期望值，不依赖项目外文件。

## 2. 4.1 工作台计算拆分

### 2.1 新模块

新增 `public/shared/dashboard-core.js`（IIFE 挂载 `HotelOperationsDashboardCore`，保持静态脚本方式）：

- `createDashboardCore({ today, business, dateField })` 由调用方显式传入北京时间来源、默认日期口径和业务规则；不读取 DOM、网络、本地缓存或全局 `orders`/`otherIncomes`，不修改传入数组和记录。
- 输出 `dashboardDateValue`、`periodWindow`、`previousWindow`、`ordersForWindow`、`incomesForWindow`、`receivableOrdersForWindow`、`dashboardSnapshot`、`periodDelta`。
- 订单/收入筛选保留原数组顺序；失败订单排除、应收/应付判定、利润、返佣、直接费用、其它收入净额均通过显式业务函数复用既有 `domain` 规则。
- `dashboardSnapshot` 一次产出订单/其它收入、业务利润、其它收入净额、综合净收益、应收/应付/返佣金额与对应订单集合、订单收入/供应商成本/直接费用。

### 2.2 主程序接线与去重

`public/app.js`：

- 顶部校验并创建 `dashboardCore`，把 `chinaToday`、日期字段和 `profit`、`isFailedOrder`、`isCommissionOrder`、`commissionOutstanding`、`directCost`、`customerReceivable`、`supplierPayable`、`supplierPaid`、`otherIncomeNet` 显式注入。
- 保留 `periodWindow`、`previousWindow`、`ordersForWindow`、`incomesForWindow`、`receivableOrdersForWindow`、`dashboardSnapshot`、`dashboardDelta`、`dashboardOrders`、`dashboardOtherIncomes` 等既有入口，内部只做参数适配，不再维护第二份公式。
- `renderDashboard` 的应收/应付/返佣 KPI 和主净收益直接使用同一次 `dashboardSnapshot`；`renderDashboardComparisons` 接收这份当前快照和当前窗口，只额外计算上期快照，避免同一窗口重复全量计算。没有改渲染结构、DOM 或样式。
- `public/index.html` 仅在 `app.js` 前增加 `shared/dashboard-core.js` 的加载，并把脚本缓存版本从 `20261230-117` 更新为 `20261230-118`。未改 CSS、布局或其它页面结构。

### 2.3 回归测试

新增 `tests/dashboard-core-regression.mjs`。固定合成样本含 18 笔订单、7 笔其它收入，覆盖：

- 空窗口、跨年自然上一个月（2027-01→2026-12、2026-01→2025-12）、月末、闰年二月（2028-02-29）、`period=all` 全部月份；
- 取消/退票失败订单排除、部分收款、部分付款、无资金结算单、佣金单、其它收入正/负净额、利润覆盖值；
- 每个窗口核对金额（换算为分）、订单 ID 数组及原顺序、收入 ID、应收/应付/返佣订单集合；验证各 KPI 金额等于对应明细集合回算值，酒店/机票明细计数之和等于有效订单数；
- 验证所有自然月窗口无重叠覆盖全部有效订单、失败订单不进入任何月度汇总；
- 验证上期为零的 `↑ 新增`、正/负变化、`inverse` 好坏方向、全量视图 `hasPeriod:false` 的 `—`；
- 验证入参数组（`JSON.stringify` 前后）不被修改；非法缺失北京时间/业务规则会抛错。

同步更新 `tests/dashboard-regression.mjs`：原来源断言迁移到 `dashboard-core.js`，并断言主程序确实委托共享模块、复用当前快照；未删除行为覆盖。三个固定缓存版本断言更新为 `20261230-118`（`admin-user-provisioning-regression.mjs`、`round2-sql-contract-regression.mjs`、`travel-customer-pricing-regression.mjs`）。

验证：`dashboard-core-regression` 通过；全量前端测试由 39 项增至 40 项并全通过；浏览器回归首次打开、登录、应用内完整刷新入口 `loadCloudData`、图表懒加载均通过（未单独执行整页 reload）。

## 3. 4.2 实时同步与会话状态拆分

### 3.1 拆分前先补旧实现乱序用例

新增 `tests/realtime-sync-regression.mjs` 之前，先用备份中的旧 `public/app.js` 提取旧合并函数，补跑并通过以下乱序行为（本地证据：`old-realtime-out-of-order-check.json`）：

- 订单 v8 先到、v7 后到拒绝旧值；显式 `version:0` 删除不当作缺失版本；缺失版本删除请求确认；
- 其它收入较新 `updated_at` 先到、旧值后到拒绝；流水较新 `created_at` 先到、旧值后到拒绝；二者缺失版本删除均请求确认；
- 加载期间待重放的新版本 v3 能覆盖旧快照 v1。

随后才创建并迁移到共享模块。

### 3.2 新模块与调用方式

新增 `public/shared/realtime-sync.js`（挂载 `HotelOperationsRealtimeSync.createRealtimeSync`）：

- `createRealtimeSync({ converters })` 按登录会话创建独立实例。实例集中持有三表 `meta`（version、deleted、versionUnknown、confirmedAbsent、seq）、事件序号、加载批次序号、`activeLoads`/最新批次、待重放事件、三类脏标记；不访问页面、网络或本地存储。
- 明确调用方式：
  - `beginLoad({userId, epoch})` → `{loadId,startEventSeq}`；
  - `isLatestLoad(userId,loadId)`、`hasActiveLoads()`、`finishLoad(loadId)`；
  - `receiveEvent({table,eventType,rawRow,list})` → `{seq,applied,list,needsDeleteConfirmation,dirty}`；
  - `mergeSnapshot({table,rawRows,currentRows,loadId})` → 合并后的完整列表；
  - `hasPendingDeleteConfirmation({table,id,seq})`、`confirmDeleteAbsent(...)`、`acceptDeleteConfirmation({...,rawRow})`；
  - `consumeDirty()`/`clearDirty()`、`destroy()`、`state()`（测试/核对用只读快照）。
- 三表规则保留原差异：订单使用数字 `version`；其它收入使用 `updated_at`；流水使用 `created_at`。缺失版本与版本 0 分别处理；缺失版本删除先移除当前缓存并记未知版本墓碑，等待主程序用 Supabase 查询确认。显式版本删除、重复删除幂等、旧版本拒绝、删除后迟到更新拒绝、确认查到仍存在时恢复、查无记录时确认不存在、查询失败保留待确认状态。
- `mergeSnapshot` 在完整快照上叠加加载期间待重放事件；快照缺失会生成 `versionUnknown + confirmedAbsent` 墓碑；分页失败不调用该合并，不当作完整空结果。

### 3.3 主程序接线

`public/app.js`：

- 移除 `orderSyncMeta`、`incomeSyncMeta`、`ledgerSyncMeta`、`pendingRealtimeEvents`、`realtimeEventSequence`、`cloudLoadSequence`、`latestCloudLoadByUser`、`activeCloudLoads`、`realtimeDirtyOrders/Incomes/Ledger` 以及 4 个旧合并/快照函数；现在只保留 `let realtimeSync = createSessionRealtimeSync()` 一个入口。
- `loadCloudData` 开始时 `sync.beginLoad`，提交前 `canCommitCloudLoad(...,sync)` 同时校验会话 epoch 与同一实例，查询用 `sync.mergeSnapshot`，`finally` 在捕获的同一实例上 `sync.finishLoad`。旧会话迟到加载不会误结束新会话批次。
- `confirmMissingVersionDelete` 捕获发起时的 `sync` 与用户/epoch；查询后再次校验会话和实例。仍存在时调用 `acceptDeleteConfirmation` 并更新主程序列表；查无记录时 `confirmDeleteAbsent`；异常只警告，保留可重试状态。
- `applyRealtimeOrderChange/IncomeChange/LedgerChange` 接收可选订阅上下文 `{sync,userId,epoch}`；`receiveEvent` 成功后才 `realtimeBatch.request()`，只在主程序协调缓存写入/渲染。流水实时事件仍不写 `ledgerAvailable/ledgerDataMode`，只有完整 `loadCloudData` 成功恢复 ready。
- `flushRealtimeUpdates` 从 `realtimeSync.consumeDirty()` 取合并后的脏标记，复用一次本地缓存写入和一次 `renderAll()`。
- `setupRealtime` 捕获实例/用户/epoch，使用 `realtimeSetupSequence` 防止并发换号时旧 `removeChannel` 完成后覆盖新订阅；回调带上下文，旧会话事件被拒绝。`clearSessionScopedState` 取消批处理、递增 setup token、`realtimeSync.destroy()` 并新建下一会话实例；无用户分支移除频道后返回。
- `public/index.html` 在 `app.js` 前增加 `shared/realtime-sync.js`，继续保留独立 `realtime-batch.js`、`cloud-paging.js`、`view-render.js` 职责。

### 3.4 回归覆盖

`tests/realtime-sync-regression.mjs` 逐项断言：

1. 订单 v7/v8 乱序与重叠刷新：旧值拒绝、待重放新值覆盖旧快照、旧加载失去提交权、即使误合并旧快照也不回退；
2. `version:0` 显式删除与缺失版本删除区分；v0/v7 主键删除立即移除、重复删除幂等、迟到 v0/v7/v99 更新拒绝、确认不存在后完整空刷新仍不复活；
3. 删除期间在途快照不能恢复；完整快照缺失生成墓碑并阻止延迟新旧版本更新；
4. 删除确认三结果：仍存在恢复并替换待重放 DELETE、查无记录保留墓碑、失败不置 `confirmedAbsent` 且可重试/可成功刷新恢复；
5. 其它收入/流水较新时间先到、旧值后到拒绝；缺失版本删除、重复删除、迟到更新、合法新 ID 新增分别验证；
6. 流水局部 UPDATE 只置 `ledger` 脏标记，不冒充全量加载完成；
7. 导入提交后三表新增显示；撤回后三表完整缺失并确认不存在，迟到更新拒绝；
8. 会话隔离：销毁 A 实例后，A 的旧加载/事件/确认/合并操作均为空操作，不改 A 旧列表和 B 实例任何元数据/脏标记；B 数据不泄露 A。

浏览器测试 `scripts/check-round2-browser.mjs` 保留原有全部覆盖并新增 J 段及 mock 的 `holdSingleSelect`/`failSingleSelectOnce`：

- 其它收入、流水合法实时新增在内存和页面显示，其它收入写入账号缓存；
- 订单删除确认查询被注入 500 失败后，内存/缓存/页面仍无该行、墓碑保持待确认，可重试恢复服务端仍存在的有效行，恢复后内存/缓存/页面均出现；
- 其它收入、流水主键删除经服务端确认不存在后内存/缓存/页面清理；
- A 发起缺失版本删除确认后立即退出，B 登录；A 的确认响应在 B 登录后才返回，B 的订单/收入/流水、B 本地缓存、B 页面文本、云端状态与订阅列表在释放前后完全一致；订阅最多一个且属于 B。

迁移的既有测试：`ledger-cash-regression.mjs` 使用真实共享同步实例代替旧的手写合并 stub；`ledger-regression.mjs` 的合并/缺失版本来源断言改查同步模块并断言主程序委托；`realtime-batch-regression.mjs` 断言主程序委托同步模块后只调度批处理。未删除断言、未跳过失败项。

验证：新增 `realtime-sync-regression` 通过；全量前端测试 41/41 通过；扩展浏览器回归通过，输出包含：

```text
Realtime burst: 5 notifications -> 1 orders render, 0 dashboard render, 1 cache write
Same-account sync: delayed v7 preserved, v8 beat v7, delete during load stayed deleted, overlapping refresh kept newer v1
Primary-key delete sync: v0 deleted, v7 deleted, duplicate delete idempotent, delayed updates blocked, server confirmation restored, snapshot-absent delayed v7 blocked
Legal realtime inserts, delete-confirmation retry and late-confirmation account isolation passed
```

## 4. 4.3 清理与收尾

### 4.3.1 已删除的确认无调用旧函数

审计方式：在 `public/app.js` 统计声明引用数，并搜索 `public/` 其它脚本、`public/index.html` 内联事件、`scripts/`、`tests/`、动态字段调用（`data-*`/`window[...]`）；列出的目标均只在定义行出现一次，其它仓库脚本/页面/测试零引用。

已删除：

- `legacyFilteredOrders`
- `legacyDashboardOrders`
- `legacyDashboardOtherIncomes`
- `legacyRenderTrend`
- `legacyRenderRanking`
- `legacyRenderPaymentPlatformDistribution`
- `legacyRenderCityDistribution`
- `legacyDashboardChart`
- 已无调用的 `legacyRenderReceivableAging` 别名，以及被其后赋值完全覆盖的旧 `renderReceivableAging` 函数体；保留并直接命名为现行 `renderReceivableAging`（未到入住日分桶、当前筛选无待收款提示、使用当前 `receivableOrdersForWindow`）。

保留（非死代码/历史兼容）：

- `legacyOrders`、`legacyIncomes`：导入迁移读取旧本地存储键的历史兼容路径，未改。
- `renderKnowledgeListLegacy`：仍被现行知识列表包装调用。
- `ledgerDataMode='legacy'`、`preserveLegacyStatus`、`savedLegacyStatus`、`legacyPanel`、`hidLegacyTravel` 等有现行调用或历史字段兼容含义，未按前缀批量删除。
- `dashboardOtherIncomes` 保留为既有外部读取入口（薄封装，无第二份公式）；`dashboardOrders` 等被多个现行渲染/测试使用。
- 静态扫描另发现 `isAccountingCaptureQuestion`、`isBusinessAnalysisQuestion`、`runBusinessAnalysis`、`renderAiDraftMatchSafe` 等疑似无仓库调用，但属于任务书明确留待独立评审的 AI/写入范围，本轮未删，避免扩大边界。

### 4.3.2 主程序中仍保留的跨模块状态

| 状态 | 谁负责修改 | 何时清空/重置 | 后续拆分建议 |
|---|---|---|---|
| `currentUser`、`sessionEpoch`、`lastHandledSessionKey`、`currentProfile`、`currentFeatures`、`cloudReady`、`accountStatusTimer` | `handleSession`、`loadAccessProfile`、auth 事件、账号状态轮询 | 每次 `handleSession` 递增 epoch 并清临时态；注销分支重置身份/权限/UI 状态 | 独立 session/auth-context 模块统一 epoch/token 守卫与权限派生 |
| `orders`、`otherIncomes`、`ledgerTransactions`、`ledgerAvailable`、`ledgerDataMode`、`ledgerDataMessage` | `loadCloudData`、实时 apply/flush、本地保存/导入/草稿/收款登记/其它收入保存；账本三个状态仅由完整 `loadCloudData` 恢复 ready | `handleSession` 清数组并回 `legacy`；`clearSessionScopedState` 清临时数据；注销分支再次清空 | 后续 records/store 层负责业务数组与读取状态，实时模块只保留元数据；不要增加第二份数组 |
| `realtimeSync` 实例、`realtimeChannel`、`realtimeSetupSequence`、`realtimeBatch` | `handleSession`/`clearSessionScopedState`、`setupRealtime`、apply 回调、flush | 换号/注销：取消批次、递增 setup token、destroy 旧实例并新建；无用户移除频道 | 本轮已把元数据/批次/待重放/删除确认集中进 `realtime-sync.js`；下一步可把订阅生命周期抽成协调模块 |
| `pendingImport`、`pendingPaymentOperations`、`cleanupPreviewOrders`/字段/日期 | 导入预览/提交/撤回、订单保存/收款返佣、清理预览、AI 确认 | `clearSessionScopedState` 清空；导入提交/取消、保存成功/失败按流程处理 | 订单写入/导入状态机单独评审拆分，需保留幂等键和失败重试语义 |
| `aiSettings`、`aiDraft`、`aiDraftMatch`、`assistantPendingAction`、`analysisResult`、`assistant*`（消息/会话/记忆/知识/材料/轮询） | AI 设置、草稿、聊天、待确认动作、材料上传/上下文保存 | `clearSessionScopedState` 清空并把 `aiSettings` 重置默认；注销还清消息/记忆草稿 | AI 工作台独立评审，本轮不动业务逻辑 |
| `qualityActions`、`qualityActionsCloudAvailable` | `loadQualityActions`、`saveQualityActionToCloud` | `handleSession` 清空；加载时重建 | 后续质控模块独立 |
| `adminUsers`、`selectedAdminUserId`、管理面板 DOM | 管理员列表/创建/权限/审计函数 | `clearSessionScopedState` 清空数组、选中项及面板 | 管理后台独立评审，本轮不改 |
| `activeView`、`activeType`、`orderPage`、订单/其它收入筛选、`dashboardDateField`、`dashboardDrillFilter`、`selectedOrderId`、`selectedOtherIncomeOrderIds`、`searchTerm` 等 | 页面事件、筛选按钮、下钻、保存后返回、渲染 | 部分在 `clearSessionScopedState` 重置（选中/钻取/图表），其余为当前页面交互态 | 后续若做路由/状态持久化，再抽 view-state；本轮未改 UI 交互设计 |
| `dashboardCharts`、`dashboardResizeTimer`、`dashboardChartLoadInFlight` | 图表渲染/懒加载/窗口 resize/dispose | 换号/离开仪表盘 dispose；`clearSessionScopedState` 重置加载标记 | 可随后续视图层/图表生命周期整理，不属业务同步状态 |

## 5. 验收结果

环境和命令：项目根目录 `E:\hotelmanage`；Node `v24.22.3`；同一台机器、同一 Edge、同一模拟后端与数据规模。基线/最终完整日志在备份目录 `baseline-logs/`、`after-logs/`。基线（前）与最终（后）均 0 失败、0 跳过：

| 命令 | 前（基线） | 后（最终） |
|---|---|---|
| `node --check public/app.js` | exit 0 | exit 0 |
| `node --experimental-strip-types --test tests/*.mjs` | exit 0，39/39 pass | exit 0，41/41 pass（新增 2 个回归文件） |
| `node scripts/check-round2-browser.mjs` | exit 0，Edge + mock + 假北京时钟通过 | exit 0，原覆盖 + J 段全部通过 |
| `node scripts/check-reconcile-sql.mjs` | exit 0，PGlite 通过 | exit 0，PGlite 通过 |
| `node scripts/check-round2-sql.mjs` | exit 0，04–07 场景通过（1000 行批次 1 RPC，375 ms，单次观测） | exit 0，04–07 场景通过（1000 行批次 1 RPC，392 ms，单次观测） |
| `node scripts/check-round3-audit-sql.mjs` | exit 0 | exit 0 |
| `node scripts/benchmark-round3-dashboard.mjs` | exit 0（三次见下表） | exit 0（三次见下表） |
| `git diff --check` | exit 0，仅有 LF→CRLF 提示 | exit 0，仅有既有 LF→CRLF 提示，无空白错误 |
| `node --check public/shared/dashboard-core.js` | 不适用（新文件） | exit 0 |
| `node --check public/shared/realtime-sync.js` | 不适用（新文件） | exit 0 |

说明：基线单测中的 `stripTypeScriptTypes` ExperimentalWarning 和 `git diff --check` 的换行提示均为既有环境提示，不是失败。既有测试没有删除或跳过；`realtime-sync-regression`、`dashboard-core-regression` 为新增，故测试文件数 39→41。基线浏览器输出没有最后一条 J 段日志，最终增加了合法新增、确认失败重试和迟到确认账号隔离通过日志。

## 6. 性能对比（同机器、同 Edge、同数据规模）

条件：461 笔订单、38 条其它收入、520 条流水；ECharts=true；headless Edge + 模拟后端；同步 JS/DOM 耗时，不含网络。每次脚本内部 7 个样本，输出范围和中位数；每轮跑三次。

列含义：

- “旧回调路径” = `renderDashboard(); renderDashboard();`（基准脚本保留的重复全量渲染对照，不是现行生产回调路径）；
- “新回调路径” = `renderDashboard(); renderDashboardCharts();`（现行生产路径）；
- “单次 renderDashboard” = 一次完整工作台渲染；
- “切页” = `orders -> dashboard` 一次渲染。

### 6.1 修改前（基线）

| 轮次 | 旧回调路径（范围 / 中位数） | 新回调路径（范围 / 中位数） | 单次 renderDashboard（范围 / 中位数） | 切页（范围 / 中位数） |
|---|---|---|---|---|
| pre-1 | 68.9–84.9 / 75.7 ms | 39.5–49.8 / 43.8 ms | 33.8–54.5 / 43.8 ms | 77.8–117.6 / 84.9 ms |
| pre-2 | 72.3–88.1 / 77.2 ms | 38.2–47.5 / 44.4 ms | 31.9–48.8 / 34.9 ms | 78.0–100.2 / 91.1 ms |
| pre-3 | 67.8–80.2 / 71.4 ms | 45.0–57.6 / 50.3 ms | 32.4–46.0 / 34.5 ms | 77.3–98.5 / 94.8 ms |
| **三轮中位数** | **75.7 ms** | **44.4 ms** | **34.9 ms** | **91.1 ms** |

### 6.2 修改后（最终代码，任务书要求的三次）

| 轮次 | 旧回调路径（范围 / 中位数） | 新回调路径（范围 / 中位数） | 单次 renderDashboard（范围 / 中位数） | 切页（范围 / 中位数） |
|---|---|---|---|---|
| post-1 | 74.2–86.1 / 78.6 ms | 38.7–48.4 / 43.7 ms | 32.4–51.6 / 35.7 ms | 77.6–104.7 / 97.5 ms |
| post-2 | 73.1–86.8 / 80.3 ms | 39.1–48.1 / 44.7 ms | 33.4–52.3 / 36.1 ms | 79.3–125.5 / 85.5 ms |
| post-3 | 73.2–86.1 / 78.7 ms | 38.8–47.8 / 44.2 ms | 32.8–52.2 / 36.7 ms | 79.7–123.4 / 82.9 ms |
| **三轮中位数** | **78.7 ms** | **44.2 ms** | **36.1 ms** | **85.5 ms** |

对比（任务书要求的三次）：旧回调路径中位数 75.7→78.7 ms（+3.0 ms，约 +4.0%）；新回调路径 44.4→44.2 ms（-0.2 ms，约 -0.5%）；单次 `renderDashboard` 34.9→36.1 ms（+1.2 ms，约 +3.4%）；切页 91.1→85.5 ms（-5.6 ms，约 -6.1%）。

### 6.3 稳定性复测与定位

考虑后三次的旧回调路径/单次渲染中位数有小幅上升，额外补跑同脚本三次（最终代码，日志 `after-logs/13-benchmark-extra-{1,2,3}.log`），未改动任务书要求的三次数据：

| 复测轮次 | 旧回调路径中位数 | 新回调路径中位数 | 单次 renderDashboard 中位数 | 切页中位数 |
|---|---|---|---|---|
| extra-1 | 75.2 ms | 44.5 ms | 35.4 ms | 96.4 ms |
| extra-2 | 78.7 ms | 43.3 ms | 36.0 ms | 82.6 ms |
| extra-3 | 81.3 ms | 43.6 ms | 37.9 ms | 88.8 ms |

后六次合并中位数：旧回调路径 78.7 ms（相对基线 75.7 +3.0 ms），新回调路径 44.0 ms（相对 44.4 -0.4 ms），单次 36.1 ms（相对 34.9 +1.2 ms），切页 87.2 ms（相对 91.1 -3.9 ms）。

定位结论：

- 增量只出现在“完整 `renderDashboard`”路径：单次约 +1.2 ms，基准的旧回调路径正好调用两次，约 +3 ms；`renderDashboardCharts`、切页、批量通知和缓存写入路径没有上升。
- 本轮已将 `renderDashboard` 当前快照传入 `renderDashboardComparisons`，避免重复快照；仍在基准中保留的“旧回调路径”是故意两次全量渲染的对照，不是上线路径。完整渲染的少量固定开销来自共享模块边界与快照对象创建；在六次复测的范围（旧回调 73.2–81.3 ms，基线三次 71.4–77.2 ms）内波动，未观察到与新回调/切页相同方向的持续退化。
- 批量通知回归前后均为：5 条通知 → 可见订单视图 1 次渲染、隐藏仪表盘 0 次渲染、订单本地缓存 1 次写入。未增加通知渲染或缓存写入次数。
- 以上是 headless Edge + 模拟后端同步 JS/DOM 数据，不代表线上真实网络点击体验或生产双设备同步。

## 7. 旧口径矛盾（单列报告，未改业务定义）

以下为拆分过程中发现的既有定义/页面下钻边界，不在本轮擅自改变口径：

1. **综合净收益/酒店/机票下钻与 KPI 的失败订单口径不同**  
   `dashboardSnapshot` 的 `orders` 通过 `isFailedOrder` 排除取消/退票订单（`public/shared/dashboard-core.js` 的 `ordersForWindow`）；但页面点击下钻使用 `filteredOrders`/`dashboardFilterMatch`，对 `net` 默认返回 true、对 `hotel`/`flight` 只按 type 判断，没有再排除失败订单（`public/app.js` 第 1177–1185 行、3018–3023 行附近）。因此酒店/机票/综合净收益下钻明细可能含取消/退票订单，KPI 不含。
2. **综合净收益 KPI 含其它收入净额，但 `net` 下钻明细是订单列表**  
   KPI `net = orderProfit + otherNet`，而 `openDashboardDrill('net')` 后 `filteredOrders()` 只筛 `orders`，没有对应的其它收入明细行；横幅订单数只统计订单。金额与“点击后明细”因此不能直接逐笔对应，本轮保留原页面语义。
3. **日期字段回退口径与下钻原始日期字段不一致**  
   工作台 `dashboardDateValue` 在选定字段为空时回退到 `orderDate`/`serviceDate`（`dashboard-core.js` 第 33–34 行）；页面 `filteredOrders` 用 `order[dateField] || ''` 直接取原始字段（`app.js` 第 1185 行附近）。缺少所选日期但通过回退进入 KPI 的订单，可能不出现在点击下钻的日期范围结果中；`dashboard-core-regression.mjs` 保留了回退行为断言并记录此边界。
4. **利润覆盖值使“订单收入/瀑布图订单收入”与 GMV 不再相等**  
   `orderRevenue = orderProfit + supplierCost + directCostAmount`（`dashboard-core.js` 第 91 行附近）；当订单设置 `profitOverride` 时，订单利润取覆盖值，倒推的订单收入可能低于 GMV。固定样本 2027-01 中 GMV 为 ¥9,100，而 `orderRevenue` 为 ¥8,950；`dashboard-core-regression.mjs` 已断言该既有结果。是否调整“订单收入”定义需业务负责人评审。

## 8. 可复现的订单删除乱序操作与预期

可在 `scripts/check-round2-browser.mjs` 的 I1–I6/J1–J4 段定位自动化复现；手工条件为已登录账号 A、订单 `HT-SYNC-V7` 已在内存/缓存，服务端已删除该订单：

1. 用主键删除事件 `{eventType:'DELETE', old:{user_id:A, id:'HT-SYNC-V7'}}`（默认 RLS 下 old 无 `version`）调用实时入口。预期：事件 `applied=true`、`needsDeleteConfirmation=true`；内存数组、`localStorage` 的 A 订单缓存和订单表格均立即无该订单；同步状态为 `deleted=true, versionUnknown=true, confirmedAbsent=false`，并发起服务端确认。
2. 在确认返回前再送迟到更新 `{eventType:'UPDATE', new:{...旧 v7, booker:'迟到的 v7'}}`（甚至更高旧版本 v99）。预期：`applied=false`，订单仍不在内存/页面/缓存，墓碑不回退。
3. 重复送一次相同主键 DELETE：`applied=false`，保持幂等，不重复渲染/写入。
4. 确认查询结果三种分支：
   - 查到仍存在的 v7：`acceptDeleteConfirmation` 恢复服务端行，内存/页面/缓存重新出现，且待重放 DELETE 被替换为 UPDATE；晚到的更旧版本仍被拒绝。
   - 查无记录：`confirmDeleteAbsent` 置 `confirmedAbsent=true`，保留删除标记；之后迟到更新仍 `applied=false`，完整空刷新后仍不复活。
   - 查询失败：不得置 `confirmedAbsent`，墓碑保留，稍后重试确认可恢复/确认，或由下一次成功完整刷新恢复真实状态。

## 9. 修改文件与回退

### 9.1 本轮相对开始备份实际改动（不含 Codex 并行 `ui-lab/`）

新增：

- `public/shared/dashboard-core.js`（工作台纯计算模块）
- `public/shared/realtime-sync.js`（每会话同步状态模块）
- `tests/dashboard-core-regression.mjs`
- `tests/realtime-sync-regression.mjs`
- `docs/round4-results.md`（本报告）

修改：

- `public/app.js`（工作台委托、同步状态迁移、会话清理/订阅 token、死代码清理、快照复用）
- `public/index.html`（仅共享脚本顺序与缓存版本 `20261230-118`）
- `tests/dashboard-regression.mjs`（来源断言迁移 + 快照复用/委托断言）
- `tests/ledger-cash-regression.mjs`（迁移到真实共享同步模块）
- `tests/ledger-regression.mjs`（合并/版本来源断言迁移）
- `tests/realtime-batch-regression.mjs`（委托后的批处理断言）
- `tests/admin-user-provisioning-regression.mjs`、`tests/round2-sql-contract-regression.mjs`、`tests/travel-customer-pricing-regression.mjs`（仅缓存版本期望 117→118）
- `scripts/check-round2-browser.mjs`（新增同步/账号隔离浏览器覆盖和 mock 控制；保留原全部用例）

### 9.2 回退文件清单

整轮代码回退需同步处理：

- 删除新增：`public/shared/dashboard-core.js`、`public/shared/realtime-sync.js`、`tests/dashboard-core-regression.mjs`、`tests/realtime-sync-regression.mjs`（报告可按需保留）；
- 还原修改：`public/app.js`、`public/index.html`、`scripts/check-round2-browser.mjs`、`tests/dashboard-regression.mjs`、`tests/ledger-cash-regression.mjs`、`tests/ledger-regression.mjs`、`tests/realtime-batch-regression.mjs`、`tests/admin-user-provisioning-regression.mjs`、`tests/round2-sql-contract-regression.mjs`、`tests/travel-customer-pricing-regression.mjs`。

原始副本与 SHA-256 在 `E:\hotelmanage-round4-backup-20261230-120536\files\` 和 `manifest.csv`。回退前必须核对 Codex/负责人后续是否有重叠修改；本工作区基线本来就有大量未提交/未跟踪文件，禁止 `git reset --hard`、`git clean` 或整仓还原。分步回退时脚本入口与模块加载顺序要同步回退，并重跑相关单测/浏览器用例。

## 10. 未验证事项与遗留

- 未部署、未推送、未改数据库/RLS/Edge Functions/部署配置，未连接生产库写数据；任务书要求的生产双设备实测、线上真实网络点击耗时留待验收/第五轮性能专项。
- SQL 合同测试在本地 PGlite 模拟环境通过；不代表生产数据库执行结果。
- `ui-lab/next/` 在本轮期间由 Codex 并行产出（时间戳可见），DS 未修改 `ui-lab`、未读取或覆盖其文件。
- 旧口径矛盾见第 7 节，均未改业务定义；AI 工作台、订单写入、管理后台的跨模块状态留待独立评审，下一轮性能专项按任务书等待第四轮复审通过后再开始。
- 本报告仅记录 DS 结果，独立复审意见由 Codex 另写 `docs/round4-review.md`，不在此文件代写。

## 11. R4-01 返工记录（Codex 第四轮独立复审后，待再次复审）

复审结论见 `docs/round4-review.md`：4.1 工作台拆分和 4.3 清理可保留，4.2 实时同步因 R4-01 需返工，整轮暂不验收。本次只处理 R4-01，未修改 UI 原型、`ui-lab/`、数据库、财务口径或部署配置。

### 11.1 根因

1. `hasPendingDeleteConfirmation` 只检查 `deleted && versionUnknown && seq === seq`，没有排除已经由成功完整快照写入的 `confirmedAbsent`。完整快照确认某行不存在后，较早发出的单条确认响应仍被接受并恢复旧行。
2. `mergeSnapshot` 的缺失行收尾没有比较墓碑序号与本次加载的 `startEventSeq`：加载先开始、删除后发生时，开始于删除之前的旧快照也会把后来的删除标成 `confirmedAbsent`，等于让旧快照裁决了后来的删除。
3. 修复不是延时、忽略所有确认或关闭实时同步；有效确认仍能恢复，加载失败/分页不完整/流水查询失败不调用缺失合并，仍不能作为不存在证明。

### 11.2 代码修复

`public/shared/realtime-sync.js`：

- `hasPendingDeleteConfirmation` 现在要求 `deleted && versionUnknown && !confirmedAbsent && seq === seq`。完整快照确认缺失或确认查询确认缺失后，旧确认的 `acceptDeleteConfirmation` 返回 `applied:false`，`confirmDeleteAbsent` 也返回 false，不再修改列表、元数据或触发批量刷新。
- `mergeSnapshot` 仅当墓碑 `seq <= startEventSeq` 时，才把快照缺失写为 `confirmedAbsent:true`；`currentMeta.seq > startEventSeq`（删除/更新发生在本次加载开始之后）时保持待确认状态，留给后续确认或新的有效快照处理。三张表共用同一分支。
- 不改变有效确认路径：删除仍处于待确认且没有成功快照作废时，查到服务端仍存在的行仍恢复；已确认缺失的行仍可由后续新的有效快照重新引入；旧确认在重新引入后仍因 `deleted:false`/旧序号被拒绝。
- `public/app.js` 本轮无需修改：它已经只在 `acceptDeleteConfirmation` 返回 `applied:true` 时更新业务数组并触发批处理。

### 11.3 新增回归

`tests/realtime-sync-regression.mjs` 新增 3 组、三表统一覆盖：

1. **R4-01 迟到确认作废（orders/other_income/ledger_transactions）**：缺失版本删除 → 删除后开始完整加载 → 成功空快照确认 `confirmedAbsent:true`、待确认查询失效 → 旧确认 `applied:false`、`confirmDeleteAbsent:false`，列表和墓碑不恢复。
2. **相反时序**：加载先开始、删除后发生；旧快照分别含该行/为空两种输入，合并后行仍为空、墓碑保持 `versionUnknown && !confirmedAbsent`、待确认仍有效；随后有效确认查到仍存在时恢复成功。
3. **缺失后重新引入**：成功快照确认缺失后，后续新的有效快照可重新引入该行并变回 live、清除 `confirmedAbsent`；先前旧确认仍被拒绝。

`scripts/check-round2-browser.mjs` 新增 mock 能力 `holdSingleSelectResponse`/`heldSingleSelectResponses`/`singleSelectCompleted`：在查询结果已从模拟后端读出之后、`route.fulfill` 之前挂起响应。浏览器新增/保留：

- **J1（保留）**：确认查询注入失败后，测试通过 `page.evaluate` 直接再次调用 `confirmMissingVersionDelete` 恢复。该调用是测试手动重试，不是产品自动重试；产品代码没有自动重试定时器/队列。
- **J1b（新增）**：确认查询失败后不直接调用确认函数，改为调用应用实际使用的完整刷新入口 `loadCloudData({allowMigration:false})`；服务端仍存在该行时，内存、账号缓存、页面均恢复，待确认失效。这覆盖真实完整刷新恢复路径。
- **J4（新增同账号 R4-01）**：账号 A 保持登录；单条确认请求先读到旧行并在响应前挂起；随后服务端删除该行；再调用同一完整刷新入口，确认内存、缓存、页面均无该行且墓碑 `confirmedAbsent:true`；最后释放已固定旧行内容的响应。请求真实完成后，内存、缓存、页面、`confirmedAbsent` 墓碑和待确认标志均保持不变。断言覆盖网络响应前后，不只检查响应前空状态。
- **原 J3 跨账号用例保留**：A 退出、B 登录后 A 的迟到确认不改变 B 的数据/缓存/页面/订阅。

### 11.4 修改前失败 / 修改后成功记录

返工前实现副本保存在备份目录 `rework-logs/realtime-sync-before-r4-01.js`（由返工前版本还原，仅用于证据，不是产品文件）。

- 复审最小用例的返工前复现（三表）：`{"orders":{"applied":true},"other_income":{"applied":true},"ledger_transactions":{"applied":true}}`，证据 `rework-logs/r4-01-before-all-tables.log`。
- 同一严格断言（期望 `applied:false`）对返工前副本：**exit 1**，`AssertionError [ERR_ASSERTION]: orders / true !== false`，证据 `rework-logs/r4-01-before.log`。
- 同一严格断言对返工后模块：**exit 0**，三表均 `applied:false`，证据 `rework-logs/r4-01-after.log`。
- 浏览器新增 J1b/J4 在返工后通过；返工前已通过的 J1/J3 保持通过。返工前未把新浏览器脚本跑在旧模块上，失败证据来自同一断言的模块级复现（符合复审给出的最小回归逻辑）。

### 11.5 返工后完整验收

命令均在 `E:\hotelmanage` 根目录执行；日志位于备份目录 `rework-logs/after-r4-01/`，汇总 `rework-logs/after-r4-01-summary.json`。

| 命令 | 结果 |
|---|---|
| `node --check public/app.js` | exit 0 |
| `node --check public/shared/dashboard-core.js` | exit 0 |
| `node --check public/shared/realtime-sync.js` | exit 0 |
| `node --experimental-strip-types --test tests/*.mjs` | exit 0，41/41 pass，0 fail，0 skipped |
| `node scripts/check-round2-browser.mjs` | exit 0；输出含 `Same-account stale confirmation response after complete refresh preserved absence` 与最终 E2E 通过 |
| `node scripts/check-reconcile-sql.mjs` | exit 0，PGlite 通过 |
| `node scripts/check-round2-sql.mjs` | exit 0，04–07 场景通过（1000 行批次 1 RPC，387 ms，单次观测） |
| `node scripts/check-round3-audit-sql.mjs` | exit 0 |
| `node scripts/benchmark-round3-dashboard.mjs` | 三次全部 exit 0（数据见下） |
| `git diff --check` | exit 0，仅既有 LF→CRLF 提示，无空白错误 |

返工后基准（同条件：461 订单、38 其它收入、520 流水，headless Edge + mock，同步 JS/DOM）：

| 轮次 | 旧回调路径（范围 / 中位数） | 新回调路径（范围 / 中位数） | 单次 renderDashboard（范围 / 中位数） | 切页（范围 / 中位数） |
|---|---|---|---|---|
| rework-1 | 73.5–85.3 / 76.7 ms | 38.1–48.7 / 44.4 ms | 32.2–51.2 / 35.5 ms | 78.8–103.0 / 95.8 ms |
| rework-2 | 74.7–86.5 / 76.9 ms | 38.9–49.0 / 43.8 ms | 33.4–52.8 / 35.7 ms | 78.6–122.7 / 81.8 ms |
| rework-3 | 75.1–87.2 / 79.7 ms | 39.5–49.6 / 44.4 ms | 32.1–52.3 / 35.8 ms | 76.3–120.6 / 81.7 ms |
| **三轮中位数** | **76.9 ms** | **44.4 ms** | **35.7 ms** | **81.8 ms** |

与最初基线（75.7 / 44.4 / 34.9 / 91.1 ms）相比，返工只改实时同步元数据守卫，不涉及工作台/图表/缓存写入路径；性能波动仍为原先量级，批量通知仍为 5 条 → 1 次订单视图渲染、0 次隐藏仪表盘渲染、1 次缓存写入。不据此代表真实网络体验。

### 11.6 本次返工改动文件

- `public/shared/realtime-sync.js`（R4-01 状态守卫）
- `tests/realtime-sync-regression.mjs`（三表新回归）
- `scripts/check-round2-browser.mjs`（J1b/J4、响应挂起 mock 与断言）
- `docs/round4-results.md`（本记录与早期"刷新"表述精确化）

未改动 `public/app.js`、`public/shared/dashboard-core.js`、`public/index.html`、样式、SQL、数据库、`ui-lab/` 或部署配置。仍待 Codex 重新独立复审；暂不进入第五轮。
