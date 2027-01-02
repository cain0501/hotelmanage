# 第十轮交接｜AI 自主查价、FlyBest 完整性、查询诊断与 Sabre 身份复用

更新时间：2027-01-02 16:45（Asia/Shanghai）。分支：`round10-ai-pricing`。

- 开始执行时本地提交：`27e9386`（第十轮 P0 2.4 增补执行单）。
- 执行期间远端同分支只前进到 `eda7b9a`（仅同步 `AGENTS.md`，无代码或执行单变化）；实现提交的父提交为 `eda7b9a`。
- 实现、迁移、前端、测试和证据提交：`51edae2`。
- 本交接文件位于后续 docs 提交；用 `git log -1 -- docs/round10-handoff.md` 查看交付尾提交。
- 未合并 main、未部署 Edge Function、未应用生产迁移、未开启真实供应商或模型调用。

## 1. 本轮交付总览

| 执行单 | 状态 | 交付位置 |
|---|---|---|
| P0 1.1–1.3 查询 trace、隔离、到期清理、离线重放、管理员页 | 已实现并本地通过 | `travel-diagnostics.ts`、两处服务端入口接入、`admin-travel-diagnostics`、`public/travel-diagnostics.*`、迁移 `20270102140000` |
| P0 2.1–2.3 解析漂移、逐行对账、先权限后分组分页、后页引用 | 已实现并本地通过 | `travel-keyed-providers.ts`、`travel-comparison.ts`、`round8-quote-ui.js`、`round8-quote-model.js` |
| P0 2.4 酒店资料库自动保存/复用 Sabre 编号 | 已实现并本地通过 | `travel-sabre-identity.ts`、`travel-sabre-store.ts`、迁移 `20270102130000`、`admin-travel-diagnostics` 身份面板 |
| P1 AI 自主选择、渠道决策、回答组织 | 保留第九轮已通过逻辑并回归；本轮未重写 | 第九轮测试与 Round 8 浏览器回归仍通过 |
| P1 管理员 UI / 报价体验 | 已交付诊断页、身份状态、报价分页、安全编号复制、展示回执 | `public/travel-diagnostics.js`、`public/round8-quote-ui.js`、`public/round8-quote-model.js` |

### 1.1 查询诊断与重放

- 每次价格查询生成独立 `trq-` 编号，写入结果的安全 `trace_id`；聊天、直接报价、单渠道刷新分别标记入口，刷新通过 `parent_trace_id` 关联上一次同会话查询（读取数据库最近记录，失败不影响刷新）。
- 记录请求时间/入口/角色权限/脱敏查询/版本/耗时/状态，渠道有效配置与来源、选路与跳过原因、缓存命中及来源 trace、辅助查号、声明数/实收数/截断、延迟与错误，报价来源行/原始序号/字段依据/解析状态/归类/可见性/筛选原因/分组代表/页码/模型引用，以及客户端展示回执。
- 一次查询在内存中收集，完成后批量写父记录、渠道行和报价行（报价每批最多 400 行），不为每条报价单独请求数据库。诊断写入失败只尝试写告警并继续返回价格结果。
- 模型引用在最终回答整理后，由已标注的 `fact_ref` 映射回具体 `offer_id` 批量更新；客户端展示回执由 `travel_trace_receipt` 写入，若无回执则页面显示“未知”，绝不把服务端下发当成看过。
- 专表仅服务端角色可写读：`revoke all ... from anon, authenticated`、RLS 开启且不建客户端策略。管理员接口另外校验 `profiles.role='admin'` 且账号已通过；普通用户、VIP、仅有原价权限的内部员工都返回 403。查看、导出、删除、重放、清理、身份操作写 `admin_audit_logs`。
- 默认元数据保留 90 天、正常样本 7 天、异常样本 30 天；`purge_travel_diagnostics` 先清除到期样本再删过期父记录，子表通过外键级联清理。未获样本许可时 `samples=null`，报价表只保留来源行、解析/可见性/原因/页码等元数据，房型、方案、金额、餐食、取消和权益文本为空；未获 Sabre 编码留存许可时诊断快照中的编码也替换为 `[not_retained]`（身份来源和状态仍保留）。
- 离线重放调用真实解析、筛选、分组、权限和展示逻辑，但只用保存的适配器输出；上下文设置 `offlineReplay`，无供应商/模型客户端、无缓存、无渠道统计、无订单、无资料库写回；固定原查询时间与确定性 ID salt，同一样本两次结果逐字段一致。缺某渠道解析输出时只标注限制，不回源。
- 管理员页在“更多 → AI 查询诊断”：历史筛选、时间线、逐条报价去向、字段依据、模型引用、展示回执、误归类/遗漏权益/错误合并标记、脱敏审核后保存样本、导出、删除、清理、离线重放差异，以及酒店渠道身份/来源/最后验证/待确认原因/历史和管理员锁定、确认、纠正、解绑、暂停。

### 1.2 FlyBest 解析与报价完整性

- `flyBestAdvisorPlan` 不再依赖 💎 图标字面量；去掉/替换图标后的 `NEGOTIATED partner rate` 仍是权益价。
- 价格行大小写不敏感，接受 `tax-in`、`Tax-In`、`TAX IN`、`tax-included` 等写法；块头/房间/权益/包含项均先 NFKC 归一并忽略格式差异，保留诊断原文证据。
- 每个实收块有稳定 `sourceRowId`（原始序号 + 归一化方案/价格行派生），同样内容的两条块仍有不同 ID；重放同一样本 ID 稳定。行诊断记录 parsed/pending/unbookable/unknown、原因、权益是否查询/列明/未列明。
- 声明数与实收数分开：`SHOWING X OF Y ROWS` 或 `N rates for hotel` 写入 `declared_rows`、`received_rows`、`missing_rows`、`upstream_truncated`；无法识别价格、无房、会员不可订、待核分别统计，不伪造缺失行。
- 结构化结果与文本逐行按唯一金额/币种/房型/方案映射；同一行只计一次，缺税基可从唯一对应文本补齐；结构化空/部分时用文本补充，剩余不明文本行保留为独立来源，禁止跨行带权益、金额或佣金。
- 待核/未知/不可订行不进入最低价或客户确认报价；内部仍可追踪。客户行的 `match_summary` 只统计对客可见行，不泄露被隐藏的公开价数量。
- 服务端不再把 `summarizeHotelOffers` 截到 20 条；客户报价候选不再在 16 条停止。前端首屏每渠道 5 条，展开显示第一页 20 条，之后每次再加载 20 条，直到全部；折叠不会删除原方案。翻页/筛选只改本地，不重复请求供应商。

### 1.3 Sabre 身份自动保存与跨会话复用

- `resolveSabreCodes` 统一处理 `chain_code`/`hotel_code`/`sabre_code`：保留前导零、全角归一、合并分隔符；显式分列与组合编码不一致直接标冲突，不猜其中一个。规划、执行前检查、缓存键和 FlyBest 输入全部使用同一解析；只有有效组合编码且 MyTour 关闭也可直查。暂停/待确认映射不用于自动查询。
- 首次无已验证编号时仅在 FlyBest 已选中且 MyTour 辅助渠道允许时查号；候选须唯一且名称/城市/国家匹配。FlyBest 响应头或结构化回包必须出现与请求一致的酒店编号，才形成 `verified` 证据；请求成功、模型猜测、本地 `resolved_hotel` 回显都不算。AID、来源、验证时间、编码、状态、国家写入最小资料行；没有资料时创建最小记录。
- 无房、超时、限流、授权过期、价格解析失败不视为编码失效；仅显式“invalid/unknown hotel code”或回包身份不符才暂停旧映射。允许时只做一次受控重新查号和一次验证（失败恢复也限制为一次传输尝试），成功替换记录 `recovered_after_invalid`，失败保留旧码和原因待管理员处理。
- 管理员手动确认值优先：手动锁定遇到不同编码时进入 `pending_confirmation` 且不改编码；管理员可锁定、解锁、确认（不产生新收费查询）、纠正、解绑、暂停，全部写追加历史。旧请求使用 `identity_version` 条件更新，不能覆盖更新后的管理员修改；同酒店并发首次查询以唯一主键和一次重读幂等收敛，不重复建档。
- 资料仍按账号隔离；当前数据库没有可靠组织归属/授权模型，因此未开启跨账号组织共享，也不放宽整表 RLS。身份字段只能 service role/管理员端点写，客户端提交的编码永远不被信任。
- 未确认编号留存许可时服务端跳过自动写回，报价仍正常返回并记录跳过原因。环境开关：`SABRE_IDENTITY_RETENTION_PERMITTED=true` 才允许写身份与诊断中的编码；`TRAVEL_DIAGNOSTIC_SAMPLE_RETENTION_PERMITTED=true` 才允许保存可重放样本。

## 2. 数据库迁移、开关与回滚

新增且仅新增两个可重放迁移，均未应用到生产：

1. `supabase/migrations/20270102130000_sabre_identity_persistence.sql`：在现有 `hotel_profiles` 增加身份状态、来源、AID、验证时间、待确认原因、手动锁、`identity_version`、国家；强化现有触发器的服务端写保护；新增仅服务端可读的 `hotel_profile_identity_history`。不重写已有编码，不合并资料。
2. `supabase/migrations/20270102140000_travel_query_diagnostics.sql`：新增 `travel_query_traces`、`travel_trace_channels`、`travel_trace_offers`、`travel_trace_displays`、`travel_diagnostic_alerts`、`travel_replay_samples` 及清理函数；所有表 RLS 开启、客户端全部 revoke。

保留期限与上限：元数据 90 天、样本 7 天、异常元数据 30 天；若供应商授权更短需调低配置。单项 trace 的 `retention_until` 在写入时固化，清理函数按存储期限及传入上限取更短者；样本到期先置 `samples=null` 并标记 `sample_expired`。报价 trace 每次最多 4000 行、事件最多 1000 条、字符串截断到 4000 字符；批次写报价每批 400 行。

回滚建议：

- 先停用两个环境开关（或删除对应 Secret）即可让新代码停止写身份/样本；旧代码可忽略新增列/表，因此**代码回退不需要立刻删除数据库对象**。
- 需要完整回退时，先导出/备份并按审计保留要求处理诊断表，再执行（仅作人工授权后的操作，不在本轮执行）：

```sql
-- 先确认没有正在使用第十轮 Edge Function，并完成备份/批准
drop table if exists public.travel_replay_samples;
drop table if exists public.travel_trace_displays;
drop table if exists public.travel_trace_offers;
drop table if exists public.travel_trace_channels;
drop table if exists public.travel_query_traces;
drop table if exists public.travel_diagnostic_alerts;
drop function if exists public.purge_travel_diagnostics(integer, integer, integer);
-- 身份历史默认保留供审计；若业务确认不再需要，再单独评估删除。
-- drop table public.hotel_profile_identity_history;
-- alter table public.hotel_profiles drop column ...; -- 不要在未备份时直接删身份列
```

供应商授权待核项：Sabre/FlyBest 是否允许长期保存酒店编号与验证证据；FlyBest 及其它渠道是否允许保存脱敏报价片段供本地重放；模型处理供应商文本的授权范围。未确认前保持默认关，仅保存允许的元数据。

## 3. 本地复现、测试与重放

工作目录：`E:\hotelmanage-ui`（Node 24，使用仓库自带依赖）。

```powershell
cd E:\hotelmanage-ui
node --experimental-strip-types --test tests/*.mjs
node node_modules/typescript/bin/tsc -p tsconfig.round7.json --noEmit
node node_modules/typescript/bin/tsc -p tsconfig.round6.json --noEmit
node scripts/check-round8-browser.mjs
node scripts/check-round2-sql.mjs
node scripts/check-round7-channel-sql.mjs
node scripts/check-round9-rework02-sql.mjs
```

本轮结果：

- 单元/集成测试：**91/91 通过**（日志 `output/round10/full-tests.log`）。
- TypeScript：`tsconfig.round7.json`、`tsconfig.round6.json` **均通过**。
- Round 8 浏览器回归：**通过**，含新增“管理员诊断页桌面/移动时间线、逐行来源与离线重放”场景；生产工作台全部使用模拟 Supabase/模拟供应商。日志 `output/round10/round8-browser.log`。
- SQL：`check-round2-sql.mjs`、`check-round7-channel-sql.mjs`、`check-round9-rework02-sql.mjs` 均通过；新增 `tests/round10-sabre-diagnostics-sql-regression.mjs` 通过（身份列/前导零/触发器/RLS/历史隔离/样本过期清理/级联）。
- 新增专项测试：`round10-sabre-identity-regression.mjs`、`round10-diagnostics-regression.mjs`、`round10-flybest-parser-regression.mjs`、`round10-offer-pagination-regression.mjs`、`round10-sabre-diagnostics-sql-regression.mjs` 全部通过。
- 浏览器截图：`output/round10/diagnostics-desktop.png`、`diagnostics-mobile.png`、`quote-desktop-first-5.png`、`quote-desktop-page-20.png`、`quote-desktop-loaded-all-25.png`、`quote-mobile.png`。运行浏览器脚本会重写 `output/round8-ui` 的已跟踪基线截图；本轮已恢复基线，只把本轮证据另存到 `output/round10`。

### 3.1 离线重放命令与合成证据

合成导出样本：`tests/fixtures/round10/replay-trace-export.json`，查询编号 `trq-synthetic-round10-0001`；由 `node --experimental-strip-types scripts/round10-make-replay-fixture.mjs` 可重复生成，不含真实客户、密钥、真实频道回包。

```powershell
node --experimental-strip-types scripts/replay-travel-trace.mjs `
  --file tests/fixtures/round10/replay-trace-export.json `
  --output output/round10/replay-result.json
```

结果：`external_requests=0`、`limitations=[]`、`before_rows=1`、`after_rows=1`、`before_offers=1`、`after_offers=1`、added/removed/changed 都为 0。本地命令和后台重放共用真实筛选/分组/权限逻辑，但不创建供应商/模型客户端、不写 trace、缓存、渠道统计、订单或资料库。

从前端走通示例：管理员打开“更多 → AI 查询诊断”，复制 `trq-synthetic-round10-0001`（或任意满足留存许可的查询编号），查看报价逐行来源 `fbrow_...` 与字段依据，确认展示回执为“未知（无回执）”，点击“离线重放”，再在本地执行上述命令对比同一导出 JSON；未确认留存许可时页面和命令都会说明只能查看元数据、不能重放。

### 3.2 P0 2.4 验收数据

测试使用 PGlite 持久化测试库和本地模拟 MCP（非真实供应商），可复现调用计数/代码：

- 首次查号：资料库无记录，MyTour `1` 次、FlyBest 报价 `1` 次；自动建档 `HY / 00781`（前导零保留），AID `AI-PARK`，状态 `verified`，来源 `mytour+flybest_response`。
- 重启/新会话换日期并用已确认别名复查：重新加载持久化资料，MyTour `0` 次、FlyBest 新报价 `1` 次，资料仍为 1 条，第二次写回为幂等 noop。
- 仅有组合 `sabre_code`、MyTour 关闭：MyTour `0` 次、FlyBest `1` 次并成功。
- 无房：MyTour `0` 次，旧编码仍 `verified` 且不清空。
- 明确编码无效：恢复 MyTour `1` 次、FlyBest `2` 次（旧码 + 新码验证），替换为 `HY / 00999` 并记历史；恢复仍失败时 MyTour `1` 次、FlyBest `1` 次，旧码保留并置 `suspended` 原因。
- 手动锁定冲突：保留人工编码并进入待确认；并发首次查询同一酒店只建 1 行；跨账号各自独立；未确认留存许可零写入；资料库写失败报价仍成功；差异/头回包身份不符不会保存或展示错酒店价格。

## 4. 验收矩阵证据映射

| 场景 | 证据（本轮） |
|---|---|
| P0 首次查号、跨会话复查 | `round10-sabre-identity-regression.mjs`：上述调用计数、前导零、来源、AID、写回前后、组合编码/MyTour 关、重启重载 |
| P0 编码异常与并发 | 同文件：无房不清码、显式失效单次恢复/失败、手动锁不覆盖、并发建档 1 条、跨账号隔离、重放零写回、写回失败仍报价；SQL 回归验证触发器/RLS |
| 仅问酒店介绍、只问上轮早餐、主动刷新一个渠道 | 第九轮 `round9-*` 与 Round 8 浏览器回归仍通过；直接刷新 trace 以 `entry=refresh`、`parent_trace_id` 关联，单渠道回归不新增请求 |
| 经济/高端/积分/未知/多目的 | 第九轮自主定价、VIP/积分、Round 8 浏览器回归通过；本轮分页/渠道规划回归通过 |
| 只查权益、排除积分、停止/恢复 | 第九轮自主定价与权限回归通过；本轮未改变 scope 代码，trace 决策记录请求/排除/跳过原因 |
| 查号失败、名称修正、部分超时、缓存命中 | Round 8 浏览器失败/超时/缓存场景通过；`round10-diagnostics-regression.mjs` 缓存命中字段与缓存来源 trace；FlyBest 恢复回归覆盖名称修正和失败 |
| 华尔道夫、丽思、半岛及格式变体 | 第九轮 FlyBest 全部专项测试通过；本轮新增图标移除、Tax-In 大小写、全角/大小写、无房/未知格式/权益未查/结构化+文本映射测试 |
| 上游声明多于实收、部分缺权益、混合格式 | `round10-flybest-parser-regression.mjs`：5 声明/2 实收/3 缺口、未知价格、权益未查、结构化+文本唯一映射、空结构化文本回退；未使用真实 86/60 回包，旧日志不可恢复的部分不作推断 |
| 前 20 条公开、随后 25 条权益 | `round10-offer-pagination-regression.mjs`：内部 45、对客 25、最后一条 `Room 44` 可引用、客户计数隐藏公开行、客户候选 25 条、零额外供应商调用；UI 分页源码断言与浏览器分页场景 |
| 同房型不同价格计划、预付、取消 | 第九轮套餐分组/预付/佣金测试与 Round 8 浏览器通过；服务端保留全部原方案，不再永久截断 |
| 管理员、VIP、普通用户、无诊断权限内部账号 | `round10-diagnostics-regression.mjs`：客户/内部员工 403、管理员查看/导出/删除有审计；第九轮 VIP 与客户 FlyBest 测试通过 |
| 相同样本重放两次、并发刷新、日志失败、过期清理 | 同诊断文件：固定时间重放差异为 0、两次结果一致、重放零外部请求/零写入、诊断库失败不阻塞报价、展示回执仅所有者；SQL 回归：过期样本清除与父表级联清理 |

## 5. 未完成 / 未验证 / 风险

1. **生产迁移和部署未执行**：两个新迁移、`admin-travel-diagnostics` Edge Function、`ai-accounting`/前端均只在本地验证；没有线上数据、真实供应商、真实模型或真实计费调用。
2. **真实模型 30 题盲测未运行**：`docs/round10-blind-test-30.md` 已准备 30 题；本轮模型用量为 0、真实供应商调用为 0。真实模型费用、供应商全模拟组合需另行审批。
3. **供应商留存许可未核实**：身份留存和样本留存开关默认关；生产启用前须确认 Sabre/FlyBest 及各渠道合同。未确认时诊断页只有受限元数据，历史轨迹无法重放。
4. **组织共享未启用**：当前仓库没有可靠组织归属/授权数据模型；仅实现账号隔离，未擅自共享公共身份字段。若未来引入组织，需要单独的数据模型和 RLS 复审。
5. **管理员“重新验证”不主动收费查询**：管理员可确认/纠正现有编码并锁定，或由下一次真实查价触发验证；没有新增收费查号按钮。
6. **性能未做生产基准**：诊断采集在内存中完成，完成后批量写三组记录，写入失败不影响报价；但真实 Supabase 写延迟、首屏额外耗时、日志队列吞吐未测量，不能把本地 PGlite/浏览器结果当作生产 SLA。
7. **离线重放只覆盖已保存适配器输出**：缺少某渠道解析层样本时会明确限制并跳过，不回源；真实旧日志无法恢复，不声称已确定历史漏价原因。
8. **Round 9 rework03 浏览器脚本未重跑**：本轮重跑了 Round 8 全量浏览器（含客户/VIP/手机/超时/缓存/轨迹）与新增诊断场景；第九轮单元/集成测试全部通过。若发布前要求逐脚本证据，可单独执行 ninth rework03 浏览器并保存到独立目录，避免覆盖已有基线。

## 6. 最终“漏价”反馈回答路径

管理员收到漏价反馈时：

1. **供应商给了什么**：在“AI 查询诊断”按查询编号/酒店/渠道找到 trace，看渠道 `upstream_declared_rows / upstream_received_rows / upstream_truncated` 与第 1 节渠道时间线；没有留存样本时只说明统计与原因，不伪称有原文。
2. **程序如何解析**：看每个 `source_row_id` 的 raw 序号、`parse_status`、`parse_reasons`、`field_basis`；pending/unknown 不进入客户报价，结构化/文本映射在同一条来源行上。
3. **哪里过滤/合并**：看 `filter_reasons`、`visibility_internal/customer`、`group_key/group_representative`、页码与模型引用；页面明确没有客户端回执时为“未知”，不把下发当看过。
4. **AI 引用了什么**：看模型引用 offer id；回答事实由服务端 `fact_ref` 校验，未引用不推断 AI 看过。
5. **用户能否查看**：客户页面只给安全查询编号和按当前权限过滤后的报价；普通/VIP/员工无权打开诊断详情。缺少某层证据时指出缺的是上游层、解析层、过滤层、引用层还是展示层，禁止用重复请求昨天的数据来猜测。
