# 第八轮 DS 服务端复审交接

更新时间：2026-12-31（Asia/Shanghai）。
分支：`round8-pricing`（其提交已通过 `round8-integration` 合入 `main` 并推送；**2027-01-01 已部署生产 `ai-accounting`（当前 v73）与 `admin-travel-channels` v12，并应用增量迁移**）。

> **2027-01-01 最新变更**：`ai-accounting` 当前为 **v74**；酒店查价卡片视图已由按渠道价格表替换，提交 `d11494c`。积分基准更新为万豪 410、凯悦 1,000、洲际 330、希尔顿 250 CNY/万分。完整 UI/积分实现与回归见[价格表 UI 交接](round8-price-table-ui-handoff.md)；本文件下面的审核记录保持当时历史。

> 集成后补充：本文件记录 `round8-pricing` 服务端交付（最后提交 `c662ed4`）。该分支已与 `round8-ui@418dabb` 合并到 `round8-integration`，并经负责人授权合入 `main` 推送前端网站；联合验证与 UI 侧协议适配见[集成交接](round8-integration-handoff.md)。本文件中的“`public/` 零改动”是本服务端分支的事实；集成分支/main 的 `public/` 包含 UI 分支改动；2027-01-01 已部署生产函数并应用增量迁移；随后按真实测试反馈升级 `ai-accounting` 至 v73、`admin-travel-channels` 至 v12。FlyBest 已按负责人提供的 MUSE 四步流程重写并忽略顾问佣金；**LiteAPI / Nuitée 与 Skiplagged 已按负责人要求整体移除**（适配器、渠道目录、调度、模型工具、前端映射、生产渠道行和 LITEAPI_API_KEY secret 均已清理），详见集成交接 10.4/10.5。

> **给下次醒来的 GPT/Codex 的快速提示**
> 1. DS 已完成一次独立分身自审并修复确认的问题：先看[分身自审记录](round8-self-review.md)，再看本文件的验收对照和第 6 节残留限制；修复提交是 `e07b9e5`。
> 2. 分支关系：服务端/协议改动原在 `round8-pricing`，UI 在 `round8-ui@418dabb`（已推送）；两者已合入 `round8-integration`，并由负责人授权合入 `main` + 推送前端网站。`main` 的 `public/` 包含 UI 改动；2027-01-01 已部署生产 `ai-accounting`（当前 v73）与 `admin-travel-channels` v12 并应用迁移。根据负责人真实测试反馈，先后修复了渠道保存栏不易发现、重复酒店资料导致匹配失败、中文酒店名无法匹配境外渠道英文名、渠道显示名不符合 MD、FlyBest 文字早餐被筛掉（含英文 “for up to two”）、内部 AI 摘要混用对客加价报价等问题；按负责人“付费不是阻塞项、实现目标优先”的指示，内部查询不再要求预存酒店资格/积分代码，Directrate 自动解析酒店代码。FlyBest 现已按负责人提供的 MUSE 流程重写：SVAMI/MyTour `find_hotel` 查号（重试、多名称形式、0.9 门槛）→ FlyBest `sabre_hotel_rates_coded` 直达 → 逐条解析权益价/公开价/餐食/取消/床型/税费/佣金；不再用城市搜索 `sabre_hotel_search`，FlyBest 返回的顾问佣金字段也一律忽略。生产 `flybest`、`directrate` 为 `preference_configured=true, enabled=true, is_default=true`；广州瑰丽权益资格 `confirmed`，其余酒店资格仍为 `unknown`，`ctrip` 未启用；**LiteAPI / Nuitée 与 Skiplagged 已整体移除**，其生产渠道行和 `LITEAPI_API_KEY` secret 已删除。**客户视图仍保留 FlyBest confirmed 门槛与 Directrate 隐藏。** 真实浏览器复测已于 2027-01-01 01:54（广州瑰丽，FlyBest 18 条计划结构化、双早筛选 6 条权益价）与 01:56（广州粤海喜来登，FlyBest 如实报未找到、Directrate 47,000 分/晚）完成，结果见集成交接第 10.3、10.4 节；根本的“模型多轮直接调度各渠道 MCP”尚未实现，视觉终审待 Codex。
> 3. 请优先确认：① 携程客户“明确点名才调用并返回脱敏摘要”的解释；② 内部查询不再以酒店资格/积分代码预存为前置（客户视图仍保留 FlyBest 资格确认与 Directrate 隐藏），Directrate 自动解析酒店代码会消耗 credits，是否符合产品预期；③ 酒店资料新资格/代码字段改由 service-role 管理接口写入（浏览器直写会被数据库拒绝）；④ 是否需要补 SSE 断线重放/临时结果存储；⑤ 是否进入下一阶段，把各渠道只读 MCP 工具直接开放给模型做自由多轮调度。
> 4. 新协议要点已写入[数据协议](round8-data-protocol.md)：客户版严格 `comparable_groups` 现在可以非空；严格/参考组基于全部匹配分组计算，组内报价可能不在 `rows[].offers` 首屏 12 条内；`match_summary` 新增可选 `upstream_truncated`。

## 1. 审核范围与提交

- 需求依据：[第八轮优化｜奢隐智能查价与 AI 报价界面](round8-smart-pricing-and-ui.md)。
- 基线：`main@b4547d4`（在需求文档标注的 `main@edbcf34` 之上只增加了第八轮需求文档）。
- 交付提交（已通过 `round8-integration` 合入 `main` 并推送；2027-01-01 已部署生产函数 v60 与迁移）：

| 提交 | 内容 |
|---|---|
| `d462201` | `docs: define round8 travel quote protocol and mock events`：协议、8 个脱敏样例、样例生成与契约测试 |
| `c1628be` | `feat: implement round8 travel quote protocol and channel planning`：服务端实现、增量迁移、行为回归、协议补充 |
| `cf78ecd` | `docs: update round8 pricing review handoff`：初版交接 |
| `e07b9e5` | `fix: harden round8 channel trust and pricing edge cases`：分身自审后的修复、回归与协议更新 |
| 本交接文档与自审记录的 docs-only 提交 | 提交信息为 `docs: record round8 independent self-review` |

- 代码审核 diff：`b4547d4..e07b9e5`；完整第八轮改动看 `b4547d4..HEAD`（HEAD 为上述 docs-only 提交）。
- **`public/` 零改动**（已用 `git status`、`git diff --name-only -- public` 确认），UI、响应式和新浏览器回归由 Codex 负责。
- `docs/next-stage-hotel-comparison.md` 是下一阶段需求，保持未跟踪、未纳入任何提交。
- 未改动渠道默认开关、授权、OAuth 配置、历史订单、消息或流水；没有部署或应用迁移。

## 2. 交付清单

### 2.1 协议与模拟数据（第 4 节）

- [docs/round8-data-protocol.md](round8-data-protocol.md)：
  - 新增 `POST /functions/v1/ai-accounting` 的 `mode: "travel_quote"` SSE 直接询价入口。`query_started` → 各渠道 `channel_started`/`channel_result` → 最终 `query_completed`；所有事件带 `request_id`、`conversation_id`、递增 `seq`、`at`、`customer_pricing`；心跳 `: keepalive`。`channel_started` 不带 `started_at`。
  - 最终 `hotel_channel_comparison` 增量字段：`row_id`、`offer_id`、`bed_class`、`breakfast_count`、`cancellation_class`、`match_summary`（含可选 `upstream_truncated`）、内部 `cache_hit`、FlyBest 预估佣金、Directrate 积分估值、`comparable_groups`（客户版也可非空）、`reference_groups`、`customer_quotes[].offer_id`、内部 `planning`。
  - 严格/参考比较使用本次全部匹配并按条件分组的方案；首屏 `rows[].offers` 仍只展示 12 条。组内 offer 带 `offer_id`、`row_id`，可能不在首屏数组中，Codex 应按组内对象展示或提示展开。
  - 明确客户/内部字段边界、空值与未知口径、`row_id`/`offer_id` 每请求随机盐的稳定标识、参考比较与严格最低价的区别、缓存与 `refresh_channels`、携程客户边界。
- 8 个样例：`tests/fixtures/round8/events-{guangzhou-rosewood,points-hotel,multiroom-children,timeout-mixed}-{internal,customer}.json`，覆盖 A01/A02/A05/A06/A07/A08/A09。样例是**静态协议样例**，由 `tests/round8-contract-fixtures.mjs` 校验自洽与客户隔离；真实实现由第 3 节列出的行为测试举证。
- `scripts/round8-generate-fixtures.mjs` 生成样例。

### 2.2 服务端实现

| 范围 | 文件与要点 |
|---|---|
| 渠道规划（P0-A） | `supabase/functions/ai-accounting/travel-comparison.ts` 的 `planHotelComparisonChannels`：直接询价与 `compare_travel_hotels` 共用同一规则；旧单渠道工具受默认参与门控但仍有独立返回结构。**默认查询自动加入权益/积分渠道必须同时满足：适用/启用/授权 + 酒店资格已确认 + 管理员设为默认参与**；仅启用但非默认会跳过 `not_default`。明确点名可查询（`not_applicable` 仍跳过）；`all` 只包含本业务内合资格且已启用的渠道；未知名称（含 `all + 未知`）一律失败，不扩大范围。 |
| 身份与资格 | `sabreCodesForProfile` 支持显式 chain/hotel 或从 `sabre_code` 解析；已验证 Sabre 编码直查 FlyBest，缺编码时 MyTour 仅作 helper；Directrate 必须使用 group + 已验证酒店代码，缺失时 `missing_points_code`，不会仅凭城市自动解析扣 credits。 |
| 房型与条件（P0-B） | `travel-room-match.ts`：中英文关键词、双卧（含“两间卧室”）、床型（2 Single→twin、1 King→king、1 Double→大床候选、1 Single 仅宽松单床候选）、早餐 0/1/2/4/未知、取消大类（不可退/有条件/免费/未知）。`travel-rate-summary.ts` 与 `travel-comparison.ts` 共用；混合“免费取消至某时点、之后不可退”识别为免费取消窗口。 |
| RollingGo 截断修复 | `travel-comparison.ts` 去掉关键词过滤前的 8 条截断；单渠道和多渠道都先匹配、再分组去重、最后限制（单渠道 60、多渠道 12）。`match_summary` 给出原始/匹配/返回数、房型数、截断、关键词命中、`fallback_used` 和供应商 `upstream_truncated`；未命中时保留全部方案并明确回退；空/失败响应不冒充关键词未命中。 |
| 稳定标识 | 新增 `travel-identity.ts`：`row_id`、`offer_id` 每次请求随机盐哈希，同请求事件/结果/客户报价引用一致，跨请求不可关联。 |
| 权限与价格 | `travel-pricing.ts` 客户可参考渠道判定与更广的客户文本品牌/敏感词过滤；`travel-customer-pricing.ts` 输出分类字段；`buildCustomerHotelOffer` 用显式白名单重建客户方案。客户严格组使用对客总价口径并隐藏内部 ID/价格口径。 |
| FlyBest（A07） | 内部 FlyBest 按已验证的全程税前基础房费 × 对应比例预估：**2027-01-01 负责人更新为担保/未全款 8%、原文明确全款/预订时付清 9%**；日本按含税总价 ÷ 1.265，其他地区按税费/服务费构成拆分，拆不准只留比例与待核提示；**税前基数必须与报价同币种**，否则不出金额；供应商返回佣金不引用；仅返回费率金额未知时仍保留默认比例预估并把供应商费率单列。`estimateFlyBestDraft` 的人工平台、人工金额和明确 0 保留，仅明确新建订单且基数/币种明确时提出预估。 |
| 积分与参考比较（A08） | Directrate 按（同条件现金总价−补款−额外费用）÷全程积分×10,000 估值；基准集中定义（万豪 410、IHG 330、凯悦 1,000、希尔顿 250 CNY/万分），仅超过基准标记优势；缺数据或外币不套人民币基准时不估值。严格 `comparable_groups` 保留保守条件；`reference_groups` 独立并标 `is_reference`、`not_strict_lowest`、`flags`（未知税/库存/需确认、已知 on_request、沙盒）；已知库存不足、沙盒、自然语言摘要、未知早餐份数/取消大类不进入比较。客户版隐藏 `channel_id`/`price_basis`。 |
| 进度、缓存、取消（A09/A10） | `travel-quote-stream.ts`：真实读取每个渠道完成事件立即写出，最终 `query_completed` 为最后事件，15 秒 keepalive；单渠道异常/处理异常转为安全失败行，`Promise.allSettled` 收尾。`travel-query-cache.ts`：默认 TTL 10 分钟、上限 500，仅实例内成功且非沙盒结果；键含账号/视图范围、渠道配置、酒店日期入住条件、币种、筛选、点名与资格字段；同键并发合并；`ttlMs <= 0` 不读取已写入条目（模型路径只做并发合并），但并发中的请求仍可合并；`refresh_channels` 只清指定渠道缓存并重查。取消停止启动新任务，已发出的供应商请求仍可能计费。 |
| 输入与错误 | 酒店比价原始参数在兼容夹取前严格校验（rooms 1-10、adults 1-16、children 0-8、年龄 0-17 整数、channels 最多 10 个、币种三位）；旧酒店搜索/房型工具也拒绝越界人数/间数/年龄，不静默减少；RollingGo 对不支持的成人/房型条件返回 `needs_input`/失败说明，provider 构建参数也拒绝越界。 |
| 入口 | `index.ts` 新增 `travel_quote` SSE 模式；开始流前校验权限、原始参数、可用性与渠道名称（未知渠道 400），再建立流。模型工具路径保持一次性返回；`get_travel_hotel_rates` 输出 `matched_rate_plans`、`matched_room_type_count`、`fallback_used`、`room_keyword` 等匹配说明。 |
| 供应商适配 | `travel-keyed-providers.ts`：FlyBest 输入携带已验证 `chainCode/hotelCode/sabreCode`；LiteAPI `maxRatesPerHotel` 由 5 提升到 100；FlyBest `max_rows` 由 6 提升到 400；两者把供应商 `truncated` 透出为 `upstream_truncated`。Directrate 不再按城市解析代码；`awardProgram`、`cashFees` 继续传递。`travel-adapter-common.ts`/`travel-provider.ts` 增加共享分类字段。 |
| 旧工具门控 | `legacyDefaultHotelChannelAvailable`：旧单渠道工具仅当主渠道启用、可用且管理员设为默认参与时暴露。旧工具仍直接调用对应 provider，不经过完整 planner 的点名范围校验；明确点名其他渠道应由模型选择 `compare_travel_hotels`，这是已知残留边界。 |
| 数据库信任边界 | 迁移新增 `hotel_profiles` 资格/代码字段、CHECK 与触发器：`confirmed` 必须带 `eligibility_verified_at`；`authenticated`/`anon` 不能新增或改动资格、核验时间、供应商代码字段，普通资料字段仍可改；`service_role`/后台 SQL 可写。账号主人通过 REST 自写资格不再能触发付费调用。 |

### 2.3 增量迁移与本地初始化

`supabase/migrations/20261231120000_round8_hotel_intelligence.sql`：

- 给 `public.hotel_profiles` 增加 `chain_code`、`hotel_code`、`sabre_code`、`directrate_hotel_code`、`loyalty_program`、`points_eligibility`、`perks_eligibility`、`eligibility_verified_at`、`profile_verified_at`。
- 资格字段只允许 `confirmed` / `not_applicable` / `unknown`，默认 `unknown`；新增 CHECK：`confirmed` 必须有 `eligibility_verified_at`。
- 新增触发器 `round8_hotel_profile_verification_guard` 及函数 `guard_round8_hotel_profile_verification()`，按 `current_user` 识别 `authenticated`/`anon`，阻止写入资格/核验时间/供应商代码字段；普通资料字段可改，未变化值可随整行更新；service-role/后台可写。
- 通过 `to_regclass('public.hotel_profiles')` 保护：本地 README 风格空库表尚未存在时 no-op，不创建/修改缺失的表；生产已有该表。纯增量、不重写已有行、重放幂等。
- **同时更新了 `supabase/pending/20261230130000_hotel_profiles.sql`**：在 pending 建表定义中直接包含新列、CHECK 和触发器，解决“空库先 migrations（no-op）后 pending 建表”时新列/触发器丢失的问题。`scripts/check-round2-sql.mjs` 的空白库与模拟线上路径均已通过。
- `tests/round8-hotel-intelligence-sql-regression.mjs` 在 PGlite 验证新增列、默认值、CHECK、时间戳要求、账号 owner 写 guard、service_role 更新、既有行保留、迁移重放幂等。
- **迁移已于 2027-01-01 应用到生产**：生产 `hotel_profiles` 原有 12 列增至 21 列，11 条既有资料保留且新资格字段均 `unknown`；两条 CHECK 与 `round8_hotel_profile_verification_guard` 触发器已在线上核实，迁移历史记录版本 `20261231120000`。RLS/角色权限仍需在真实账号写入过程中继续观察。后续酒店资料编辑 UI 必须通过管理员 service-role 接口写新字段，不能由浏览器直接写。

### 2.4 对外行为补充

- `travel_quote` 请求可带 `refresh_channels`（内部 `channel_id` 数组）；客户视图不会因此查询未选中的内部渠道。
- 客户版携程行只在客户明确点名时出现，仅含脱敏 `reference_text` 自然语言摘要，无结构化价格，不进入比价组或 `customer_quotes`。摘要中已知的其他 OTA 品牌、佣金/净价/返现等词会被替换或回退到安全提示；普通金额文本仍可能保留（协议只禁止结构化价格）。
- 客户版不返回 `cache_hit`、`planning`、`customer_quotes`、内部错误码/耗时或真实渠道 ID；渠道仅显示服务端安全名。
- 客户版 `comparable_groups` 现在可以非空（需完整已知条件、至少两个不同渠道）；`reference_groups` 单独标记参考性质。
- 旧单渠道工具在管理员未设主渠道为默认参与时不再开放；这是行为变化，旧页面/提示使用默认主渠道时不受影响。

## 3. 验收项对照（服务端部分）

| 编号 | 状态 | 证据 |
|---|---|---|
| A01 | 通过（本地模拟） | `tests/round8-channel-planner-regression.mjs`：默认现金 + 有资格且默认参与的 FlyBest；积分/携程/航班/活动零调用；`tests/round8-contract-fixtures.mjs` 广州瑰丽样例断言静态调用清单。 |
| A02 | 通过（本地模拟） | 同上：有积分资格且默认参与的酒店自动加入 Directrate；无资格/不适用/未知分别跳过或仅作资料核实；非默认 `not_default`；明确点名严格限定；未知资格零适配器调用；缺酒店代码 `missing_points_code`；客户视图不调用 Directrate。 |
| A03 | 通过（本地模拟） | `tests/round8-room-channel-regression.mjs`：8 条干扰后找到两款双卧别墅、无早/双早与取消差异；单渠道摘要与多渠道一致；关键词不存在明确回退；空返回不冒充关键词未命中；Double 不误判双卧；中文“两间卧室/双卧”匹配。 |
| A04 | 通过（本地模拟） | 同上：床型字段 2 Single→双床、1 King→大床、1 Double→大床候选（含“双人床”关键词）、1 Single 仅宽松单床；早餐 0/1/2/4 不合并；取消分类；混合“免费取消后不可退”识别；截止时间 offset 保留。 |
| A05 | 通过（本地模拟） | `tests/round8-contract-fixtures.mjs` 多房儿童样例：2 间 3 晚与儿童年龄原样保留、单间价不等于全程价；`tests/round8-channel-planner-regression.mjs` 验证多房/儿童跳过 FlyBest 且不降人数/间数；RollingGo 超 10 成人返回 `needs_input` 且零网络。 |
| A06 | 通过（服务端本地模拟；新 UI 待 Codex） | `tests/round7-rework-pricing-isolation-regression.mjs`、`tests/round7-rework-customer-labels-regression.mjs`、`tests/round8-flybest-points-regression.mjs` 等覆盖客户白名单、重复导出不加价、权限边界、客户严格组与内部字段隐藏；旧浏览器回归通过。 |
| A07 | 通过（本地模拟 + 真实文本） | `tests/round8-flybest-points-regression.mjs`：税前 2500/含税 3000 → 预估 200（8%）；仅含税 3000 不出现 240；外币保留原币；币种错配不出金额；仅费率仍按默认 8%；供应商明确金额不重复；`estimateFlyBestDraft` 人工平台/金额/0 保留。`tests/round9-flybest-muse-regression.mjs` 新增：真实 FlyBest 文本解析，瑰丽税前 2880×8%=230.4，全款示例 846×9%=76.14，日本 318780÷1.265=252000×8%=20160，缺税费构成不出金额。 |
| A08 | 通过（本地模拟） | 同上及 `tests/round8-stream-cache-ctrip-regression.mjs`：Directrate 每万分估值、基准与优势、缺数据不估算、客户不可见；沙盒/摘要不进入比较；携程客户摘要脱敏且无结构化价格；参考组对 on_request/未知库存标 flags、已知库存不足排除。 |
| A09 | 通过（本地模拟，真实 SSE 解析） | `tests/round8-stream-cache-ctrip-regression.mjs`：真实流先完成先写出、失败仅影响自身；注入渠道处理异常仍产出最终 `query_completed` 与其它渠道结果；`tests/round8-contract-fixtures.mjs` 校验静态事件顺序。真实网络流式/超时/Cloudflare 待线上复测；断线重放未实现。 |
| A10 | 通过（服务端本地模拟；客户端取消/切会话待 Codex） | 同上：缓存命中不重复调用供应商、`ttl=0` 不读持久缓存、`refresh_channels` 只刷新指定渠道、不同 scope 不共享、并发同键合并、每请求 ID 盐；既有 round7 权限测试覆盖撤权后旧权限视图不可继续读取。迟到消息与会话隔离的最终消费仍需 Codex UI 回归。 |
| A11 | 不在 DS 范围 | DS 未改 `public/`；新 UI 证据由 Codex 提供。 |
| A12 | 旧功能本地回归通过 | 69 个 Node 测试全部通过；两个既有浏览器套件通过。新 UI 的第 8 轮浏览器回归归 Codex。 |

## 4. 测试与验证日志

日志目录：`E:\hotelmanage-round7-evidence\round8\`。以下为分身自审修复提交后的最终结果。

| 检查 | 结果 | 日志 |
|---|---|---|
| `node --experimental-strip-types --test 'tests/*.mjs'` | **69/69 通过** | `round8-selfreview-unit-final.log` |
| `tsc -p tsconfig.round7.json` | exit 0（已写入文件） | `round8-selfreview-typecheck-round7.log` |
| `tsc -p tsconfig.round6.json` | exit 0（已写入文件） | `round8-selfreview-typecheck-round6.log` |
| Edge shim `E:\hotelmanage-round7-evidence\typecheck-edge\tsconfig.json` | exit 0（已写入文件） | `round8-selfreview-typecheck-edge.log` |
| `node scripts/check-reconcile-sql.mjs` | 通过 | `round8-selfreview-final-check-reconcile-sql.log` |
| `node scripts/check-round2-sql.mjs` | 通过 | `round8-selfreview-final-check-round2-sql.log` |
| `node scripts/check-round3-audit-sql.mjs` | 通过 | `round8-selfreview-final-check-round3-audit-sql.log` |
| `node scripts/check-round7-channel-sql.mjs` | 通过 | `round8-selfreview-final-check-round7-channel-sql.log` |
| 生成样例 + 契约校验 | 通过（样例内容未变） | `round8-selfreview-final-fixtures-generate.log`、`round8-selfreview-final-fixtures-contract.log` |
| `node scripts/check-round7-browser.mjs` | 通过（exit 0） | `round8-selfreview-browser-round7.log` |
| `node scripts/check-round2-browser.mjs` | 通过（exit 0） | `round8-selfreview-browser-existing.log` |
| `node --check` 关键服务端/测试/public 脚本 | exit 0 | 终端输出 |
| `git diff --check`、`git status --short -- public` | 通过 / 无改动 | 终端输出 |

说明：`public/` 全程未改；浏览器套件验证的是既有 UI（使用前端模拟后端），运行之后只增加了服务端旧版单渠道工具的参数严格校验，不影响该套件。修复后单元测试全部通过。真实供应商回包、真实 OAuth、真实模型、真实 Supabase/Edge/RLS、生产迁移、Cloudflare 下的 SSE 缓冲/超时、带真实并发/长流量的 HTTP 行为**均未验证**。

> 此前初版交接引用的 `round8-final-tsconfig.round7.log`、`round8-final-tsconfig.round6.log`、`round8-final-typecheck-edge.log` 实际未创建（tsc 无输出时未落盘）；本表已改用明确落盘的 `round8-selfreview-typecheck-*.log`。

## 5. 旧测试调整说明（需要复审重点看）

为落实第八轮规则并覆盖修复，修改了以下既有测试/脚本；不是放宽断言：

- `tests/round7-rework-pricing-isolation-regression.mjs`：客户 offer 白名单新增 `offer_id`、`bed_class`、`breakfast_count`、`cancellation_class`；携程客户行允许脱敏摘要（仍断言无结构化价格/内部字段）；FlyBest `reference_text` 测试显式声明币种，并新增币种错配不出金额断言。
- `tests/round7-rework-customer-labels-regression.mjs`：为已有 FlyBest/Directrate 用例补 `confirmedHotelProfiles`；新增 LiteAPI `maxRatesPerHotel: 100` 断言。
- `tests/round7-travel-adapters-regression.mjs`：Directrate 改为显式酒店代码；断言不再调用 `hotels` 城市解析；新增仅城市/缺代码 `needs_input`。
- `tests/round6-agent-tool-loop-regression.mjs`：FlyBest OAuth 用例补 `perks_eligibility=confirmed`（无 Sabre）资料；Directrate 点名用例补 `directrate_hotel_code`。
- `tests/round2-sql-contract-regression.mjs`：迁移数量 17→18；`scripts/check-round2-sql.mjs` 未注册清单加入新迁移。
- `tests/round8-channel-planner-regression.mjs`：默认现金配置中 FlyBest/Directrate 改为默认参与，增加非默认 `not_default`、缺失积分代码、`all + 未知` 无网络、旧工具默认门控、Sabre 解析、原始输入越界、RollingGo 11 成人零调用等断言。
- `tests/round8-room-channel-regression.mjs`：新增中文关键词、混合取消条款、空返回关键词、`Double`/双卧语义等断言；既有计数断言保持。
- `tests/round8-flybest-points-regression.mjs`：新增 FlyBest 币种/仅费率、权益分组键、客户严格组正例、4 份早餐严格组、on_request/库存不足参考组断言；已有 FlyBest/积分断言保留。
- `tests/round8-stream-cache-ctrip-regression.mjs`：新增逐请求 ID 盐、`ttl=0` 不读缓存、真实任务异常隔离、FlyBest `max_rows/upstream_truncated`、未知 OTA 品牌与返现脱敏断言；已有缓存/SSE/Ctrip 断言保留。
- `tests/round8-hotel-intelligence-sql-regression.mjs`：新增时间戳要求、账号 owner 写资格/代码被拒、普通字段可改、service-role 可写、迁移重放断言。
- `tsconfig.round7.json`：加入 `travel-room-match.ts`、`travel-identity.ts`、`travel-query-cache.ts`、`travel-quote-stream.ts`。
- 样例生成脚本与 8 个样例 JSON 同步了 `match_summary`、内部 `cache_hit`、`query_started.plan` 不带 cache 等最新字段；样例内容在自审修复后重新生成未变化。

## 6. 未完成 / 部分完成 / 需要协同

1. **酒店资料资格数据与录入 UI**：新字段仍没有管理界面；生产既有酒店资料默认 `unknown`，默认查询**不会**自动调用 FlyBest/Directrate。更重要的是，自审修复后这些字段只能由 service-role 管理员能力写入，浏览器/账号 owner 通过 REST 改资格/代码会被触发器拒绝。后续酒店资料库编辑 UI 必须走管理员服务端接口；`confirmed` 必须带 `eligibility_verified_at`。上线前建议先给获准样例酒店补资料。
2. **迁移已应用（2027-01-01）**：生产 `hotel_profiles` 已新增 9 列、两条 CHECK 与触发器，并有迁移历史记录；11 条既有资料保留，资格均为 `unknown`。实际 RLS/角色权限仍需在真实账号写入过程中观察。迁移在表不存在时为 no-op；空库初始化路径已通过同步更新 pending 建表定义覆盖。
3. **携程客户口径是显式解释**：客户默认/all 不调用；客户明确点名且渠道可用时调用，返回脱敏自然语言摘要，不产生结构化价格/客户报价。若复审期望客户完全不可调用携程，需回退点：`travel-pricing.ts` 的 `travelChannelCustomerReferenceEligible`（去掉 ctrip 特例）、`index.ts` 客户酒店工具可用性、`travel-comparison.ts` 客户执行列表过滤及 `buildCustomerHotelOffer` 的 ctrip 分支，以及同步相关测试与协议。当前摘要已过滤更多品牌/返现词，但普通金额文本仍可能保留，需产品决定是否进一步收紧。
4. **截断后的继续查看**：多渠道 12、单渠道 60 上限目前只有 `truncated` 与计数，尚无游标/下一页接口；供应商 `upstream_truncated` 是独立标志。严格/参考组已改为基于全部匹配分组计算，组内 offer 可能不在首屏 12 条内；Codex 需按组内对象展示或提示展开，当前没有“查看全部/继续查看”的服务端分页接口。
5. **供应商上游截断残留**：LiteAPI `maxRatesPerHotel` 已由 5 提到 100，但供应商对 50+ 酒店搜索可能强制降到 5；FlyBest `max_rows` 提到 400（工具上限），极端情况仍可能截断且会透出 `upstream_truncated`；LiteAPI 之外的供应商不一定提供截断标志；没有分页。未能用真实供应商验证这些行为。
6. **费用/额度遥测**：到店费/度假村费的“已含/未含/未知 + 金额与币种”未完整结构化（仅 Directrate 的 `cashFees` 参与积分估值）。Directrate 供应商结果中已有 `credits_charged` 元数据，但本轮未汇总进渠道观测、未持久化实际扣点/剩余额度；FlyBest/SVAMI 未新增限频器（RollingGo 既有 QPS 限频保留）。取消 `cancel_penalty` 仍没有为所有适配器做结构化提取（已保留原始政策文本；ISO 截止时间会保留 offset）。
7. **缓存范围**：仅进程内实例内存缓存，不跨实例、不持久化；直接 `travel_quote` 有 10 分钟短缓存，模型聊天路径 `ttlMs: 0` 会跳过已写入的缓存读取、只保留并发合并。权限、开关每次请求重新读取；缓存值本身不重新调用供应商。
8. **SSE 断线恢复**：没有事件重放/断点续传接口或临时结果存储；连接断开后客户端只能重新发起查询（会产生新的调用）。最后事件是完整快照、断线可退回快照，但重连重放未实现；是否需要补临时结果存储及归属/过期/权限测试由 Codex 与 GPT 决定。
9. **意图路由**：酒店资料、设施、图片意图仍主要由现有模型工具提示和旧路由承担，本轮没有把它重构成独立意图 planner；旧单渠道工具只做了默认参与门控，没有完整的点名范围校验（见第 2.2 节旧工具门控）。旧酒店搜索/房型工具的参数夹取已在构建前增加严格校验，但旧工具 HTTP 路由本身没有专门端到端测试。
10. **比较组端到端证据**：严格/参考组使用全部匹配分组方案的实现已通过类型检查和现有组函数测试，但没有专门构造 >12 个条件组的端到端回归；真实适配器下严格组可能很少出现（多数公开渠道税费/库存未知），客户严格组正例使用构造数据验证。`tests/round8-contract-fixtures.mjs` 是静态样例契约测试，不是实现测试。
11. **真实环境验证**：真实 LiteAPI/FlyBest/Directrate/携程/Trivago/Skiplagged/RollingGo 回包、真实 OAuth、真实模型调用、生产 Supabase/Edge/RLS 迁移、Cloudflare SSE 缓冲/超时、真实计费、`travel_quote` Deno HTTP 端到端路由（包括未知渠道 400/SSE 取消）都未验证。
12. **A11/A12 新 UI**：第 8 轮界面、响应式、客户预览/复制/导出和浏览器回归由 Codex 完成；DS 只确认既有 `public/` 未被改动且旧浏览器回归通过。

## 7. 上线顺序与回滚建议

> 2027-01-01 更新：以下第 2 步（生产迁移）和第 3 步的服务端函数部署已经执行，详见[集成交接](round8-integration-handoff.md)第 8、9、10 节；当前函数为 `ai-accounting` v65 / `admin-travel-channels` v9，FlyBest/LiteAPI/Directrate 已启用并设为默认参与，广州瑰丽权益资格已确认，其他渠道开关、授权与资格资料未改。本节保留原始上线顺序和回滚说明。

1. 复审 `b4547d4..HEAD`，尤其 `e07b9e5`、第 5 节旧测试调整、[分身自审记录](round8-self-review.md)与第 6 节限制。
2. 生产先备份/确认 `public.hotel_profiles` 存在并检查现有 RLS/角色权限，再应用 `20261231120000_round8_hotel_intelligence.sql`（只增列/CHECK/触发器；建议在变更窗口执行）。新触发器会阻止账号 owner 写入资格/代码字段，需确认没有依赖旧写法的流程。
3. 部署 `ai-accounting`（包含新模块）与相关函数；不改渠道默认开关、不新增授权、不初始化余额。
4. 为获准酒店资料补资格与代码字段（通过 service-role 管理接口/后台），`confirmed` 同时写 `eligibility_verified_at`；先以明确点名的样例验证 SSE、调用次数与客户隔离，再确认是否开启默认参与。
5. 观察渠道耗时、跳过原因、缓存命中、`upstream_truncated` 与费用/额度记录；本轮新增 `planning`/`cache_hit`/`reason_code` 可供内部排查。
6. 回滚：回退函数到 `cf78ecd` 或之前版本即可停止修复后的 planner/SSE 行为；数据库列/CHECK/触发器为纯增量，若确认无代码读取可执行 `DROP TRIGGER round8_hotel_profile_verification_guard ON public.hotel_profiles; DROP FUNCTION public.guard_round8_hotel_profile_verification();` 并移除新增列；不强制回滚列也可与旧函数共存。迁移不回写历史数据。

## 8. 复审重点问题

1. 客户明确点名携程时返回脱敏自然语言摘要，是否符合第 2.1 节“用户明确指定时调用、摘要须脱敏”的口径（见第 6.3 条）。
2. 内部查询已不再以 FlyBest/Directrate 的资格确认或预存代码为前置（Directrate 自动解析代码会消耗 credits），客户视图仍保留 FlyBest confirmed 门槛与 Directrate 隐藏；这种“内部放开、客户保留边界”的口径是否符合产品预期。
3. `reference_groups`/严格组基于全部匹配分组计算、组内 offer 可能不在首屏 12 条内，是否满足 Codex 前端需要；`row_id`/`offer_id` 每请求随机盐是否符合消息重开/复制/导出的现有流程。
4. 直接询价短缓存 10 分钟、模型路径 `ttl=0` 完全不读缓存，是否满足 A09/A10 与费用控制预期。
5. SSE 尚无断线重放，是否需要在本轮补临时结果存储；若补，需要归属校验、过期清理、权限测试以及不写回内部原文。
6. LiteAPI 50+ 酒店的上游强制降档、FlyBest 400 行上限与任何供应商截断标志缺失，是否需要分页或进一步的产品提示。
7. 旧单渠道工具默认参与门控是否影响现有后台/AI 使用习惯；旧工具没有 channels 参数的残留是否接受。
8. 为适配新规则修改的旧测试（第 5 节）是否保留了足够原覆盖；尤其确认不是通过放宽断言掩盖回归。
9. 生产 RLS/角色权限与触发器行为需在真实数据库核实；本地 PGlite 只验证了最小表与测试角色。
