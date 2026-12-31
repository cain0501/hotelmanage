# 第七轮旅行渠道整合 · 第一次返工审核交接单（Codex 复审）

更新时间：2026-12-31（Asia/Shanghai）。本交接单描述的是按 `docs/round7-rework-01.md` 完成返工后的最终状态；返工前交接单（提交 `23f80a2`）与接入说明中的旧规则已被本文件和最新 [接入说明](round7-travel-channel-integration.md) 覆盖。

## 0. 审核入口

- 仓库：`E:\hotelmanage`
- 分支：`round7-channels`
- main 基线：`5b9f044 test: support CRLF checkouts in frontend and reconciliation checks`
- 初版实现：`244cd06 feat: integrate Muse travel channels and admin manager`
- 初版接入文档：`d803c96 docs: add round7 travel channel deployment and verification notes`
- 初版 GPT 审核交接：`23f80a2 docs: add GPT review handoff for round7 channels`
- **本轮返工实现提交：`c192c479f70915671c7ae0fec520f0e768b663a7`**（代码、测试、迁移、接入说明、返工单副本都在此提交）
- 本交接单是之后的 docs-only 提交；审核代码请以 `5b9f044..c192c47` 为准，其中 `23f80a2` 仅旧交接单，`c192c47` 为全部返工实现。
- **本地分支尚未 push，也没有部署、没有合并 main、没有修改生产权限、没有调用付费接口。**

建议给 Codex 的审核指令：

> 请独立复审 `round7-channels` 分支的第七轮第一次返工，代码基线为 `5b9f044..c192c47`。先读 `docs/round7-rework-01.md` 与实际 diff，不要先接受作者结论。重点核对：角色/对客隔离是否在服务端和持久化层成立；每渠道定价是否与返工单逐项一致；供应商错误/OAuth 错误是否会泄露合成测试凭据；沙盒是否只在管理员测试可见；酒店身份、人数/金额、可比组是否严格；计费渠道是否真正默认关闭且测试/遥测不会隐式开通；OAuth 版本原子性；历史降权是否安全；以及测试是否真正经过 handler/结构化行为验证而不是只做静态断言。区分“本地模拟通过”“真实免 Key 联调通过”和“仍因缺少真实密钥/部署环境未验证”。

## 1. 返工单逐项完成情况

### 1.1 角色与权限（返工单第一节）

- 服务端继续使用 `profiles.role='admin' AND account_status='approved'` 判定管理员；已批准非管理员只有 `has_feature('travel.raw_price') === true` 才进入内部视图；`canViewRawTravelPrice !== true` 即普通对客视图；权限 RPC 读取失败返回 503；未批准账号在 AI 入口和管理入口都被拒绝。
- 新增管理员/员工/普通用户/未批准账号的请求级测试：`tests/round7-rework-permission-oauth-regression.mjs`。直接调用真实 `handleAdminTravelChannels(request, deps)`，管理员成功，员工（含只有 settings.manage 的非管理员场景）、普通用户、未批准管理员、未批准普通账号对 list/save/test/auth_start/auth_disconnect 全部 403；未批准/失效 profile 读取失败 503；缺少 Bearer 401。
- 管理员接口对非管理员在读取/写入任何 service-role 数据前返回 403。员工/普通用户不能读取 OAuth 令牌；令牌表无客户端策略且对 `anon/authenticated` 撤销权限。
- 没有给员工授予 admin，没有批量改账号，没有扩大订单/财务权限。

### 1.2 内部与对外分离（返工单第一节后半）

- 服务端：`travel-comparison.ts` 的 `buildCustomerHotelOffer` 按允许字段重建对客酒店结果；`buildCustomerFlight` / `buildCustomerActivity` 按允许字段重建机票/活动结果；对客结果删除 `channel_id`、`latency_ms`、`error_code`、请求渠道模式、内部佣金/成本/净价拆分/积分/估值/沙盒/原始摘要/预订链接/供应商备注。Directrate 和 Ctrip 在客户查询发起前就被过滤，不发送请求、不显示原文。
- 模型输入：对客工具结果已经是对客白名单结构；对客 prompt 使用独立的 `travelComparisonCustomerBaseRules`，不携带内部渠道定价、积分估值基准、佣金/净价等规则；`assistantModelContext` 另外把所有带 `travel_results` 的旅行消息排除出模型历史和会话摘要输入，避免内部原价经后续摘要回灌。
- 管理员/员工客户报价：
  - 旧单渠道内部原价方案：服务端返回 `customer_total_price` / `customer_average_price`（RollingGo +7%，总价反算均价），前端 `startTravelQuote` 锁定该服务端总价并禁用价格手动输入；`currentTravelQuoteView` 在锁定状态使用服务端总价。员工不能把 1000 原价手动填成 9999 对客。
  - 新多源内部结果：服务端同时生成 `customer_quotes`（只含对客字段、`price_locked:true`），多源卡片渲染“生成客户报价（按普通用户规则）”按钮，点击后用该服务端对客总价进入现有报价预览；不包含佣金、内部渠道或原价。
  - 普通用户视图不渲染内部单渠道比较表、佣金列或报价按钮；`travelRateComparisonHtml` 对 `customer_pricing:true` 直接返回空。
- 对客卡片渲染器 `public/travel-channels.js`：对客视图隐藏“预计佣金”列、内部模式/延迟/内部报价按钮；内部视图才显示净价/含佣/佣金/权益价口径和客户报价入口。
- 复制、导出、图片、订单草稿沿用第六轮白名单文案；对客历史可回放，内部历史不再持久化原文。

### 1.3 历史与降权（P0/P1 共同要求）

- 迁移新增 `travel_history_json_has_internal`、`assistant_messages_redact_internal_travel`、`assistant_tool_calls_redact_travel`：
  - 内部旅行结果（`customer_pricing` 非 true、缺少 `customer_sanitized`、或嵌套命中内部字段）写入 `assistant_messages` 时被替换为“含内部旅行价格/佣金/估值的历史结果已隐藏，请按当前账号权限重新查询”的占位，原 assistant 正文也替换为隐藏提示。
  - 只有服务端重建且带 `customer_pricing:true,customer_sanitized:true`、且递归检查无内部键的客户结果可保留。
  - 所有旅行工具调用结果只保留分页所需的最小摘要（`search_travel_hotels` 保留 query、next_page_token、retrieved_at、kind），清空 `error_message`；没有原始价格、佣金、供应商错误文本或凭据。
  - 迁移会主动重写历史内部消息/工具记录，并清空与旅行相关的旧会话 summary；新旅行 turn 的服务器摘要生成被跳过，客户端也不再发送旅行历史给模型。
- 客户端保留 `assistantMessageHiddenFromTravelPricing` 作为旧数据/当前会话显示保护；切换账号/清空会话沿用第六轮隔离，旅行选择按账号+会话隔离。
- SQL 行为检查 `scripts/check-round7-channel-sql.mjs` 验证旧记录重写、新内部记录脱敏、未标记/带内部键的 customer 记录脱敏、customer-safe 记录保留、search_travel_hotels 分页摘要保留。
- 注意：这不是把内部价格“加密保存后降权隐藏”，而是**不再保存可回放的内部旅行结果原文**。内部用户重开会话需要重新查询，这是返工单允许的安全取舍。

### 1.4 按渠道定价（返工单第二节）

- 新增 `travel-pricing.ts` 作为唯一渠道价格规则：
  - Trivago/Skiplagged 酒店：0%；FlyBest 酒店：0% 且不减佣；所有机票：0%；RollingGo 酒店：+7%；LiteAPI：只能从可信净价（含佣总价 − 佣金，只扣一次）+7%；Viator 活动：暂 +7%；Directrate/Ctrip/MyTour/TripDeals：不参与对客报价；未知渠道：不对客输出。
- `travel-comparison.ts` 用 `buildInternalHotelOffer` / `buildCustomerHotelOffer` 为每个渠道生成内部/对客两种结构；旧单渠道 RollingGo 工具也在服务端生成 `customer_total_price`/`customer_average_price`，客户报价与草稿使用同一结果。
- 金额规则：总价 authoritative（`stayMoneyViews` 先算总价再反算全部房间每晚/每间每晚）；2 间 × 3 晚 × 1000 = 6000 有单测；供应商已经给总价时不重复乘间夜。Trivago 多间真实接口已实测：2 间时 `price_per_night`/`price_per_stay` 均翻倍，所以缺省总价用 nightly × nights（不再乘 rooms）正确；Skiplagged 详情优先 `totalPriceInDollars`，搜索页起价无总价时不伪造客户总价。
- LiteAPI：佣金缺失或币种/扣佣依据不完整时 `commission_known/net_known=false`，内部显示未推算、待核，客户无报价或“待核价”，不出现 1070 猜测；部分房间税费字段缺失时 `taxIncluded=null`。
- FlyBest：佣金只按结构化字段（数字或对象，带显式币种）展示；缺失“佣金未提供”，明确 0 才 0；自然语言佣金不解析；权益/取消/备注过滤含佣金或成本字样的文本；仅无结构原文时内部 reference_text 可看、对客不转发。

### 1.5 错误信息与凭据（P0）

- 新增 `travel-errors.ts`（`TravelProviderError` / 安全错误码 / 安全中文提示 / 安全诊断码）。MCP 客户端、适配器、探测、OAuth 换码/刷新、管理 handler、OAuth handler 全部不转发供应商错误正文、嵌套 error 字段、JSON-RPC error.message 或 OAuth `error_description`。
- `mcp-http-client.ts` 不再在 message 中放 HTTP body preview；`travel-adapter-common.ts` 的 `extractMcpJson`/`assertBusinessSuccess` 不再拼接供应商 message。
- `rollinggo-provider.ts` 不再把供应商 payload.message 放入 warning；不再把 supplier price message 放进公开 referencePrice。
- 测试 `tests/round7-rework-security-regression.mjs` 覆盖 HTTP 401 body、JSON-RPC error、工具 isError、nested business error、Ctrip body、LiteAPI error、probe tools/list error、查询遥测；`tests/round6-agent-tool-loop-regression.mjs` 增加真实 AI Edge handler 的供应商回显凭据场景，断言浏览器响应、模型输入、工具记录和运行记录都不含合成的 Bearer/refresh/code/verifier。
- 管理员/OAuth request-level 测试额外断言 admin list、admin audit、OAuth callback/错误页不出现合成密钥、授权码、PKCE verifier、刷新令牌。
- 测试凭据全部为合成值，没有把真实 Secret 写入测试或证据。

### 1.6 沙盒（P0）

- LiteAPI 只要 payload `sandbox/isSandbox` 或 `sand_` Key 任一命中，适配器即标记 `isSandbox=true` 并保留 `metadata.sandbox`。
- 常规内部查询和客户视图都会阻止该结果：行状态 unavailable、offers 为空、不会生成 `customer_quotes`；JSON 不含 429.01/24.27/404.74/433.07。
- 只有 `allowSandboxTest:true` 且非客户视图才返回沙盒 offers，带 `is_sandbox:true` 与明确提示；沙盒不进入最低价组、不可生成客户报价。

### 1.7 酒店匹配、人数与金额、可比组（P1）

- `hotelNameMatchScore` 保留物业类型词，`广州瑰丽府邸` 与 `广州瑰丽酒店` 不匹配；`decideHotelMatch` 即使单结果也校验名称/城市，多个相近候选返回 needs_input 人工确认，不用第一个；优先使用上下文里的已确认 `providerHotelId` 提示（`hotel_profiles` 可由调用方加载，失败不影响）。
- 入口严格校验成人 1-16、间数 1-10、儿童 0-8/年龄 0-17、儿童数=年龄数、晚数≤30、航班成人 1-9/儿童 0-8/婴儿 0-4；超过单渠道能力返回 needs_input，不静默 clamp；适配器内部也不再静默缩小参数。
- `findComparableOfferGroups` 新条件：同酒店名、日期、成人/儿童/年龄、房间数、晚数、币种、价格口径、房间名、床型、早餐份数（无早/单早/双早；含早餐无份数视为未知）、税费、权益、退款截止、扣款/取消文本全部明确且一致；要求库存 known 且剩余≥房间数、`is_on_request===false`、无沙盒、非积分/自然语言；至少两渠道；最低价先比总价再比均价；内部不同价格口径不混组。
- 测试覆盖无早 vs 含早、单早 vs 双早、退款截止不同、扣款不同、库存未确认、on_request 未知、沙盒、积分、不同价格口径、同渠道、床型缺失；也从真实适配器模拟响应走到最终分组和客户视图。

### 1.8 开关与费用（P1）

- `travel-channels.ts` 增加 `defaultEnabled`、`testMayCharge`；LiteAPI/Directrate/Ctrip/FlyBest `defaultEnabled=false`、`defaultParticipating=false`。免费 keyless 仍默认启用/参与；RollingGo 保留既有配置。
- SQL `travel_channel_settings.enabled/is_default` 默认值改为 false；`travel-channel-settings.mergeTravelChannelSettings` 在无 row 时使用 `status.defaultEnabled` 回退，`is_default` 仅当显式 row 或免费目录默认参与，helper 永不默认。
- `loadTravelComparisonRuntime` 在配置表/迁移/客户端不可用、或任一读取错误时 `settingsReady:false`；比较服务对该请求把所有渠道设为 disabled、不出外呼、不恢复旧配置；AI 工具动态隐藏。
- 测试/遥测只 update 元数据列：管理 handler 的 test 写入 `testResultRow`，查询遥测写 `recordTravelChannelObservations`；新 row 继承 SQL 默认 false，已有 row 的 enabled/is_default 不变。request-level 测试验证 disabled 保持 disabled、enabled 保持 enabled、全新 row 默认 false。
- 全局 `TRAVEL_SEARCH_ENABLED=false`、管理员停用 row、点名禁用渠道、`["all"]`、旧版四工具都优先：单元测试断言 `fetchImpl` 外呼计数为 0；旧工具 handler 入口还额外检查 `travelAccess.legacyAvailable`。
- `testMayCharge` 在 admin list/test 响应中返回；Ctrip 测试按钮前 `window.confirm` 提示可能计入额度/费用，界面测试断言取消时不会发请求。
- 仅在选中且允许时刷新 OAuth：`loadTravelComparisonRuntime` 只读 stored token 判断授权，不在请求开始刷新；FlyBest 适配器仅在通过 preflight、单间、MyTour helper 可用后才 `resolveActiveOAuthToken`。MyTour 被停用时 FlyBest 返回 needs_input，不绕过调用。测试断言未选中 FlyBest 时 oauth client 零调用。

### 1.9 OAuth（P1）

- token/state 表增加 `auth_version`；`auth_start` 读取当前 epoch 并记录 expected = current+1。
- `saveAuthorizedOAuthToken` 以 `auth_version = expected - 1` 条件更新，首次并发插入唯一冲突视为 stale；旧回调不能覆盖新授权。
- `invalidateStoredOAuthToken` 以 CAS 递增版本、清空 token 列、删除该渠道所有 pending state；即使 state 删除失败，旧版本也过不了 CAS。
- `resolveActiveOAuthToken` 刷新落库以 `auth_version` 与旧 `access_token` 双条件 CAS；刷新期间解除或重新授权则旧刷新结果丢弃、返回空 token。
- request-level 测试通过真实 admin handler + OAuth handler 覆盖：成功回调、重复/过期回调、管理员降权、先发起后解除、state 残留的旧回调、两次并发发起后旧回调、token endpoint 带 secret 的 error_description、解除期间 refresh。保留 PKCE S256、动态公共客户端注册、回调复核 approved 管理员、令牌表隔离。
- OAuth token 列仍为服务端专用表存储（依赖 RLS 无客户端策略 + Supabase 数据库权限/静态加密）；没有额外应用层 KMS，这是延续的取舍，需复审确认。

### 1.10 只读与 P2

- 没有新增任何写操作/预订/锁价/支付/取消/订单/财务调用；工具白名单仍是只读搜索/详情/价格。AI 录单仍走既有“明确发起 + 草稿 + 人工保存”流程。
- 全部渠道停用时 AI 工具按请求动态过滤（`resolveTravelAvailability` + `availableChatTools`），不会把无效工具交给模型。
- 房型关键词过滤在比较层截断到 8 条之前执行（适配器不再先 slice 再过滤）；旧 RollingGo 摘要本来就在分组前按 server keyword 过滤。
- 管理页四状态独立显示（已配置/测试结果/启用/默认参与），测试可能收费提示；浏览器断言读取的是实际渲染文本与交互结果。
- 管理端和 OAuth 回调均为 request-level 行为测试，不再只靠源码字符串断言。

## 2. 主要文件与提交位置

| 文件 | 返工内容 |
|---|---|
| `supabase/functions/ai-accounting/travel-pricing.ts` | 新增唯一按渠道定价规则、总价/均价工具 |
| `.../travel-errors.ts` | 新增安全错误模型与安全诊断码 |
| `.../travel-comparison.ts` | 重建内部/对客/客户报价，兼容组重写，沙盒、身份、开关、动态选择、遥测安全 |
| `.../travel-adapter-common.ts` | 错误脱敏、酒店类型匹配、`decideHotelMatch`、Offer 价格/佣金/权益字段 |
| `.../mcp-http-client.ts` | 移除错误正文/JSON-RPC 文本外发 |
| `.../rollinggo-provider.ts` | 移除供应商 message/warning 原样外发 |
| `.../travel-keyless-providers.ts` | 校验人数/儿童/间夜、移除先截断、公开总价回退标记、安全错误 |
| `.../travel-keyed-providers.ts` | LiteAPI 身份/佣金/税费/净价、FlyBest 佣金/权益过滤、Directrate/Ctrip 错误与校验 |
| `.../travel-channels.ts` | 默认启用/默认参与/测试可能收费目录字段 |
| `.../travel-channel-settings.ts` | 计费渠道无偏好默认关闭、遥测安全码 |
| `.../travel-channel-token-store.ts` | OAuth auth_version CAS、解除授权清空、刷新 CAS |
| `.../travel-channel-oauth.ts` | OAuth 错误描述不外发 |
| `.../travel-channel-probe.ts` | 探测错误安全码、新目录字段兼容 |
| `supabase/functions/admin-travel-channels/handler.ts` + `index.ts` | 请求处理器抽出、权限/授权/版本 CAS、测试/保存/解除；入口只注入依赖 |
| `supabase/functions/travel-channel-oauth/handler.ts` + `index.ts` | 请求处理器抽出、state/版本、安全错误页；入口只注入依赖 |
| `supabase/functions/ai-accounting/index.ts` | 动态工具可用性、prompt 对客规则分离、权限严格、旧工具客户字段、客户总价、工具记录摘要、摘要跳过 |
| `supabase/migrations/20261231100000_travel_channel_management.sql` | false 默认、auth_version、历史脱敏函数/触发器、旧数据重写、摘要清理 |
| `public/app.js` | 客户历史不进模型/摘要、客户内部比较表隐藏、服务端锁定对客总价、换账号兼容 |
| `public/travel-channels.js` | 四状态、测试费用确认、内部报价按钮、对客隔离渲染、佣金/净价/权益口径 |
| 测试 | 新增 3 个返工行为测试 + fake supabase；更新原 53 项与浏览器脚本以匹配新语义 |

## 3. 验证记录（最终日志均在仓库外）

### 3.1 已通过（本地模拟/真实 handler/浏览器）

- Node 单测：**56/56 通过，0 失败，0 跳过**。日志：`E:\hotelmanage-round7-evidence\rework-final-unit.log`。
  - 新增：`round7-rework-permission-oauth-regression.mjs`、`round7-rework-pricing-isolation-regression.mjs`、`round7-rework-security-regression.mjs`。
  - 既有 53 项全部更新并通过，包括 Round 6 控制模型真实 AI handler（增加凭据回显安全场景）、Travel customer pricing、provider、rate summary、state、Round 5/6 回归。
- SQL（PGlite 隔离库，四组全部通过）：`rework-final-check-reconcile-sql.log`、`rework-final-check-round2-sql.log`、`rework-final-check-round3-audit-sql.log`、`rework-final-check-round7-channel-sql.log`。
- 原有全量浏览器 E2E（Edge + mock Supabase + fake clock）：**通过**。日志：`rework-final-browser-existing.log`。
- 第七轮专用浏览器检查：**通过**，覆盖 11 渠道、四状态、Secret 名称弹窗、保存/测试/授权跳转、测试费用确认、桌面/390px 无溢出、内部客户报价按钮、对客卡片隐藏佣金/内部字段。日志：`rework-final-browser-round7.log`。
- TypeScript：`tsc -p tsconfig.round6.json`、`tsc -p tsconfig.round7.json` 均通过。日志：`rework-final-typecheck-round6.log`、`rework-final-typecheck-round7.log`。
- Edge 入口/处理器：Deno shim 严格 `tsc -p typecheck-edge/tsconfig.json` 通过；四个 Edge TS 文件 `typescript.transpileModule` 语法检查通过。日志：`rework-final-typecheck-edge.log`。**没有在真实 Deno/Supabase 运行时启动或部署。**
- `git diff --check`：通过（提交前与提交后均检查）。

### 3.2 真实免 Key 只读联调

- 返工后最终一次真实只读调用全部成功（无凭据、无 Cookie、无预订/支付）：
  - Trivago 酒店：2 个报价；
  - Skiplagged 酒店：16 个房型报价（数字 ID → 详情路径）；Skiplagged 机票：3 个行程；
  - Kiwi 机票：3 个结果；
  - Viator 活动：3 个结果；
  - MyTour：1 个身份匹配。
- 重试中曾遇到公共 MCP 的 429 限流，随后重试成功；安全提示没有泄露供应商正文。证据：`E:\hotelmanage-round7-evidence\rework-live-adapter-check.json`、`rework-live-adapter-check.log`、`rework-live-check.mjs`。
- Trivago 多间口径真实核对：2 间时 `price_per_night`/`price_per_stay` 均相对 1 间翻倍，确认返回价覆盖全部房间；缺总价回退 nightly × nights 不乘 rooms 正确。

### 3.3 尚未验证（不得以模拟通过代替）

- **未部署，未在生产 Supabase 执行迁移，未在真实 Edge Function 运行时执行管理接口/回调。**
- **LiteAPI、Directrate、携程问道未真实密钥调用。** 真实返回的佣金字段名/币种/税费/计费单位、Directrate credits 行为、Ctrip token 额度都需部署后测试账号核对。
- **FlyBest 真实 OAuth 完整链路未完成**；真实佣金字段和首次 rate 返回结构未实测。当前只接受结构化 amount/currency 字段，不能确认真实供应商返回包含这些字段；若真实字段不同，不会猜测或套用比例，会显示“佣金未提供”。
- **Trip Deals 官方工具仍为空**，只做真实握手/重新检测。
- **真实模型调用新工具完整对话未验证**；没有使用真实 AI_API_KEY 跑模型工具选择。Node 控制模型测试验证了旧工具路径与错误脱敏，新工具 schema/路由只有本地单测和静态检查。
- 供应商价格单位/计费/含税与取消截止的真实一致性尚未全部验证；Trivago 税费口径仍未知，Skiplagged 换算为近似值，FlyBest 真实权益含税口径未知。
- OAuth token 表在 SQL 层为明文列值（依赖数据库隔离与静态加密），这是设计取舍；真实并发授权/刷新只做了 PGlite/Node 模拟。
- PGlite 与生产 Supabase Postgres/RLS/触发器在并发和权限上可能存在差异。

## 4. 复审重点问题

1. **P0 隔离**：`assistant_messages_redact_internal_travel` 和 `assistant_tool_calls_redact_travel` 是否覆盖所有旅行入口；customer 结果是否还有未白名单字段；`assistantModelContext` 排除旅行历史是否与产品预期一致。
2. **P0 错误**：是否还有任何供应商/探测/OAuth 路径把 body/description 传给浏览器、模型、工具记录、审计、遥测或历史；`sanitizeAdminErrorMessage` 仅用于 DB 错误是否还有风险。
3. **P0 沙盒**：是否有沙盒 Key 或 payload 标记被绕过；`allowSandboxTest` 是否只可能由内部管理员测试入口使用（目前只由直接服务调用/测试使用，UI/AI 不暴露）。
4. **P1 价格**：LiteAPI 佣金/币种/净价、FlyBest 佣金/权益、Trivago/Skiplagged 总价回退、RollingGo customer_total_price 是否与真实供应商返回一致；价格精度/总价尾差规则是否符合业务。
5. **P1 权限**：员工/普通用户请求级边界、`settings.manage` 非管理员、未批准账号、历史降权、切换账号缓存；客户报价是否只走服务端价格。
6. **P1 开关/OAuth**：计费渠道缺偏好默认 off 是否覆盖全部入口（旧四工具、新三工具、all、点名、helper）；OAuth 版本 CAS 与解除授权是否有竞态；测试/遥测是否仍可能隐式开通。
7. **P1 可比组**：条件键是否足够严格、是否漏掉日期/人数/权益/退款期限/扣款条件；缺真实字段时是否如实并列展示。
8. **P2/测试**：管理页四状态、工具动态隐藏、房型过滤先于截断；新增测试是否足以支持这些结论，哪些必须部署后补真实联调。
9. **兼容**：旧客户报价流程中，内部原价方案现在锁定服务端对客总价；普通用户视图不再显示旧内部比较表。测试已按此更新，请确认符合返工单对普通用户“查看对客结果、无内部跳转”的解释。
10. **OAuth 令牌安全**：列值明文存储是否可接受，还是上线前必须加密/KMS。

## 5. 复跑命令与证据

在仓库根目录执行：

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
git diff --check
```

最终证据（仓库外）：

- `E:\hotelmanage-round7-evidence\rework-final-unit.log`
- `E:\hotelmanage-round7-evidence\rework-final-check-*.log`（四组 SQL）
- `E:\hotelmanage-round7-evidence\rework-final-typecheck-*.log`
- `E:\hotelmanage-round7-evidence\rework-final-browser-existing.log`
- `E:\hotelmanage-round7-evidence\rework-final-browser-round7.log`
- `E:\hotelmanage-round7-evidence\rework-live-adapter-check.json`
- `E:\hotelmanage-round7-evidence\screenshots\channel-manager-desktop.png`
- `E:\hotelmanage-round7-evidence\screenshots\channel-manager-mobile.png`
- `E:\hotelmanage-round7-evidence\screenshots\channel-comparison-desktop.png`
- `E:\hotelmanage-round7-evidence\screenshots\channel-comparison-mobile.png`

返工前旧日志（`final-*`、旧 `browser-*-final2.log`、旧 `round7-review.patch`）仅作历史保留，不代表本轮验收。仓库当前不包含任何真实密钥或客户数据；所有测试值均为合成。

## 6. 上线依赖（等待复审通过后由管理员执行，本代理未执行）

1. 备份后执行迁移 `supabase/migrations/20261231100000_travel_channel_management.sql`（含 `enabled/is_default` 默认修正、OAuth 版本列、历史脱敏 UPDATE/触发器）。该迁移是分支内未部署的新迁移，若环境曾执行过旧草稿请先核对列/默认值。
2. 重新部署 `ai-accounting`。
3. 部署 `admin-travel-channels`（保持 JWT 校验）。
4. 部署 `travel-channel-oauth --no-verify-jwt`。
5. 管理员进入“设置 → AI 渠道管理”逐一核对四状态；FlyBest 完成真实 OAuth；显式启用/设置默认参与后再开放普通查询。
6. 上线前核对持有 `travel.raw_price` 的账号名单（会看到佣金）；不要给员工授予 admin。

费用风险已按返工单收紧：LiteAPI、Directrate、携程问道、FlyBest 缺管理员偏好时默认关闭且不参与默认比价；测试/遥测不隐式开通；全局/管理员停用优先。旧 RollingGo 若已配置仍按既有行为默认参与，管理员可停用。Ctrip 连接测试会发真实只读问题，页面与 API 已有 `testMayCharge` 提示。
