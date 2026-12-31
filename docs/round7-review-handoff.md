# 第七轮旅行渠道整合 · 第二次返工审核交接单（Codex 复审）

更新时间：2026-12-31（Asia/Shanghai）。本交接单描述按 `docs/round7-rework-02.md` 完成第二次返工后的状态；未变更要求沿用 `docs/round7-rework-01.md`。第一次返工交接单（提交 `78fc861` 内旧内容）与旧接入说明已被本文件和最新 [接入说明](round7-travel-channel-integration.md) 覆盖。

## 0. 审核入口

- 仓库：`E:\hotelmanage`
- 分支：`round7-channels`
- main 基线：`5b9f044 test: support CRLF checkouts in frontend and reconciliation checks`
- 初版实现：`244cd06 feat: integrate Muse travel channels and admin manager`
- 第一次返工实现：`c192c47 fix: apply round7 rework pricing, permissions and channel safety`
- 第一次返工交接 docs 提交：`78fc861 docs: update round7 rework review handoff and verification notes`
- **第二次返工主体实现提交：`60c2fe8a2d2c6b411b9c709795677cd8477b62fe`**（代码、测试、迁移、接入说明、README、评估文档、第二/第一次返工单副本都在此提交；短 hash `60c2fe8`）。
- **历史展示补强提交：`7e22343513a96caa6ecc4481fea38fa9249d8cc1`**（旧 customer-safe 卡片在客户端显示前也清理房型/床型/餐食/取消/权益/价格说明；短 hash `7e22343`）。两次提交同属本轮实现。
- 本交接单本身是 `7e22343` 之后的 docs-only 提交；第二次返工代码审核以 **`78fc861..7e22343`** 的 diff 为准，回归基线仍看 `5b9f044..7e22343`。
- **本地分支尚未 push，也没有部署、没有合并 main、没有修改生产权限、没有调用付费接口。**
- 独立酒店比价中心留到下一阶段，本次未实现；工作区另有一份未跟踪的下一阶段需求记录 `docs/next-stage-hotel-comparison.md`，未纳入本轮提交。

建议给 Codex 的审核指令：

> 请独立复审 `round7-channels` 分支的第七轮第二次返工（`78fc861..7e22343`，回归看 `5b9f044..7e22343`）。先读 `docs/round7-rework-02.md`、`docs/round7-rework-01.md` 与实际 diff，不要先接受作者结论。重点核对：对客渠道名称与价格是否只在服务端映射一次、重开/复制/导出是否不二次加价；Directrate 对普通用户是否在服务端和客户端都完全隐藏、内部员工/管理员积分是否仍可见；FlyBest 对客房型/餐食/床型/权益/取消文本是否清理且内部佣金保留；旧 customer-safe 历史卡片是否也清理文本；FlyBest 权益是否进入员工 `customer_quotes` 和报价预览/复制/导出/图片；儿童是否在 MyTour/OAuth 前被阻止；数据库 FlyBest OAuth 是否真正参与 AI 工具可用性且保持懒刷新；`preference_configured` 是否真的区分“未设置/明确关闭”且遥测首次写入不改变偏好；迁移是否只清理非空旅行结果或实际旅行工具记录，普通会话摘要/metadata 是否保留；测试是否经过真实 handler、PGlite 真 SQL、浏览器行为路径。区分“本地模拟通过”与“真实 OAuth/供应商/模型未联调”。

## 1. 第二次返工单逐项完成情况

### 1.1 普通用户渠道名称与价格（返工单最新确认）

服务端 `travel-pricing.ts` 增加 `CUSTOMER_TRAVEL_CHANNEL_LABELS` / `customerTravelChannelLabel`：

| 内部渠道 | 对客显示名称 | 对客规则 | 实现核对 |
| --- | --- | --- | --- |
| 道旅 RollingGo | 奢隐 | 渠道参考总价 +7%，1,000→1,070 | 单渠道旧入口、`buildCustomerHotelOffer`、默认/点名/全部渠道、员工对客报价、`customer_quotes` 均统一映射 |
| LiteAPI / Nuitée | 海外优惠价 | 可信净总价 +7%；1100−佣金100→1070；已有显式净价不再扣佣 | 新增多个净价字段识别；显式净价 1000→1070；显式净价 950→1016.5；不会出现重复扣佣的 963 |
| Trivago | 海外公开价 | 公开价不加价 | 客户视图 1000；旧历史标签归一到海外公开价 |
| FlyBest | 高端权益价 | 房价不加价，保留权益，隐藏佣金及比例 | 客户/员工对客报价 3000，佣金仅内部可见 |
| 携程问道 | 携程问道 | 名称按原文；沿用现有查询和原文可见权限 | 映射函数返回携程问道，但继续不为客户调用/输出原文 |
| Directrate 积分 | 完全隐藏 | 不为普通用户调用；不显示名称、积分、估值、占位行或不可用提示；不计入展示渠道数 | 服务端在创建适配器任务前过滤；客户端历史归一化再移除行和含 Directrate 的可比组 |
| Skiplagged / Kiwi / Viator | 公开住宿价渠道二 / 机票渠道 / 活动渠道（沿用） | 未提及，沿用各自既有规则（Skiplagged/机票零加价，Viator +7%） | 映射保留旧中性名称 |

- 内部 `channel_id` 和内部标签不变；管理员/员工内部仍能看真实渠道、原价、佣金、积分和估值。普通用户 `rows[].offers[]`、结果和 `customer_quotes` 使用公开名称；内部多源结果里的 `customer_quotes`（员工/管理员生成对客报价）也使用公开名称和对客价，不携带佣金/积分。
- 覆盖旧道旅单渠道历史入口（`channel_label` 对客为奢隐，内部为奢隐主渠道）、多渠道 rows / 表格 / 可比组 / `customer_quotes`、AI 回复 prompt、卡片和历史回放；原本不显示来源的材料没有新增来源。`public/travel-channels.js` 只对 `customer_pricing===true` 做显示名归一化和 Directrate 过滤，并对旧卡片 offer 的房型/床型/餐食/取消/权益/价格说明做同口径文本清理；`public/app.js` 对客户报价视图的房型/餐食/取消/权益再做一次安全清理。
- 普通用户模型与响应不夹带内部标识：`customerTravelToolDefinition` 去掉内部 channels enum、内部映射说明、Directrate 专用字段和积分描述；`customerTravelToolArguments` 在客户视图回显/写入历史前把内部渠道值转为对客名、丢弃 Directrate/辅助渠道请求；下一轮模型历史中的 assistant tool-call 参数也做相同清洗。模型工具结果来自服务端客户白名单，已无 `channel_id`。
- 同一报价对象重开/再次复制/再次导出保持 3000/1070 等锁定对客总价；锁价方案只读 `customer_total_price`，不在前端或读取时再次计算。回归 `tests/round7-rework-customer-labels-regression.mjs`、PGlite/浏览器报价测试均覆盖。
- **角色验收**：`tests/round7-rework-customer-labels-regression.mjs` 覆盖普通用户、员工内部、管理员内部及员工/管理员生成对客报价；默认查询、点名查询、全部渠道、无结果状态；`tests/round6-agent-tool-loop-regression.mjs` 另外用真实 AI handler 对 staff/admin 内部 Directrate 积分和普通用户完全隐藏/强制调用拒绝做请求级验证。管理员/员工内部均可看 Directrate 积分；所有客户材料中 Directrate 不出现。
- 注意：携程问道只确认了名称；客户仍不调用携程问道、不展示其原文，保持现有权限边界。

### 1.2 P0 FlyBest 对客文本带佣金

- `travel-pricing.ts` 新增统一对客文本判定 `isCustomerTravelTextUnsafe(value,{allowPercent?})` / `customerTravelText(value,fallback,{allowPercent?})`：识别佣金/返佣/返点/抽成/抽佣/扣佣/净价/成本/利润/内部价/供应商等词、供应商品牌，以及默认不允许的百分比；取消条款传 `allowPercent:true`，保留“取消扣费 100%”这类合法条件。
- `travel-comparison.ts` 对客户房型、床型、餐食、取消、权益统一处理：房型不可靠时“房型信息待核实”，床型“床型待核实”，餐食“餐食以确认单为准”，取消“取消条款以确认单为准”；权益用 `safePerksForCustomer` 过滤。内部 `buildInternalHotelOffer` 保留原始房型/餐食/床型/取消与结构化佣金字段（金额、币种、比例、基数）。
- FlyBest 适配器不再把 `rateName` 回退成对客房型：`roomName` 与内部专用 `ratePlanName` 分开保存；内部展示允许回退到 `rate_plan_name`，对客房型绝不使用套餐名。
- 回归夹具：`tests/round7-rework-pricing-isolation-regression.mjs` 的 FlyBest 响应使用 `Deluxe Room - Commission 10%`、房费 3,000、佣金 300、结构化比例 10%、权益 `USD 100 酒店消费额度`、餐食/床型/取消带佣金或供应商品牌文本；验证适配器原始结果 → 普通用户 `rows[].offers[].room_name` 安全占位、员工 `customer_quotes[].room_name` 安全占位、房价仍 3000、内部佣金仍 300、对客权益保留、所有佣金/比例/品牌文本不进入对客结果。
- 普通账号模型输入/响应/工具历史：真实 handler 测试验证模型工具结果不含 `commission`/佣金/`FlyBest`/房型原文/10%，工具历史脱敏记录也不含这些文本；SQL 触发器仍负责数据库历史。员工客户报价预览/复制/导出/图片由第 1.7 项浏览器测试覆盖。
- 说明：旧的对客安全历史若来自本次修复之前，可能已保存过不安全房型/权益文本；`public/app.js` 在客户报价预览中再次做同口径清理，`travel-channels.js` 在历史卡片显示前也做同口径清理（`7e22343`）。新结果已在服务端清理；已持久化的旧原始 metadata 仍可能需要备份后数据清理/重新查询，不能用客户端显示清理替代数据库处置。

### 1.3 P1 首次查询后渠道自动停用（未设置 vs 明确关闭）

- 根因确认：第一次返工中，`travel_channel_settings` 的 SQL 默认 `enabled/is_default=false` 用于保证遥测安全，而合并逻辑把“存在行”当作管理员偏好；`recordTravelChannelObservations` 首次插入的行因此把原本默认参与的 RollingGo/Trivago 变成关闭。
- 修复：迁移与类型新增 `preference_configured boolean not null default false`。只有管理员显式保存（`upsertPreferenceRows`）写 `true`；`recordTravelChannelObservations` 与 `testResultRow` 只写各自遥测列，SQL 的 `ON CONFLICT DO UPDATE` 不触碰偏好列。`mergeTravelChannelSettings` 对无标记行按渠道目录默认，对标记为 true 且 `enabled=false` 才判定为管理员明确关闭。
- 升级回填：迁移把 `updated_by is not null` 的旧行标记为已配置（第一次返工中管理员保存写 `updated_by`，遥测/测试不写），避免部署后丢失已有显式偏好；遥测/测试行保持未设置。没有 `updated_by` 的旧管理员偏好无法自动识别，已在上线说明中写明需重新保存。
- `tests/round7-rework-preferences-migration-regression.mjs` 使用 PGlite 执行真实迁移，并用真实 `recordTravelChannelObservations`、`testResultRow`、`validatePreferenceChanges`、`upsertPreferenceRows` 走“首次写库再读取”：空偏好表配置 RollingGo/Trivago → 两者启用且默认参与；首次真实遥测插入后数据库行 `preference_configured=false/enabled=false/is_default=false`，重新读取并合并仍启用/默认参与；连续第二次查询、连接测试、管理员显式关闭后再遥测/测试、管理员显式启用付费渠道后再遥测、并发保存（管理员保存与遥测 upsert 竞争）；LiteAPI/FlyBest 等收费渠道反复遥测后始终默认关闭。
- 管理员显式关闭优先于点名/all/旧工具及后续遥测；SQL 检查还验证旧管理员行回填与遥测行仍为未设置。

### 1.4 P1 迁移误清普通会话摘要

- 根因确认：`public/app.js` 之前对普通回答也写空 `travel_results:[]`；迁移按 `metadata ? 'travel_results'` 清理摘要会把普通会话误判为旅行会话。
- 客户端：普通回答不再写入空 `travel_results` 键，只有非空数组才写入 `assistantMessageMetadata.travel_results`；`tests/ai-ui-regression.mjs` 断言非空条件写入且不再有空数组默认。
- 迁移 `20261231100000_travel_channel_management.sql` 的历史重写与摘要清理条件都改为：`jsonb_typeof(metadata -> 'travel_results')='array' AND jsonb_array_length(...) > 0`，或该会话存在真实旅行工具调用记录。缺键、空数组、普通记账消息和普通会话都不再触发。
- `scripts/check-round7-channel-sql.mjs` 迁移前加入：缺失 `travel_results` 键、`{"travel_results":[]}`、普通记账会话、仅“真实旅行工具调用记录但无 travel_results”的会话；迁移后缺键/空数组/普通会话的摘要和 metadata 保留，真实旅行历史清理；末尾重跑迁移断言普通会话仍保留、脱敏占位稳定、升级偏好回填生效。
- **部署前告知**：迁移会把现有内部旅行历史永久改写为占位（非空 `travel_results` 或实际旅行工具调用），原内容不可恢复可回放；执行前必须备份并按接入说明准备恢复方案（整库/相关表快照或迁移前 assistant 表备份）；customer-safe 记录保留。普通会话不再被误清。

### 1.5 P1 FlyBest 丢儿童

- `travel-comparison.ts` 的 FlyBest 分支在任何 MyTour 酒店身份查询、FlyBest 调用、OAuth 刷新/OAuth 客户端读取之前检查 `children>0` 或 `childAges.length>0`。当前 FlyBest Sabre 工具未核实儿童字段，直接返回 `needs_input`，提示暂不支持携带儿童，未查询酒店身份、未刷新授权、未生成报价。
- 结果不生成 offers、不生成 `customer_quotes`、不进入可比组；普通用户只收到中性缺输入提示，不暴露内部字段。测试断言 MyTour/FlyBest 网络调用为 0、OAuth 客户端未触碰；纯成人 1 间 2 成人对照仍成功并生成 3000 报价。

### 1.6 P1 数据库 OAuth 授权时 AI 不提供比价工具

- `resolveTravelAvailability` 现在把运行时读取到的 `runtime.flybestToken` 传给 `travelChannelStatuses(undefined,{authorized:{flybest:true}})`，再与管理员偏好合并；不再只依赖环境 `FLYBEST_ACCESS_TOKEN`。
- 真实 AI handler 测试 `tests/round6-agent-tool-loop-regression.mjs`：无环境 FlyBest 令牌、数据库有有效访问令牌、仅 FlyBest 酒店报价启用且 MyTour 可用（其他渠道显式关闭）时，模型收到的工具列表包含 `compare_travel_hotels`，模型实际调用成功，结果标签高端权益价、房价 3000、权益 USD100 且无佣金；供应商请求头使用数据库令牌，未访问 token/register/authorize 端点，不提前刷新。
- 同一场景在数据库无有效令牌时，以及令牌仍在但管理员停用 FlyBest 时，`compare_travel_hotels` 不出现在模型工具列表；模型强制调用被拒绝、无 FlyBest/MyTour 外呼、无 token 端点调用。工具 schema、模型输入、响应及历史不含内部渠道 ID/字段。
- 懒刷新边界：有效令牌不刷新；FlyBest 只有在被选中且通过启用/可用预检后才在适配器内使用/刷新既有令牌（第一次返工 OAuth 版本 CAS 断言保留）。

### 1.7 P1 FlyBest 权益未传入员工客户报价

- `travel-comparison.ts` 的 `CustomerQuotePlan` 增加清理后的 `perks`；员工内部结果里 `customer_quotes[].perks` 现在保留 `每日早餐`、`USD 100 酒店消费额度` 等安全权益（佣金/品牌/比例文本被过滤）。普通用户 `rows[].offers[].perks` 同样保留。
- `public/app.js` 的 `currentTravelQuoteView` 读取并再次清理 locked plan 的 `perks`，预览显示“权益”行，`travelQuotePlainText`（复制）、“导出文本”、下载图片的 rawBody 都包含权益；同时对旧方案房型/餐食/取消做客户文本清理，防止旧历史残留佣金/供应商信息。
- 浏览器 E2E（`scripts/check-round6-rework-critical.mjs`，由 `scripts/check-round2-browser.mjs` 调用）新增 FlyBest 客户报价夹具：房型/套餐/餐食/取消/权益中故意夹带佣金比例与供应商文本；验证预览、纯文本、复制、导出、图片均含 `USD 100 酒店消费额度` 与 `¥3,000`、使用房型安全占位、无佣金/比例/供应商/原房型文本；重开同一报价和再次导出仍为 3000，不二次加价；没有泄露内部字段（`customer_reference` 报价不能作为订单成本的既有约束仍由原测试覆盖）。
- 回归数值：房费 3000、权益 100、佣金 300，只有内部能看到佣金。

### 1.8 复测与交接

- 新增行为测试覆盖适配器到对客结果、首次写库再读取、真实 AI handler 工具列表与调用、PGlite SQL、浏览器预览/复制/导出/图片。
- 更新 `docs/round7-travel-channel-integration.md`、`README.md`、`TRAVEL-PROVIDER-EVALUATION.md` 与本交接单；`docs/round7-rework-02.md` 与用户更新的 `docs/round7-rework-01.md` 已纳入实现提交。
- 第一次返工的全部安全断言（凭据不外发、错误脱敏、沙盒、白名单、角色权限、OAuth 版本、停用/外呼 0、历史脱敏等）保留并继续通过。

## 2. 主要修改位置（`60c2fe8` + `7e22343`）

- `supabase/functions/ai-accounting/travel-pricing.ts`：客户渠道名称映射、Directrate 隐藏、对客文本统一判定与清理。
- `supabase/functions/ai-accounting/travel-comparison.ts`：客户/内部标签映射、客户 offer 文本清理与权益、客户报价 perks、FlyBest 儿童前置拦截、LiteAPI 净价与客户渠道选择过滤。
- `supabase/functions/ai-accounting/travel-keyed-providers.ts`：LiteAPI 显式供应商净价字段识别（不再第二次扣佣）、FlyBest `roomName`/`ratePlanName` 分离。
- `supabase/functions/ai-accounting/travel-adapter-common.ts`：内部专用 `ratePlanName` 字段。
- `supabase/functions/ai-accounting/travel-channel-settings.ts`：`preference_configured` 读取、合并、管理员保存写入与测试/遥测部分 upsert 语义。
- `supabase/migrations/20261231100000_travel_channel_management.sql`：`preference_configured` 列与升级回填、历史非空结果/真实旅行工具条件、摘要清理范围、幂等重跑。
- `supabase/functions/ai-accounting/index.ts`：数据库 OAuth 状态进入工具可用性、客户工具 schema 去内部标识、客户工具参数/模型历史归一化；旧 RollingGo 单渠道对客标签。
- `public/app.js`：普通回答不写空 `travel_results`、报价权益行与预览/复制/导出/图片、报价视图客户文本二次清理。
- `public/travel-channels.js`：客户/旧历史渠道显示名归一化、旧卡片对客文本清理、Directrate 行/可比组过滤、保留内部视图。
- 测试/脚本：`tests/round7-rework-customer-labels-regression.mjs`（新增）、`tests/round7-rework-preferences-migration-regression.mjs`（新增）、`tests/round7-rework-pricing-isolation-regression.mjs`、`tests/round6-agent-tool-loop-regression.mjs`、`scripts/check-round7-channel-sql.mjs`、`scripts/check-round7-browser.mjs`、`scripts/check-round6-rework-critical.mjs` 及其他 fixture/旧断言更新。

## 3. 验证记录（最终日志均在仓库外，独立复跑）

工作目录：`E:\hotelmanage-round7-evidence\`

- **Node 单测：58/58 通过，0 跳过**。日志 `rework02-unit.log`（命令 `node --experimental-strip-types --test tests/*.mjs`）。
  - 原 56 项全部保留并通过（含第一次返工的安全/权限/OAuth/定价/隔离回归）。
  - 新增 `tests/round7-rework-customer-labels-regression.mjs`、`tests/round7-rework-preferences-migration-regression.mjs`；扩展 FlyBest/儿童/权益/真实 handler 场景。
- **四组隔离 SQL 全部通过**：`rework02-check-reconcile-sql.log`、`rework02-check-round2-sql.log`、`rework02-check-round3-audit-sql.log`、`rework02-check-round7-channel-sql.log`；验证 RLS/令牌权限、OAuth 版本列、`enabled/is_default/preference_configured` 默认 false、管理员旧偏好回填、查询遥测、历史脱敏/旧数据重写、缺键/空数组/普通会话保留、真实旅行工具记录清理与迁移重跑。
- **类型检查**：`tsc -p tsconfig.round6.json`、`tsc -p tsconfig.round7.json`、Edge Deno shim 类型检查全部 exit 0（`rework02-typecheck-*.log`）；入口/处理器语法检查通过。
- **浏览器模拟（Edge headless）**：
  - 第七轮专用：`node scripts/check-round7-browser.mjs` 通过（`rework02-browser-round7.log`）；包括管理面板、11 渠道、四状态、保存/测试/授权、客户/旧历史名称归一化、旧卡片佣金/品牌文本清理与安全占位、Directrate 隐藏、可比组过滤和卡片布局。
  - 原有全量 E2E：`node scripts/check-round2-browser.mjs` 通过（`rework02-browser-existing.log`）；新增 FlyBest 客户报价预览/复制/导出/图片与重开不二次加价断言，原有订单/导入/账号/AI 草稿/权限路径继续通过。
- `git diff --check`：通过。
- **第二次返工没有执行真实 OAuth、真实供应商或真实模型联调；没有调用付费渠道。** 第一次返工留存的免 Key 公共只读记录（`rework-live-adapter-check.json/.log`）不是第二次返工新增证据，也不能代替真实 OAuth/权益字段/付费渠道/真实模型的部署后验证。

## 4. 复审重点问题

1. **偏好标记语义**：`preference_configured` 是否只在管理员显式保存写 `true`，遥测/连接测试是否确实从未触碰它；升级只回填 `updated_by is not null` 是否会被旧数据/异常写入误用，是否存在旧管理员偏好未回填的业务风险（已在接入说明和上线步骤注明重新保存兜底）。
2. **Directrate 对客边界**：服务端 `travelChannelCustomerEligible` 过滤、客户 `customer_quotes`、客户端历史行/可比组移除、模型工具 schema/参数/历史是否都没有内部 ID/积分/占位；员工/管理员内部是否仍可实际查积分。
3. **对客名称与价格**：是否所有旧单渠道入口/多渠道 rows/客户报价/预览/复制/导出都映射到公开名称；RollingGo +7%、LiteAPI 显式净价不二次扣佣、Trivago/FlyBest 零加价；同一报价重开/复制/导出是否不变价；Skiplagged/机票/Viator 是否未被误改。
4. **FlyBest 对客文本**：房型/套餐回退/餐食/床型/权益/取消六个面是否都已覆盖；安全占位与 `allowPercent` 取消条款是否合理；内部结构化佣金是否原样保留，模型/响应/历史/员工报价是否无佣金或供应商信息。
5. **FlyBest 儿童**：是否在任何外呼/OAuth 读取前停止，是否确实无报价/客户报价/可比组，纯成人对照是否正常。
6. **数据库 OAuth 工具可用性**：真实 handler 下模型工具列表、调用结果、数据库 token 使用与无刷新断言是否成立；无有效 grant 或管理员停用时是否隐藏且强制调用无外呼。
7. **迁移摘要清理**：条件是否只命中非空 `travel_results` 或实际旅行工具记录；缺键/空数组/普通会话 metadata 是否逐字节保留；迁移重跑是否幂等；部署文档是否充分说明历史永久占位与备份恢复。
8. **测试真实性**：上述场景是行为测试（真实适配器/真实 handler/PGlite/Edge headless），不是只看源码字符串；但 **真实 OAuth/供应商字段/模型仍待部署后联调**，不能把本地通过写成生产验证。

## 5. 复跑命令与证据

```text
node --experimental-strip-types --test tests/*.mjs
node scripts/check-round7-channel-sql.mjs
node scripts/check-reconcile-sql.mjs
node scripts/check-round2-sql.mjs
node scripts/check-round3-audit-sql.mjs
node scripts/check-round2-browser.mjs
node scripts/check-round7-browser.mjs
node node_modules/typescript/bin/tsc -p tsconfig.round6.json
node node_modules/typescript/bin/tsc -p tsconfig.round7.json
```

- 第二次返工证据：`E:\hotelmanage-round7-evidence\rework02-*.log`（unit、四组 SQL、typecheck、browser）。
- 浏览器截图由 `scripts/check-round7-browser.mjs` 写入其 evidence/screenshots 目录；第七轮脚本的运行日志显示完整通过。
- 第一次返工证据仍保留（`rework-final-*`），仅用于证明此前安全检查的历史，不能替代二次返工最终日志。
- 环境说明：PGlite 为本地嵌入式 Postgres；Edge 浏览器为 headless Chromium/Edge 模拟多账号 Supabase；AI handler 用受控模型与 In-memory Supabase stub。

## 6. 上线依赖与仍有限制

- 审核通过前未部署；上线需执行迁移、重新部署 `ai-accounting`、`admin-travel-channels`、`travel-channel-oauth --no-verify-jwt`（具体见接入说明第 10 节）。
- **迁移前备份/恢复方案**：迁移会永久把现有内部旅行历史改为占位；必须提前备份数据库（至少 assistant_messages、assistant_tool_calls、assistant_conversations、travel_channel_settings）并确认可恢复。customer-safe、普通会话、空数组/缺键记录保留。
- **未联调**：真实 FlyBest OAuth 全流程、真实 LiteAPI/Directrate/Ctrip/FlyBest 供应商响应与计费字段（尤其 LiteAPI 实际净价字段名、FlyBest 佣金/权益字段结构、儿童字段）、真实 AI 模型调用新工具、生产 Supabase 迁移/RLS/触发器并发。代码中的显式 LiteAPI 净价字段名是兼容性试探列表，需部署后用真实账户核对；FlyBest 儿童字段未核实，当前按安全阻止处理。
- 偏好标记回填依赖 `updated_by`：升级前没有 `updated_by` 的旧管理员偏好需要管理员重新保存一次；只由遥测/测试写入的行保持未设置，收费渠道仍默认关闭。
- 独立酒店比价中心、价格监控、批量查询和降价通知不在本轮范围；本轮没有实现或部署下一阶段功能。
