# 第七轮：Muse 旅行渠道接入奢隐系统

更新时间：2026-12-31（Asia/Shanghai），**按 `docs/round7-rework-01.md` 完成第一次返工后更新**。此前交接单与接入说明里关于“统一 7% 加价”“计费渠道默认启用”的描述已失效，以本文件为准。

## 1. 这一轮实际完成了什么

不是只把渠道状态换成文字，而是完成了服务端只读适配器、管理员渠道管理、真实连接测试、OAuth 授权入口、运行时选路、统一多源返回结构，并按返工单重建了角色权限、渠道定价、对客隔离和历史记录边界。

- 渠道目录：`supabase/functions/ai-accounting/travel-channels.ts`，11 个渠道的用途、认证方式、官方入口、Secret 名称、能力、阻塞原因、是否免费/可能计费、是否默认启用/默认参与。
- 真实探测：`travel-channel-probe.ts` 通过真实 MCP `initialize` + `tools/list` 检查免 Key 和 Key 渠道；积分渠道额外读取免费的 `usage` 工具；携程问道执行一次最小只读查询；Trip Deals 会真实读取工具列表。所有供应商错误正文、嵌套错误字段和 OAuth error_description 都不转发，只给安全提示和安全错误码。
- 统一服务端适配：
  - 免 Key：Trivago、Skiplagged（酒店与机票）、Kiwi、Viator、SVAMI/MyTour（只解析酒店身份，不报价）。
  - Keyed：LiteAPI/Nuitée、Directrate、携程问道。
  - OAuth：FlyBest；OAuth 2.1 + PKCE 动态注册、授权回调、令牌刷新和只读权益价工具。
  - Trip Deals：真实握手成功但工具列表为空，明确显示服务暂停，不伪造价格。
- 唯一只读查询入口：`travel-comparison.ts` 的 `runTravelHotelComparison`、`runTravelFlightComparison`、`runTravelActivityComparison`。内部视图、普通用户视图、员工/管理员的客户报价都在这一个服务里由同一批渠道数据产生。
- AI 工具：`compare_travel_hotels`、`search_travel_flights`、`search_travel_activities`；旧单渠道工具 `search_travel_hotels`、`get_travel_hotel_tags`、`get_travel_hotel_info`、`get_travel_hotel_rates` 仍保留。
- 管理员接口：`supabase/functions/admin-travel-channels`（请求处理器在 `handler.ts`，Edge 入口只负责注入依赖）；OAuth 回调在 `supabase/functions/travel-channel-oauth/handler.ts`，两者都有 Node 请求级行为测试。
- 数据表：`supabase/migrations/20261231100000_travel_channel_management.sql`，包含管理员偏好、OAuth 版本、查询遥测和历史脱敏触发器。

## 2. 谁看到什么

| 能力 | 管理员 | 员工（approved 非管理员 + `travel.raw_price`） | 普通用户（其他 approved） |
| --- | --- | --- | --- |
| 查询已启用渠道、采购价、佣金、供应商、内部估值 | 可以 | 同管理员 | 仅允许的对客内容 |
| 内部比价、已有渠道预订跳转、生成客户报价 | 可以 | 同管理员 | 查看对客结果，无内部跳转 |
| 渠道配置、探测、启停、授权/解除授权 | 可以 | 禁止 | 禁止 |
| 账号权限管理 | 可以 | 禁止 | 禁止 |

- 沿用现有权限实现：`profiles.role='admin' AND account_status='approved'` 才是管理员；`has_feature('travel.raw_price')` 才进入内部视图；未批准账号拒绝；权限 RPC 读取失败直接 503，不返回内部数据。没有给员工授予 admin，也没有批量修改账号。
- 客户报价不读取内部原价：员工/管理员的旧单渠道报价由服务端返回的 `customer_total_price` 锁定，新多源报价由内部结果里的 `customer_quotes` 提供。**手动修改对客总价只保留在旧的 customer_reference 流程；内部原价方案上的修改会被忽略。**
- 旧单渠道的客户视图不再渲染“（内部）”比较表、佣金列和生成客户报价按钮；普通用户只看到对客房型卡片。
- AI 历史里的旅行消息不再回灌给模型（`assistantModelContext` 统一排除 `travel_results`，并清空该对话的滚动摘要），避免后续摘要记住原价或佣金。
- 历史回放：服务端迁移和触发器会重写旧的/internal 旅行历史；不是靠 CSS 隐藏。降权后旧原价/佣金内容已被替换为“请按当前权限重新查询”的占位。
- 切换账号继续使用第六轮的账号隔离与缓存清理；旅行比较选择按 `account_id + conversation_id` 区分。

**上线前提醒**：`travel.raw_price` 现在会让持有者看到 FlyBest/LiteAPI 佣金字段，请先核对现有持有人名单，不要批量授权。

## 3. 按产品/渠道定价（服务端唯一规则）

| 产品/渠道 | 管理员和员工内部看到 | 普通用户/对外报价 | 规则 |
| --- | --- | --- | --- |
| Trivago、Skiplagged 酒店 | 公开价 1,000 | 1,000 | 零加价 |
| FlyBest 酒店 | 房价 3,000、权益、取消条款，另列供应商返回的佣金 300 | 房价 3,000、权益、取消条款 | 零加价、不减佣；对客不显示佣金、比例或倒推净价 |
| 所有机票（Kiwi、Skiplagged） | 公开价 1,000 | 1,000 | 零加价，按产品优先 |
| RollingGo 酒店 | 渠道参考价 1,000 | 1,070 | 沿用原价 +7% |
| LiteAPI 酒店 | 含佣总价 1,100、佣金 100、估算净价 1,000 | 1,070 | 可信净价 +7%，只扣佣一次 |
| Directrate | 积分、现金补差及明确标记的内部估值 | 不展示、不为对客结果调用 | 沿用 |
| 携程问道 | 标明来源的原始参考摘要 | 不展示原文、不为对客结果调用 | 沿用 |
| Viator 活动 | 公开价 1,000 | 1,070 | 暂沿用 7% |
| MyTour / Trip Deals | 前者只辅助识别，后者仅探测 | 不生成报价 | 沿用 |

- 实现位置：`travel-pricing.ts` 的渠道规则；`travel-comparison.ts` 的 `buildInternalHotelOffer` / `buildCustomerHotelOffer` / `customerHotelTotal` 等函数。
- 总价是权威值：`stayMoneyViews` 先确定全程总价，再反算“全部房间每晚”和“每间每晚”；尾差留在总价。2 间 × 3 晚 × 1,000 = 6,000；供应商已经返回总价时不再乘间夜数。
- LiteAPI 只有在含佣总价、佣金金额、佣金币种、扣佣依据都可信且币种一致时才计算净价；任何一项缺失/冲突时内部显示“未推算净价/待核”，对客为空或“待核价”，不猜 1070。
- FlyBest 佣金只接受结构化数字/对象字段（如 `commission.amount/currency`）；自然语言“佣金约 10%”不解析。缺失时 `commission_known=false`，内部显示“佣金未提供”；明确返回 0 才显示 0。权益和取消说明会过滤含佣金/成本字样的内容，且佣金不拼入权益或备注。
- Directrate/Ctrip 不会为对客结果被调用；对客查询在创建适配器任务前就过滤掉它们和 MyTour/Trip Deals。未知新渠道默认不对客输出。

## 4. 安全与对客隔离（P0）

### 4.1 错误信息与凭据

- 新增 `travel-errors.ts`：`TravelProviderError` 只有安全错误码与固定中文提示。MCP 客户端、适配器、探测、OAuth 换码都只抛出/返回安全提示。
- `mcp-http-client.ts` 不再把 HTTP 响应正文、JSON-RPC `error.message` 或解析失败文本放进 `Error.message`。
- `travel-adapter-common.ts` 的 `extractMcpJson` / `assertBusinessSuccess` 不再拼接供应商 `message/error/description`。
- OAuth 的 `error_description` 不再进入令牌错误、管理接口或回调页面；`oauthError` 参数也只显示固定提示。
- 查询遥测只保存安全错误码（`safeObservationMessage` 白名单），不保存供应商文本。
- 审计 details 不写凭证；管理 API 只返回合并后的渠道视图，不返回令牌。
- 工具调用记录 `assistant_tool_calls` 只保存分页所需的最小摘要（查询条件、next_page_token、状态），并清空 `error_message`；数据库触发器还会再次强制。

### 4.2 对客视图按允许字段重建

- `buildCustomerHotelOffer` 只复制允许字段：价格、币种、税口径、房型、床型、餐食、取消政策、退款截止、权益、库存、需确认状态、对客参考说明等。不会复制内部渠道 ID、供应商联系人、成本、佣金、净价拆分、积分、利润、估值、沙盒标记、预订链接、原始摘要或备注。
- 对客结果的 `rows` 删除 `channel_id`、`latency_ms`、`error_code`；`query` 删除 `channels_mode` / `requested_channels`；不返回 `customer_quotes`。
- 普通用户视图不调用 Directrate/Ctrip；不显示积分估值、携程原文、LiteAPI 佣金推导、FlyBest 佣金。
- 多源卡片渲染器在 `result.customer_pricing===true` 时隐藏内部佣金列、内部对比按钮和客户报价入口；管理员/员工内部卡片才显示渠道定价口径和客户报价按钮。

### 4.3 沙盒

- LiteAPI 只要 payload 的 `sandbox`/`isSandbox` 或 Key 以 `sand_` 开头任一命中，就标记 `isSandbox=true`。
- 日常内部查询、客户视图、客户报价都不会返回沙盒报价；对应行显示不可用并说明测试凭据不可用于日常查询。内部和客户结果都不会出现 429.01、24.27、404.74 或 433.07。
- 只有显式管理员测试开关（`allowSandboxTest:true`，非客户视图）才返回沙盒价，并带 `is_sandbox=true` 与明确测试提示；沙盒永不进入客户报价或可比组。

## 5. 酒店匹配、人数与金额（P1）

- `hotelNameMatchScore` 不再删除“酒店/饭店/度假村/府邸”等语义词，并加入物业类型冲突判断：`广州瑰丽府邸` 与 `广州瑰丽酒店` 不匹配。
- `decideHotelMatch` 用于 LiteAPI 等身份查询：即使只返回一家也校验名称与城市；多个相近候选而无法唯一确定时返回 needs_input 人工确认，不自动选第一；优先使用调用方提供的已确认 `providerHotelId` 提示。
- 人数/年龄/间数/晚数在入口严格校验；超出单渠道能力时返回 needs_input 提示，不静默 clamp。儿童必须提供与人数一致的年龄数组。
- Trivago/Skiplagged 酒店价格保留供应商总价优先；供应商没有总价时按渠道既定的夜间价回退，并标记 `total_is_estimate`。Skiplagged 仅搜索页起价没有总价时不给客户生成总价。
- 税费字段缺失或只有部分房间有 `taxesAndFees` 时，LiteAPI 的 `taxIncluded` 为 null，不判作含税。
- 可比组要求同酒店、日期、入住人数/间数、币种、价格口径、房型、床型、早餐份数（无早/单早/双早/未知不混组）、税费、权益、退款截止时间、扣款/取消条件全部明确且一致；库存未确认、is_on_request 非明确 false、沙盒、积分/自然语言估值不进组；至少两个不同渠道；排序以总价为准。内部不同价格口径（渠道参考价/公开价/净价/权益价）不混排为同一最低价。
- 其他渠道缺少床型/餐食/税费/取消截止等真实字段时并列展示并说明缺项，不伪造字段或承诺最低。

## 6. 开关、费用与工具门控（P1）

- 保存密钥、测试连接、启用渠道、默认参与比价是四个独立状态；管理页分别显示“已配置 / 测试结果 / 启用 / 默认参与”。
- 新迁移把 `enabled`、`is_default` 的 SQL 默认改为 false；测试/遥测 upsert 只写元数据，不隐式开通。
- 缺偏好时的服务端回退：
  - 免 Key 免费渠道（Trivago、Skiplagged、Kiwi、Viator、MyTour）仍可按目录默认启用/参与。
  - 计费或计费不明的 LiteAPI、Directrate、携程问道、FlyBest 默认关闭且不默认参与，必须有管理员显式偏好。
  - RollingGo 保留既有配置（配置了只读 Key 时默认启用/参与），管理员可停用。
- 配置读取失败（迁移未应用、数据库读取错误、缺少 service role）时，AI 请求不自动调用任何渠道；无管理员偏好时不会恢复已停用渠道；工具列表动态隐藏。
- 全局 `TRAVEL_SEARCH_ENABLED=false`、管理员停用都优先于用户点名、`["all"]` 和旧版四个酒店工具；对应请求不会发出外呼（测试断言外呼次数为 0）。
- 仅在渠道被选中且通过启用/可用预检后，FlyBest 适配器才会刷新 OAuth；同样，MyTour 被管理员停用时不调用它来解析 FlyBest 身份。
- 携程问道的连接测试会发一次真实只读问题，页面和接口返回 `testMayCharge=true`，点击前必须确认可能计入供应商额度/费用。
- 全部渠道停用（或只剩对客不合格渠道）时，AI 工具按请求动态过滤，不把无效工具交给模型。

## 7. OAuth 版本与原子性（P1）

- `travel_channel_oauth_tokens` 与 `travel_channel_oauth_states` 都增加 `auth_version`。
- 发起授权时记录 `current token auth_version + 1`；回调换码成功后只有 `auth_version = expected - 1` 才允许更新，否则视作旧回调；首次插入遇到并发唯一冲突也视作旧回调。
- 解除授权会原子地递增授权版本、清空访问/刷新令牌并删除待回调 state；即使 state 删除有竞态，旧回调的版本 CAS 也会失败。
- 刷新令牌只在当前 `auth_version` 和旧 `access_token` 都匹配时落库；刷新期间解除授权或重新授权时，旧刷新结果被丢弃。
- 保留一次性 state、PKCE S256、动态公共客户端注册、回调前复核发起管理员仍为 approved、令牌表无客户端策略且对 anon/authenticated 撤销权限。

## 8. 权限与只读

- 管理接口对管理员、员工（含只有 `settings.manage` 的非管理员模拟）、普通用户、未批准管理员、未批准普通用户分别做请求级测试；非管理员全部 403，profile 读取失败 503，缺少 Bearer 401。
- 员工/普通用户不能保存渠道、测试、启停或读取 OAuth 令牌；令牌表没有客户端 SELECT 权限。
- 旅行工具只调用只读搜索/详情/价格工具，不锁价、不预订、不占位、不支付、不取消、不写订单/财务；已有第六轮“明确发起并确认”的录单流程不变。

## 9. 验证结果

### 9.1 本地模拟（全部通过）

- Node 单测：`56/56`，零跳过。
  - 新增 `tests/round7-rework-permission-oauth-regression.mjs`：管理员/员工/普通用户/未批准账号的真实请求处理器、管理接口 403/503、连接测试不隐式启用、OAuth state 单次/过期/管理员降权/解除后旧回调/重授权后旧回调/刷新期间解除授权。
  - 新增 `tests/round7-rework-pricing-isolation-regression.mjs`：每个渠道的定价断言、2 间×3 晚×1000=6000、总价权威与尾差、LiteAPI 佣金/净价、FlyBest 佣金/权益过滤、酒店身份错店/歧义、对客字段白名单、沙盒隔离。
  - 新增 `tests/round7-rework-security-regression.mjs`：HTTP/JSON-RPC/工具/嵌套业务/OAuth 错误中的测试凭据不落入结果、模型输入、工具记录、审计或遥测；全局/管理员停用与配置读取失败时外呼为 0。
  - 既有 53 项全部更新并通过。
- SQL 行为（PGlite 隔离数据库）：四组脚本全部通过；验证 `enabled/is_default` 默认 false、OAuth 版本列、RLS/令牌权限、旧旅行消息/工具记录重写、新内部记录脱敏、customer-safe 记录保留、对话摘要清理。
- 浏览器（Edge headless）：
  - 第七轮专用脚本通过：11 渠道、四种独立状态、Secret 名称弹窗、保存/测试/授权跳转、测试可能收费的确认、桌面/390px 无溢出、三类多源卡片；新增内部客户报价按钮与对客卡片隐藏内部字段/佣金/报价按钮断言。
  - 原有全量浏览器 E2E 通过：旧单渠道卡片、客户报价白名单/复制/导出/图片/草稿、订单保存、批量导入、账号切换、AI 草稿与拒绝对象保护。
- `tsc -p tsconfig.round6.json`、`tsc -p tsconfig.round7.json` 均通过。
- Edge 入口（`admin-travel-channels/index.ts`、`travel-channel-oauth/index.ts`）使用 Deno shim 严格类型检查通过；入口语法检查通过。**入口本身没有在真实 Deno/Supabase 运行时执行**；request-level 测试是 Node 直接调用 `handler.ts`。
- `git diff --check` 通过。

### 9.2 真实只读联调

- 返工后再次执行免 Key 公共只读查询（合成日期/人数，无凭据、无预订/支付）：Trivago、Skiplagged 酒店、Skiplagged 机票、Kiwi、Viator、MyTour 最终一次全部成功（Trivago 2 个报价、Skiplagged 酒店 16 个、Skiplagged 机票 3 个、Kiwi 3 个、Viator 3 个、MyTour 1 个身份匹配）。重试过程中曾遇到公共 MCP 的 429 限流，随后重试成功；安全错误提示没有泄露供应商文本。结果保存在仓库外 `E:\hotelmanage-round7-evidence\rework-live-adapter-check.json` 与 `.log`；脚本为同目录 `rework-live-check.mjs`。
- 额外用公开 Trivago 接口核对多间口径（2027-03-15→17，Rosewood Guangzhou，2 间）：`price_per_night` 从 1 间的 29,879 变为 2 间的 59,758，`price_per_stay` 从 59,758 变为 119,516，证明返回的夜间价/总价覆盖全部房间；因此 Trivago 缺少总价时用 `nightly × nights`（不再乘 rooms）是正确回退，展示的“每间每晚”由总价反算。Skiplagged 详情同时存在 `pricePerNightInDollars` 与 `totalPriceInDollars` 时优先使用供应商总价，只有夜间价时以 `nightly × nights` 回退；搜索页只有起价时不给总价。
- 返工前曾成功的免 Key 查询仍保留旧证据：Trivago、Skiplagged 酒店/详情、Skiplagged 机票、Kiwi、Viator、MyTour。

### 9.3 尚未验证（必须如实告知上线负责人）

- **未部署，未在生产 Supabase 执行迁移，未在真实 Edge Function 运行时执行管理接口/回调。**
- **LiteAPI、Directrate、携程问道未做真实密钥调用。** 金额、身份、错误隔离均由模拟响应验证；真实套餐结构、佣金字段和计费单位仍需部署后用测试账号核对。
- **FlyBest OAuth 完整真实授权未完成。** PKCE/注册/换码/版本原子性由模拟请求测试；真实 FlyBest 返回的佣金字段名、币种、比例/基数结构尚未真实观察，当前只按结构化试探字段解析，不能把模拟字段当成供应商已确认字段。
- **FlyBest 首次真实 rate 返回结构**仍需人工核对；仅无结构文本时返回 reference_text，内部可见、对客不转发。
- **Trip Deals 官方工具列表仍为空**，只验证真实握手和“重新检测”。
- **真实模型调用新工具的完整对话未验证**；新工具 schema、路由、prompt 和真实 AI handler 的旧工具路径由单测/Node 控制模型测试覆盖，没有使用真实 `AI_API_KEY` 跑模型工具选择。
- 生产供应商价格单位/计费（LiteAPI 含佣报价、Directrate credits、问道额度、FlyBest 权益价含税与取消截止）需要部署后实测确认。
- PGlite 与生产 Supabase Postgres/RLS/触发器在并发和权限细节上可能仍有差异。
- 供应商实际返回的 OAuth client/refresh token 可能轮换；代码按版本 CAS 处理，但没有真实并发授权演练。

## 10. 上线步骤（审核后执行，当前未执行）

1. 执行迁移 `supabase/migrations/20261231100000_travel_channel_management.sql`。该迁移包含历史脱敏 UPDATE，执行前建议按现有流程备份。
2. 重新部署 `ai-accounting`。
3. 部署 `admin-travel-channels`（保持 JWT 校验）。
4. 部署 `travel-channel-oauth --no-verify-jwt`（公开回调）。
5. 管理员登录 → 设置 → AI 渠道管理：
   - 核对每个渠道的“已配置 / 测试结果 / 启用 / 默认参与”；
   - 逐个测试时注意 Ctrip 等可能计费的提示；
   - FlyBest 点“登录授权”，完成邮箱验证后刷新并测试；
   - 明确启用并设置默认参与后再开始普通 AI 查询。**计费渠道未设置偏好时默认关闭，不会自动消耗额度。**
6. 核对哪些账号持有 `travel.raw_price`（现在会看到佣金），不要给员工授予 admin。

相关环境开关仍为：`TRAVEL_PROVIDER=rollinggo`、`ROLLINGGO_API_KEY`、`TRAVEL_SEARCH_ENABLED=false`（全局总关闭）、`TRAVEL_CHANNEL_<ID>_ENABLED=false`（单渠道环境关闭）、`LITEAPI_API_KEY`、`DIRECTRATE_API_KEY`、`CTRIP_WENDAO_TOKEN`、`TRAVEL_FLYBEST_CALLBACK_URL`（可选自定义 HTTPS 回调）。Secret 值只在 Supabase 后台配置，不进入前端、Git 或聊天。

## 11. 可复跑命令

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

本地证据目录（仓库外，不在提交内）：`E:\hotelmanage-round7-evidence\`。本轮最终日志名见审核交接单；旧 `final-*.log`、旧 patch 与旧截图属于返工前版本，不代表返工验收。

## 12. 仍保留的限制与设计取舍

- 含“内部”旅行查询的历史结果不再持久化可回放原文；内部用户重开会话会看到隐藏提示，需要按当前权限重新查询。customer-safe 结果可以保留并回放。
- 普通用户不显示旧单渠道内部比较表，因此不能从旧单渠道卡片发起员工客户报价；新多源卡片由服务端 `customer_quotes` 提供报价入口。
- MyTour 被停用时，FlyBest 不会绕过它去解析酒店身份，会返回 needs_input；管理员需要同时保持 helper 可用。
- OAuth 令牌仍保存在服务端专用表，列值依赖 Supabase 数据库权限、RLS（无客户端策略）和静态加密；没有额外 KMS/Vault 应用层加密，这是本轮沿用既有取舍，需上线安全评审确认。
- FlyBest 佣金实际字段需真实授权后核对；当前解析器只接受结构化字段，不会套用其他渠道比例或从自然语言猜。
- Directrate 积分仍仅内部参考，不进入对客报价和最低价组；Ctrip 问道原文仅内部可见。
- 真实模型调用新工具、真实付费渠道金额、真实 OAuth 和供应商计费单位尚未验证，不以本地模拟通过代替真实验收。
