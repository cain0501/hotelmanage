# 奢隐旅业助手 · 旅行供应商接入评估

更新时间：2026-10-23

## 结论

当前不接入真实供应商账号，不开启实时搜索、锁价、预订或支付。现有 `TravelProvider` 接口已经保留，后续只需要增加服务端适配器。

## 本地试用包核对结果

用户提供的目录 `dida-mcp_trial-package-CH (1)` 内实际包含的是：

- `dida-hotel-booking-cn/SKILL.md`
- `references/cli-params.md`
- `scripts/rgh.js`
- `scripts/rgh.py`

文件内容显示该包的实际产品是 RollingGo 酒店 CLI，命令为 `rgh`，仓库标识为 `RollingGo-AI/rollinggo-hotel-skill-CN`，并不是可直接嵌入当前网站的 Dida MCP 服务端代码。

## 能力映射

| 供应商能力 | 内部接口 | 当前状态 |
|---|---|---|
| `search-hotels` | `searchHotels` | 可适配，未接入 |
| `hotel-detail` | `getHotelDetail` / `checkAvailability` | 可适配，未接入 |
| `price-confirm` | `confirmPrice` | 可适配，未接入 |
| `book` | `createBooking` | 高风险，必须二次确认 |
| `orders` | `listOrders` | 可适配，未接入 |
| `order-detail` | `getOrderDetail` | 可适配，未接入 |

## 暂不接入的原因

1. 当前试用包是 RollingGo CLI，不是 Dida MCP 服务端实现，不能直接当作道旅接口部署。
2. 登录授权需要执行本地 CLI 流程，不能放进 GitHub Pages 浏览器端。
3. 实时价格只能作为参考价，必须经过价格确认后才能进入预订流程。
4. 预订、支付链接和取消属于真实消费操作，必须保留人工确认和服务端审计。
5. 供应商订单号、参考号和支付状态不能直接写成本地订单编号、GMV 或收款状态。

## 后续接入条件

- 提供真正的 Dida MCP 服务端或官方接口文档、测试凭据和调用方式。
- 在 Supabase Edge Function 或独立服务端保存供应商凭据。
- 先实现只读搜索和房型查询，再实现价格确认，最后评估预订。
- 通过测试账号验证超时、价格变化、取消政策和重复请求。
- 预订成功后只写入本地订单草稿，人工确认后才转为正式订单。

当前决策：保留接口，暂不接入真实供应商。

## 2026-12-16 更新：RollingGo 只读适配骨架

已确认道旅/RollingGo 提供官方远程 MCP，与之前拿到的本地 CLI 试用包不同：

- 跳转模式 API Key：`https://mcp.rollinggo.cn/mcp`（国际节点 `https://mcp.rollinggo.ai/mcp`）
- 官方文档：`https://docs.rollinggo.store/zh/guides/redirect-mode`
- API Key 只读工具：`searchHotels`、`getHotelDetail`、`getHotelStaticInfo`、`getHotelSearchTags`
- 闭环模式（锁价、预订、支付、订单、取消）需要 OAuth 2.0 商务授权，当前未接

代码骨架：

- `supabase/functions/ai-accounting/travel-provider.ts`：中立的供应商接口与环境切换
- `supabase/functions/ai-accounting/rollinggo-provider.ts`：RollingGo 只读适配器
- `supabase/functions/ai-accounting/mcp-http-client.ts`：MCP Streamable HTTP 客户端
- `supabase/functions/ai-accounting/index.ts`：AI 只读工具 `search_travel_hotels`（搜索参考价）和 `get_travel_hotel_rates`（房型参考价）

启用条件（Supabase Edge Function Secrets）：

- `TRAVEL_PROVIDER=rollinggo`
- `ROLLINGGO_API_KEY=<道旅 API Key>`（不要写进前端或 Git）
- 可选：`TRAVEL_SEARCH_ENABLED=false` 临时关闭；`ROLLINGGO_MCP_URL` 切换国际节点；`ROLLINGGO_TIMEOUT_MS` 调整超时

默认仍然返回“未配置”，不会伪造价格或房态。只读适配器会返回 `referencePrice.isFinalPrice=false`；AI 回答必须带来源、查询时间和参考价说明。预订、锁价、订单和取消仍在代码中保持禁用，等 OAuth 商务授权、回调地址和结算规则确认后再逐级接入。

待确认：OAuth `client_id`/`client_secret`、回调白名单、scope、企业级/服务端授权方式、测试酒店、支付与退款结算、订单同步方式。

## 2026-12-28 更新：生产 API Key 已配置并联调

- 道旅生产 API Key 已通过 Supabase CLI 写入 `hotel-operations`（`onomizgpzhqrmiuqeikf`）项目的 Edge Function Secrets：`TRAVEL_PROVIDER=rollinggo`、`ROLLINGGO_API_KEY`（值不落文档）、`ROLLINGGO_MCP_URL=https://mcp.rollinggo.cn/mcp`、`TRAVEL_SEARCH_ENABLED=true`、`ROLLINGGO_QPS=5`。原有 `AI_API_KEY` 等 Secrets 未改动。
- 该 Key 在生产节点握手成功：`protocolVersion=2025-06-18`、`serverInfo=MCP Travel Server 1.0.0`，`tools/list` 返回 12 个工具（4 个酒店工具、2 个酒店扩展工具、6 个门票工具）；本地只暴露酒店只读的 4 个工具。
- 测试节点 `https://travelportal-api-staging.aigohotel.com/api/mcp` 用同一 Key 返回 HTTP 401，因此线上使用生产节点 URL。
- 本地适配器真实调用通过（2027-01-15 至 2027-01-16，广州，2 位成人）：`searchHotels` 返回 3 家酒店与参考价（如广州圣丰索菲特大酒店 885 CNY，含图片与 H5 预订链接）；`getHotelSearchTags` 返回 68 个标签；`getHotelStaticInfo` 返回名称、地址、电话、政策；`getHotelDetail` 返回 714 个房型报价值。
- 按生产 `tools/list` 的入参修正了筛选字段：`getHotelDetail` 的取消政策字段应为 `filter.cancelPolicy`（`CANCELABLE` / `NON_CANCELABLE`），餐食枚举为 `WITH_BREAKFAST` / `SINGLE_BREAKFAST` / `DOUBLE_BREAKFAST` / `NO_MEAL`；旧的 `filter.cancelable`、`BREAKFAST_INCLUDED`、`ROOM_ONLY` 会被服务端忽略，现已在适配器内做别名归一。真实查价验证筛选生效：`WITH_BREAKFAST` + `NON_CANCELABLE` 返回 408 个房型且均为不可免费取消、含早餐；`NO_MEAL` 返回 673 个房型且均不含早餐。
- `ai-accounting` 已重新部署为版本 43（ACTIVE，2026-12-28 08:34 UTC），本地 `npm test` 27/27 通过。
- 仍未验证：登录后的 AI 工作台端到端（模型实际触发旅行工具、回答带来源/查询时间/参考价声明、卡片渲染、图片 CDN、H5 跳转、移动端）；2.0 OAuth 闭环（锁价、下单、查单、取消）仍未接入。

## 2026-12-31 更新：第七轮 Muse 多源旅行只读接入（初版，已被下方返工更新覆盖）

已把 Muse 技能包中的 11 个连接器整理为奢隐自己的服务端只读接入，不再要求通过 Muse 的凭据代理调用：

- 统一渠道目录、状态与安全诊断：`travel-channels.ts`、`travel-channel-settings.ts`、`travel-channel-probe.ts`。
- 免 Key 适配器：`travel-keyless-providers.ts`（Trivago、Skiplagged 酒店/机票、Kiwi、Viator、MyTour 身份解析）。
- Keyed / OAuth 适配器：`travel-keyed-providers.ts`（LiteAPI、Directrate、携程问道、FlyBest 权益价）。
- 多源聚合与 AI 工具：`travel-comparison.ts` + `ai-accounting/index.ts` 新增 `compare_travel_hotels`、`search_travel_flights`、`search_travel_activities`。
- 管理员管理：`supabase/functions/admin-travel-channels`、设置 → AI 渠道管理；支持真实连接测试、启停、默认参与、最近查询/延迟/额度/授权到期显示。
- FlyBest 授权：`supabase/functions/travel-channel-oauth` 使用 OAuth 2.1 + PKCE + 动态公共客户端注册；令牌仅存服务端专用表。
- 数据库：`20261231100000_travel_channel_management.sql`（管理员偏好、测试/查询遥测、服务端 OAuth 状态/令牌表）。
- 所有查询仍为只读参考价，不锁价、不预订、不支付。Trip Deals 真实工具列表为空，已从渠道列表移除；携程问道只作为自然语言参考；LiteAPI 沙盒标记；不同条件只在精确可比组内排名。
- 初版本地验证：53/53 Node 测试、旧浏览器全量 E2E、新渠道管理与对比页 Edge 浏览器检查、PGlite 迁移行为检查、Round 7 TypeScript 严格检查全部通过。真实免 Key 只读查询（Trivago、Skiplagged 酒店/机票、Kiwi、Viator、MyTour）全部成功。**历次返工后的最终验证见下方第一次/第二次/第三次/第四次/第五次返工更新（最新为 62/62）。**
- 上线前待办：执行迁移；重新部署 `ai-accounting`；部署 `admin-travel-channels` 与 `travel-channel-oauth --no-verify-jwt`；管理员在页面完成 FlyBest OAuth 并逐个测试 Keyed 渠道。生产 Keyed 调用尚未由本代理执行。
- 详细说明、费用提醒和验收边界见 `docs/round7-travel-channel-integration.md`。

## 2026-12-31 更新：第七轮第一次返工

按 `docs/round7-rework-01.md` 完成整改，覆盖此前关于“统一 7% 加价”“计费渠道默认启用/默认参与”的说明：

- 角色：已批准管理员与持有 `travel.raw_price` 的已批准员工可看内部采购价、佣金、供应商和估值；其他 approved 账号只看到服务端重建的对客字段；未批准拒绝；权限读取失败不返回内部数据。渠道管理和账号管理仍仅管理员。
- 渠道定价：Trivago/Skiplagged 酒店、FlyBest 房价、所有机票零加价；RollingGo 酒店原价 +7%；LiteAPI 供应商净价作为成本 +7%（无佣金；第三次返工细化多房与净价字段解析）；Viator 暂沿用 +7%；Directrate/Ctrip 不参与对客报价；未知渠道不对客输出。总价为权威，2 间×3 晚×1000=6000，不再对已给总价重复乘间夜数。
- 对客隔离：进入模型和浏览器前按允许字段重建；不包含渠道 ID、供应商资料、佣金、成本、利润、积分估值、私人备注、内部预订链接、原始摘要或沙盒价。员工生成客户报价也只使用服务端 `customer_quotes` / `customer_total_price`。
- 错误安全：供应商错误正文、嵌套字段、OAuth error_description、MCP JSON-RPC 错误文本不再外发；浏览器响应、模型输入、工具记录、审计、遥测、历史均不保存合成测试凭据。新增请求级测试验证。
- 历史：新增迁移触发器，内部旅行结果和原始工具记录不持久化可回放原文；旧记录由迁移重写为“请重新查询”的占位，customer-safe 且经白名单重建的结果可保留。降权后旧原价/佣金不可读。
- 默认与费用：`enabled`/`is_default` SQL 默认改为 false；LiteAPI/Directrate/Ctrip/FlyBest 在无管理员偏好时默认关闭且不参与默认比价；RollingGo 既有配置保留；免费免 Key 渠道按目录默认；测试/遥测不隐式开通；全局/管理员停用优先于点名/all/旧工具，外呼次数断言为 0。
- OAuth：新增授权版本，回调/刷新以版本（和旧访问令牌）做原子 CAS；解除授权递增版本、清空令牌并删除待回调；先发起后解除、刷新期间解除、重授权后旧回调、重复/过期回调、管理员降权均有测试。
- 第 7 轮 `/` Edge 入口已拆成可请求级测试的 handler；Node 端同时验证真实 handler 的权限与 OAuth 状态机。真实 Deno/Supabase 运行时仍未执行。
- 本地验证：Node 单测 56/56、四组 SQL 检查、原有全量浏览器 E2E、第 7 轮浏览器检查、Round 6/7 TypeScript 与 Edge shim 类型检查全部通过。返工后再次执行免 Key 真实只读查询（Trivago、Skiplagged 酒店/机票、Kiwi、Viator、MyTour 最终全部成功；重试中曾遇到公共接口 429 限流）。
- 尚未真实验证：LiteAPI/Directrate/Ctrip 真实密钥调用、FlyBest 真实 OAuth 与真实佣金字段、供应商计费单位、真实模型调用新工具、生产迁移/部署。只能用模拟通过的结论不能代替这些真实联调。
- 详细逐项说明、限制与复跑命令见 `docs/round7-travel-channel-integration.md`；复审交接见 `docs/round7-review-handoff.md`。

## 2026-12-31 更新：第七轮第二次返工（其中 LiteAPI 扣佣表述已被第三次返工覆盖）

按 `docs/round7-rework-02.md` 完成第二轮整改，未变更要求沿用 `docs/round7-rework-01.md`：

- 对客渠道名称：服务端统一映射为 道旅 RollingGo→奢隐、LiteAPI/Nuitée→海外优惠价、Trivago→海外公开价、FlyBest→高端权益价、携程问道→携程问道；Directrate 对普通用户完全隐藏（不调用、不显示名称/积分/估值/占位行/不可用提示、不计入展示渠道数）。内部渠道标识、内部标签和原价/佣金/积分权限不变；覆盖旧单渠道入口、多渠道比价、AI 回复、卡片、表格、可比组、历史回放及客户报价预览/复制/导出。
- 定价：RollingGo 渠道参考总价 +7%；LiteAPI 供应商净价作为成本 +7%（净价采购、无佣金返点，不按零售价推算；第三次返工细化多房与净价字段校验）；Trivago 公开价与 FlyBest 房价不加价，FlyBest 保留权益；同一报价重开/复制/导出不二次加价；Skiplagged、机票、Viator 沿用原规则。
- FlyBest 对客文本：房型名、套餐名回退、餐食、床型、权益、取消条款统一清理，无法可靠分离用安全占位；内部结构化佣金保留。`Deluxe Room - Commission 10%`、3000 房价、300 佣金夹具通过适配器到对客结果验证；USD 100 酒店消费额度进入员工客户报价、预览、复制、导出和图片。旧 customer-safe 历史卡片和报价预览在客户端显示前也做同口径清理。
- FlyBest 儿童：不支持携带儿童时在 MyTour 身份查询/OAuth 刷新之前停止并提示，不生成报价或客户报价；纯成人查询保持正常。
- 偏好与迁移：新增 `preference_configured` 区分“未设置”和“明确关闭”，遥测/测试首次写入不再把渠道自动停用；管理员旧偏好按 `updated_by` 回填；历史摘要仅在非空 `travel_results` 或实际旅行工具记录时清理，空数组/缺键/普通会话保留，迁移重跑幂等。
- 数据库 OAuth 工具可用性：AI 工具可用性判断纳入数据库 FlyBest 授权状态；有效数据库令牌在无环境令牌时也能让模型得到并实际调用 `compare_travel_hotels`，授权解除或停用后隐藏并拒绝强制调用，保持懒刷新。
- 本地验证：Node 单测 58/58、四组隔离 SQL、两套 TypeScript 与 Edge shim、两组 Edge headless 浏览器模拟全部通过。第二次返工未执行真实 OAuth、真实供应商或真实模型联调；此前免 Key 公共只读结果仅作为第一次返工留存证据。
- 详细逐项说明、限制与复跑命令见 `docs/round7-travel-channel-integration.md`；第二次返工交接见 `docs/round7-review-handoff.md`。

## 2026-12-31 更新：第七轮第三次返工

按 `docs/round7-rework-03.md` 完成整改，并明确覆盖此前所有 LiteAPI 扣佣说法：

- **LiteAPI 净价采购**：供应商净价就是成本，没有佣金返点，普通用户及员工生成的客户报价显示“海外优惠价”，按全程净成本加 7% 一次（成本 1000→售价 1070、差价 70）。内部只显示供应商净成本，不再计算/展示 `gross_total`、`commission_*` 或“佣金未提供”；即使回包携带 commission/retail 字段，也不从中扣成本，任意零售价也不会被盲认作成本。
- **多房与纯净价响应**：只读房型级 `netTotal`/`net_total`/`totalNet`/`total_net` 与分项 `netPrice`/`net_price`/`netTotal`/`net_total`。全程净总额优先；分项只有在每个 rate 有净价、覆盖全部房间、`occupancyNumber` 唯一、同币种且与总额一致时才核对/求和。纯净价单间 1000→1070；两间总额 2000 → 内部成本 2000、对客 2140、每间每晚 535、差价 140。缺失/冲突/币种不一致/覆盖不全/重复/零负金额 → 待核价、无客户报价。
- **旧道旅房价工具**：`shapeTravelRateResult` 在客户模式统一清理房型、套餐、床型、餐食、取消条款（如 `Deluxe Room - Commission 10%`、`RollingGo B2B` → 安全占位），客户模型输入、响应、历史、员工生成的客户报价及预览/复制/导出都不带内部文本且只加 7% 一次；内部查看保持原文。
- **未知税费**：LiteAPI 只有每个 rate 的税费列表存在且每个 `included` 为布尔值才判断税费；缺列表/缺 included/空列表/部分房间未知 → `taxIncluded=null`。RollingGo 不再固定 `taxIncluded:true`，因供应商无税费依据改为未知；旧道旅提示不再称“含税参考均价”。未知税费不参与严格最低价可比组，保留并列展示。
- 本地验证：Node 单测 60/60、四组隔离 SQL、两套 TypeScript 与 Edge shim、两组 Edge headless 浏览器模拟全部通过；新增 LiteAPI 净价/多房/税费回归与旧道旅房价回归。第三次返工未执行真实 OAuth、真实供应商或真实模型联调。
- 详细逐项说明、限制与复跑命令见 `docs/round7-travel-channel-integration.md`；第三次返工交接见 `docs/round7-review-handoff.md`。

## 2026-12-31 更新：第七轮第四次返工

按 `docs/round7-rework-04.md` 完成 LiteAPI 报价边界整改，沿用第三次返工净价规则及第二次返工权限/名称：

- **金额格式与币种冲突**：LiteAPI 净价字符串改用独立严格解析器，完整消费数字格式；支持有限数字、纯数字字符串、US/EU/空格千分位、带一致币种的 `USD 1000`/`¥1,000` 等，不再截取第一个数字。内嵌币种（`"USD 1000"`）与外层 `currency:"CNY"` 冲突时判币种冲突并待核价，外层不能掩盖内嵌币种；`"1.000,00"`/`"1 000,00"` 可可靠识别为 EUR 1,000（对客 1,070），否则待核价。通用 `parseLocalizedAmount` 未改动，不影响其他渠道。
- **逐房间税费依据**：多间房每个 rate 必须有非空 `taxesAndFees` 数组，且每项 `included` 为布尔值；任一房间空数组、缺列表、缺 `included` → `taxIncluded=null`，顺序调换结论一致。全部明确含税/明确未含税仍正确；未知税费不进入严格最低价可比组。
- **多房条件**：房型名、餐食、取消条款/退款标记在所有房间一致时保留原展示；不一致的字段标为“各房条件不同，待核实”，取消冲突时 `refundable=null`，不把首间条件承诺给整单。调换 rates 顺序结果一致；内部结果、员工客户报价、普通用户结果/模型输入、卡片及报价预览/复制/导出/图片均携带标记。
- 本地验证：Node 单测 61/61、四组隔离 SQL、两套 TypeScript 与 Edge shim、两组 Edge headless 浏览器模拟全部通过；第四次返工未执行真实 OAuth、真实供应商或真实模型联调。
- 详细说明、限制与复跑命令见 `docs/round7-travel-channel-integration.md`；第四次返工交接见 `docs/round7-review-handoff.md`。

## 2026-12-31 更新：第七轮第五次返工

按 `docs/round7-rework-05.md` 完成 LiteAPI 多房报价两个边界的收尾，保留第四次返工已通过的定价、税费及权限规则：

- **房间明细覆盖与净价覆盖分开**：新增独立的 `roomDetailsComplete`——每个房间恰好一条 rate，`occupancyNumber` 在 `1..rooms` 内唯一覆盖全部编号（单间允许缺省或编号 1）；净价核对仍使用要求每间都有净价的 `coverageComplete`。缺失一间、编号重复、编号越界时，可信的全程净总价仍保留为成本（如 CNY 2,000→对客 2,140、每间每晚 535），但缺依据的房型/餐食/取消条件显示“各房条件不同，待核实”，`taxIncluded`、`refundable` 为 `null`，不进入严格可比组；编号完整但没有分项净价的两间房不会因此被误判为条件不完整，仍保留完整条件和税费依据。
- **取消政策比较完整阶梯**：取消条款先对退款标记和全部 `cancelPolicyInfos` 的时间、金额、币种、计费类型生成结构化签名再比较，任意一档不同都标为取消条件冲突并返回 `refundable=null`（包括第三档金额不同、仅计费类型不同）；展示仅摘取前两档，超过两档时追加“还有 N 档取消条款待查看”，完整三档相同时保持 `refundable=true` 并保留该提示。调换房间顺序结论一致。
- 本地验证：Node 单测 62/62、四组隔离 SQL、两套 TypeScript 与 Edge shim、两组 Edge headless 浏览器模拟全部通过；新增多房明细与取消阶梯回归，覆盖模型结果、卡片与客户报价预览/复制/导出/图片。第五次返工未执行真实 OAuth、真实供应商或真实模型联调。
- 详细说明、限制与复跑命令见 `docs/round7-travel-channel-integration.md`；第五次返工交接见 `docs/round7-review-handoff.md`。
