# 第七轮：Muse 旅行渠道接入奢隐系统

更新时间：2026-12-31（Asia/Shanghai），**按 `docs/round7-rework-03.md`（未变更要求沿用 `docs/round7-rework-02.md`、`docs/round7-rework-01.md`）完成第三次返工后更新**。此前所有关于“LiteAPI 含佣总价减佣金”“佣金未提供”“估算净价”的说法已被第三次返工覆盖：LiteAPI 是净价采购，供应商净价就是成本，没有佣金返点。内部渠道标识、内部标签和内部原价权限未变。以本文件和最新审核交接单为准。

> **2027-01-01 渠道清理**：LiteAPI / Nuitée 与 Skiplagged 已按负责人要求整体移除，不再出现在渠道目录、适配器、调度、模型工具和管理 UI 中；其生产渠道设置行和 `LITEAPI_API_KEY` secret 已删除。本文关于这两个渠道的实现说明仅作为历史记录，当前状态见[集成交接 10.5](round8-integration-handoff.md)。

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
- 数据表：`supabase/migrations/20261231100000_travel_channel_management.sql`，包含管理员偏好与 `preference_configured` 标记、OAuth 版本、查询遥测和历史脱敏触发器。

## 2. 谁看到什么

| 能力 | 管理员 | 员工（approved 非管理员 + `travel.raw_price`） | 普通用户（其他 approved） |
| --- | --- | --- | --- |
| 查询已启用渠道、采购价、佣金、供应商、内部估值 | 可以 | 同管理员 | 仅允许的对客内容 |
| 内部比价、已有渠道预订跳转、生成客户报价 | 可以 | 同管理员 | 查看对客结果，无内部跳转 |
| 渠道配置、探测、启停、授权/解除授权 | 可以 | 禁止 | 禁止 |
| 账号权限管理 | 可以 | 禁止 | 禁止 |

**对客渠道名称（第二次返工，第三次返工沿用）**：普通用户以及管理员、员工生成的对客内容统一按下表映射，名称按原文展示，不附供应商英文名、渠道编号或括号说明。管理员和员工内部查看仍保留真实渠道、原价、FlyBest 佣金、积分和估值权限；LiteAPI 内部只显示供应商净成本（无佣金）。

- 道旅 RollingGo → **奢隐**
- LiteAPI / Nuitée → **海外优惠价**
- Trivago → **海外公开价**
- FlyBest → **高端权益价**
- 携程问道 → **携程问道**
- Directrate → **完全隐藏**：不为普通用户调用，不显示名称、积分、估值、占位行或不可用提示，也不计入展示的渠道数。

- 沿用现有权限实现：`profiles.role='admin' AND account_status='approved'` 才是管理员；`has_feature('travel.raw_price')` 才进入内部视图；未批准账号拒绝；权限 RPC 读取失败直接 503，不返回内部数据。没有给员工授予 admin，也没有批量修改账号。
- 客户报价不读取内部原价：员工/管理员的旧单渠道报价由服务端返回的 `customer_total_price` 锁定，新多源报价由内部结果里的 `customer_quotes` 提供。**手动修改对客总价只保留在旧的 customer_reference 流程；内部原价方案上的修改会被忽略。**
- 旧单渠道的客户视图不再渲染“（内部）”比较表、佣金列和生成客户报价按钮；普通用户只看到对客房型卡片。
- AI 历史里的旅行消息不再回灌给模型（`assistantModelContext` 统一排除 `travel_results`，并清空该对话的滚动摘要），避免后续摘要记住原价或佣金。
- 历史回放：服务端迁移和触发器会重写旧的/internal 旅行历史；不是靠 CSS 隐藏。降权后旧原价/佣金内容已被替换为“请按当前权限重新查询”的占位。
- 切换账号继续使用第六轮的账号隔离与缓存清理；旅行比较选择按 `account_id + conversation_id` 区分。

**上线前提醒**：`travel.raw_price` 会让持有者看到 FlyBest 佣金字段以及 LiteAPI 供应商净成本，请先核对现有持有人名单，不要批量授权。

## 3. 按产品/渠道定价（服务端唯一规则）

| 产品/渠道 | 对客显示名称 | 管理员和员工内部看到 | 普通用户/对外报价 | 规则 |
| --- | --- | --- | --- | --- |
| Trivago 酒店 | 海外公开价 | 公开价 1,000 | 1,000 | 公开价不加价 |
| Skiplagged 酒店 | 公开住宿价渠道二（沿用） | 公开价 1,000 | 1,000 | 本轮未提及，沿用既有零加价 |
| FlyBest 酒店 | 高端权益价 | 房价 3,000、权益、取消条款，另列佣金 300 及结构化比例 | 房价 3,000、权益、取消条款 | 房价不加价，保留权益，隐藏佣金及比例 |
| 道旅 RollingGo 酒店 | 奢隐 | 渠道参考价 1,000 | 1,070 | 渠道参考总价 +7% |
| LiteAPI / Nuitée 酒店 | 海外优惠价 | 供应商净价即成本 1,000 | 1,070 | 净价采购、无佣金返点；全程净成本 +7%，不认零售价为成本 |
| Directrate 积分 | 完全隐藏 | 积分、现金补差及明确标记的内部估值 | 不为普通用户调用；不显示名称、积分、估值、占位行或不可用提示，不计入展示渠道数 | 沿用 |
| 携程问道 | 携程问道 | 标明来源的原始参考摘要 | 名称保持原样；沿用现有查询和原文可见权限 | 本次仅确认名称 |
| 所有机票（Kiwi、Skiplagged） | 机票渠道（沿用） | 公开价 1,000 | 1,000 | 零加价，按产品优先 |
| Viator 活动 | 活动渠道（沿用） | 公开价 1,000 | 1,070 | 暂沿用 7% |
| MyTour / Trip Deals | 不生成报价 | 前者只辅助识别，后者仅探测/暂停 | 不生成报价 | 沿用 |

- 实现位置：`travel-pricing.ts` 的渠道规则；`travel-comparison.ts` 的 `buildInternalHotelOffer` / `buildCustomerHotelOffer` / `customerHotelTotal` 等函数。
- 服务端统一映射在 `travel-pricing.ts` 的 `CUSTOMER_TRAVEL_CHANNEL_LABELS` / `customerTravelChannelLabel`；内部 `channel_id` 和内部标签保持不变。覆盖旧道旅单渠道入口、多渠道比价的 rows / 可比组 / 客户报价、AI 回复和卡片表格、历史回放及报价预览/复制/导出。客户端 `public/travel-channels.js` 只对 `customer_pricing===true` 的历史/旧响应做显示名归一化、移除 Directrate 行与组，并对旧卡片中的房型/床型/餐食/取消/权益/价格说明做同口径对客文本清理；`public/app.js` 对报价预览中的房型、餐食、取消和权益再做一次清理。
- 只有道旅和 LiteAPI 酒店按上述口径加价一次；同一报价对象重开、复制、导出不会再次计价（锁价方案只读取 `customer_total_price`）。Skiplagged、机票、Viator 沿用各自既有规则；未知渠道默认不对客输出。
- 普通用户的模型工具 schema 不再携带内部渠道 enum、内部标签映射或 Directrate 专用字段；客户视图回显和写入历史的工具参数会把内部渠道名归一化为对客名称、丢弃 Directrate/辅助渠道请求。模型工具结果与浏览器响应均不含内部渠道 ID。
- 总价是权威值：`stayMoneyViews` 先确定全程总价，再反算“全部房间每晚”和“每间每晚”；尾差留在总价。2 间 × 3 晚 × 1,000 = 6,000；供应商已经返回总价时不再乘间夜数。
- **LiteAPI 净价采购（第三次返工）**：只读取明确的净价字段——房型级全程净总额 `netTotal` / `net_total` / `totalNet` / `total_net`，以及房间分项 `netPrice` / `net_price` / `netTotal` / `net_total`（数字、金额对象或带币种字符串均可，币种统一规范化，`RMB=CNY`）。`offerRetailRate`、`retailRate.total`、`commission` 等零售或佣金字段**永远不作为成本**，也不会再计算 `含佣总价 − 佣金`。
  - 以有明确范围的房型全程净总额为准。分项只有在每个 rate 都有净价、rate 数量等于房间数、`occupancyNumber` 唯一覆盖 `1..rooms`、币种一致且分项和与净总额一致时才可用于交叉核对；没有总额时才允许按覆盖完整的房间分项求和。不能只取第一条 rate 当全单，也不能无条件乘间数。
  - 净价金额缺失/非正数/非有限数、总分冲突、分项覆盖不全或重复、币种不一致或任何来源币种冲突，都会得到 `netKnown=false`、无确定总价，内部价格说明提示“待核价”，客户 offer 为空且不生成 `customer_quotes`；不会回退到零售价或佣金推算。
  - **金额字符串严格解析**：只接受完整、可核实的格式，例如有限数字、纯数字字符串、US 千分位 `1,000.00`、EU 千分位 `1.000,00`、空格千分位 `1 000,00`、带一致币种的 `USD 1000` / `¥1,000` 等；不会截取第一个数字或把歧义分隔符猜成小数。内嵌币种（如 `"USD 1000"`）与外层/容器币种（如 `currency:"CNY"`）不一致时直接判币种冲突并待核价，外层币种不得掩盖内嵌币种；`"1.000,00"`/`"1 000,00"` 这类可可靠识别的 EUR 金额按 EUR 1,070 处理，无法可靠识别则待核价。LiteAPI 使用独立严格解析器，没有修改通用 `parseLocalizedAmount`，不影响其他渠道的文本解析。
  - 单间示例：`roomType.netTotal=1000`、`rate.netPrice=1000`、无任何零售字段 → 内部成本 1000，对客 1070。两间示例：`roomType.netTotal=2000`、两条 rate 的 `occupancyNumber` 为 1/2 且各 `netPrice=1000` → 内部总成本 2000、对客总价 2140、每间每晚 535、预计差价 140（`customer_quotes` 与对客视图一致）。
  - 内部 `buildInternalHotelOffer` 对 LiteAPI 只保留净价成本/`net_total`/`net_known`，不输出 `gross_total` 或任何 `commission_*` 字段；`public/travel-channels.js` 的 LiteAPI 内部卡片不再显示“含佣总价/佣金未提供/减佣金”，佣金列显示“不适用（净价采购）”，价格说明显示“净价成本”。
  - **字段边界**：`netTotal` + `netPrice` + `occupancyNumber` 是本地模拟契约；真实 LiteAPI/Nuitée 回包的净价字段名、净额覆盖范围和 occupancy 语义仍待脱敏回包或供应商说明核实，部署后必须用真实账号复核，不能把模拟字段当作供应商已确认字段。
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
- 普通用户视图不调用 Directrate/Ctrip；不显示积分估值或携程原文。LiteAPI 客户视图只显示“海外优惠价”对客净价，不携带净成本/净价拆分或任何佣金字段；FlyBest 佣金仍仅内部可见。
- 多源卡片渲染器在 `result.customer_pricing===true` 时隐藏内部佣金列、内部对比按钮和客户报价入口；管理员/员工内部卡片才显示渠道定价口径和客户报价按钮。

### 4.3 沙盒

- LiteAPI 只要 payload 的 `sandbox`/`isSandbox` 或 Key 以 `sand_` 开头任一命中，就标记 `isSandbox=true`。
- 日常内部查询、客户视图、客户报价都不会返回沙盒报价；对应行显示不可用并说明测试凭据不可用于日常查询。内部和客户结果都不会出现 429.01、24.27、404.74 或 433.07。
- 只有显式管理员测试开关（`allowSandboxTest:true`，非客户视图）才返回沙盒价，并带 `is_sandbox=true` 与明确测试提示；沙盒永不进入客户报价或可比组。

### 4.4 FlyBest 对客文本与权益（第二次返工 P0/P1）

- FlyBest 对客文本统一清理：房型名、套餐名回退、餐食、床型、权益、取消条款。含 commission/佣金/返佣/净价/成本/供应商/内部使用、供应商品牌、百分比比例（取消条款允许普通取消费百分比）等无法可靠分离的文本，房型用“房型信息待核实”、床型用“床型待核实”、餐食用“餐食以确认单为准”、取消用“取消条款以确认单为准”，权益直接过滤；不再把套餐名当作对客房型名。内部结果保留原始供应商文本和结构化佣金（金额、比例、基数、币种）。
- 返工测试夹具：房型 `Deluxe Room - Commission 10%`、房费 3,000、佣金 300、权益含 `USD 100 酒店消费额度`；经过真实 FlyBest 适配器到 `runTravelHotelComparison` 后，普通用户 `rows[].offers[].room_name` 与员工的 `customer_quotes[].room_name` 均为安全占位，房价仍 3,000；内部 structured commission 仍为 300/10%。
- FlyBest 权益会进入员工 `customer_quotes[].perks`。`public/app.js` 的报价预览、纯文本/复制、文本导出和图片均包含“权益”行，并再次过滤旧方案里可能残留的佣金/供应商文本；普通用户结果和模型输入、响应、工具历史记录、员工对客报价均无佣金或供应商信息。旧 customer-safe 多源历史卡片在 `public/travel-channels.js` 显示前也按同口径清理房型/床型/餐食/取消/权益/价格说明，并继续按公开渠道名称显示。

### 4.5 旧道旅房价工具与旧客户历史（第三次返工）

- 旧单渠道 `get_travel_hotel_rates` 的客户模式统一在服务端 `shapeTravelRateResult` 清理房型、套餐、床型、餐食和取消条款：`roomName='Deluxe Room - Commission 10%'`、`ratePlanName='RollingGo B2B'`、床型/餐食/取消含佣金或供应商文本时，对客分别替换为“房型信息待核实”“套餐信息待核实”“床型待核实”“餐食以确认单为准”“取消条款以确认单为准”（取消条款仍允许正常扣费百分比）。旧价格只加 7% 一次，客户价格牌/模型工具结果/浏览器响应和历史都不含原始内部文本；内部 `customerTravelPricing=false` 保持原始字段和原价。
- `travelToolResultForModel` 继续移除预订/图片等内部字段，`travel-customer-pricing.ts` 的客户形态清理发生在进入模型之前。旧 customer-safe 单渠道历史在 `public/travel-channels.js` 显示前也会清理 `rates[]`；员工从内部旧原价方案生成客户报价时，`public/app.js` 的 `currentTravelQuoteView` 再用同一口径清理房型/餐食/取消，预览、复制、导出和图片只输出对客安全文本。
- 旧道旅房价提示不再把参考均价称为“含税参考均价”：供应商只返回券前参考价，不提供税费依据；统一写明“税费口径未标明，需核实”。内部/对客卡片的税费都显示未知，不参与严格最低价。

### 4.6 LiteAPI 多间房条件、房间明细与取消阶梯（第四次、第五次返工）

- 一个 `roomType` 可能包含每个房间一条 rate 记录。房型名（`name`）、餐食（`boardName`/`boardType`）和取消条款在所有房间完全一致时才保留当前单值展示；任一字段跨房间不一致时，该字段统一变为 `各房条件不同，待核实`，取消条款冲突时 `refundable` 也变为 `null`，`rawDetails.refundableTag` 不再取首间。不会把首间房型、早餐或取消政策承诺给整单，也不会让该报价进入严格可比组。
- **房间明细覆盖独立于净价覆盖（第五次返工）**：条件/税费使用单独的 `roomDetailsComplete`——每间房恰好一条 rate，`occupancyNumber` 为 `1..rooms` 内不重复整数且覆盖全部编号（单间允许缺省或编号 1）。净价核对/求和仍使用更严格的 `coverageComplete`（还要求每间都有净价）。缺失一间、编号重复、编号越界时，缺依据的房型/餐食/取消条件显示 `各房条件不同，待核实`，`taxIncluded`、`refundable` 返回 `null`，不进入严格可比组；但供应商明确的全程净总价仍可保留为净成本（如 CNY 2,000→对客 2,140、每间每晚 535）。反过来，编号 1/2 完整但两条 rate 都没有分项净价时，只要全程净总价可信，仍保留完整房型/餐食/取消条件和税费依据，不会因为净价覆盖判定而误伤为待核实。
- **取消政策先比较完整阶梯再生成摘要（第五次返工）**：`cancellationFromLiteApi` 对退款标记和**全部** `cancelPolicyInfos` 的每一档时间、金额、币种、计费类型生成结构化签名（非对象项也计入无效档位）；跨房间任一档不同（包括第三档金额不同、仅计费类型不同、退款标记不同）都判为取消条件冲突并返回 `refundable=null`。展示只摘取前两档；完整政策超过两档时追加 `还有 N 档取消条款待查看`，提示摘要不是全部取消条款。三档完全一致时保持 `refundable=true` 并保留该提示。
- 判断与 rates 顺序无关：调换两间 rate 的顺序得到相同结果。单间、各房间条件相同的多间保持原展示。冲突标记、长政策提示随内部结果、员工 `customer_quotes`、普通用户结果、AI 模型工具结果、卡片、报价预览/复制/导出/图片一致传播；服务端/客户端客户文本清理在做 NFKC 安全匹配后保留原文标点，中文冲突标记不会变成英文逗号。

## 5. 酒店匹配、人数与金额（P1）

- `hotelNameMatchScore` 不再删除“酒店/饭店/度假村/府邸”等语义词，并加入物业类型冲突判断：`广州瑰丽府邸` 与 `广州瑰丽酒店` 不匹配。
- `decideHotelMatch` 用于 LiteAPI 等身份查询：即使只返回一家也校验名称与城市；多个相近候选而无法唯一确定时返回 needs_input 人工确认，不自动选第一；优先使用调用方提供的已确认 `providerHotelId` 提示。
- 人数/年龄/间数/晚数在入口严格校验；超出单渠道能力时返回 needs_input 提示，不静默 clamp。儿童必须提供与人数一致的年龄数组。
- Trivago/Skiplagged 酒店价格保留供应商总价优先；供应商没有总价时按渠道既定的夜间价回退，并标记 `total_is_estimate`。Skiplagged 仅搜索页起价没有总价时不给客户生成总价。
- 税费口径必须由明确布尔字段支撑：LiteAPI 每个 rate/每个房间都必须有非空的 `taxesAndFees` 数组，且每个税费项的 `included` 必须是布尔值；显式 `included=true` 才为含税，全部明确 `included=false` 为未含税，任一房间空数组、缺列表、缺 `included` 或任一房间未声明都返回 `taxIncluded=null`（未知），不判作含税。空数组不再因 `every()` 真空为真而把整单判为含税；顺序调换后结论一致。未知税费 offer 不进入严格最低价可比组。
- RollingGo（道旅）响应没有税费字段/依据，`travel-comparison.ts` 不再固定写 `taxIncluded:true`，改为 `null`（未知）；旧单渠道工具提示同步改为“参考均价（税费口径未标明，需核实）”。Trivago/Skiplagged 等无税费依据的渠道继续为未知。
- 可比组要求同酒店、日期、入住人数/间数、币种、价格口径、房型、床型、早餐份数（无早/单早/双早/未知不混组）、税费、权益、退款截止时间、扣款/取消条件全部明确且一致；库存未确认、is_on_request 非明确 false、沙盒、积分/自然语言估值不进组；至少两个不同渠道；排序以总价为准。内部不同价格口径（渠道参考价/公开价/净价/权益价）不混排为同一最低价。
- 其他渠道缺少床型/餐食/税费/取消截止等真实字段时并列展示并说明缺项，不伪造字段或承诺最低。
- FlyBest 当前工具未核实儿童人数和年龄字段：携带儿童（`children>0` 或提供 `child_ages`）时，在 MyTour 酒店身份查询和 OAuth 刷新**之前**停止该渠道，返回 needs_input，明确提示当前不支持携带儿童，不生成报价、不进入可比组、不产生客户报价；纯成人查询保持正常。MyTour 被停用时的既有拦截仍保留。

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
- **未设置 vs 明确关闭（第二次返工）**：`travel_channel_settings` 新增 `preference_configured boolean not null default false`。只有管理员保存偏好（`upsertPreferenceRows`）写 `true`；`recordTravelChannelObservations`、`testResultRow` 的查询/连接测试 upsert 只更新各自遥测列，使用真实的 `ON CONFLICT DO UPDATE` 部分更新，不触碰 `enabled/is_default/preference_configured`。合并时无该标记的行当作“未设置”，沿用渠道目录默认；标记为 true 且 `enabled=false` 才是管理员明确关闭。SQL 的 `enabled/is_default` 默认 false 只用于新插入行的安全默认，不再把诊断首次插入误判成“明确关闭”。
- 升级回填：迁移添加列后，把 `updated_by is not null` 的旧行标为 `preference_configured=true`（第一次返工中管理员保存会写 `updated_by`，遥测/测试不写），保留已有显式开关；只由遥测/测试创建的行仍未设置。没有 `updated_by` 的旧管理员偏好需管理员重新保存一次。
- 验证覆盖：空偏好表首次合并 → 真实 `recordTravelChannelObservations` 首次插入 → 再读取仍为启用/默认参与；连续第二次查询、连接测试、管理员显式关闭后再遥测/测试、管理员显式启用、并发保存、收费渠道多次遥测后仍默认关闭（`tests/round7-rework-preferences-migration-regression.mjs`，PGlite 真 SQL）。

## 7. OAuth 版本与原子性（P1）

- `travel_channel_oauth_tokens` 与 `travel_channel_oauth_states` 都增加 `auth_version`。
- 发起授权时记录 `current token auth_version + 1`；回调换码成功后只有 `auth_version = expected - 1` 才允许更新，否则视作旧回调；首次插入遇到并发唯一冲突也视作旧回调。
- 解除授权会原子地递增授权版本、清空访问/刷新令牌并删除待回调 state；即使 state 删除有竞态，旧回调的版本 CAS 也会失败。
- 刷新令牌只在当前 `auth_version` 和旧 `access_token` 都匹配时落库；刷新期间解除授权或重新授权时，旧刷新结果被丢弃。
- 保留一次性 state、PKCE S256、动态公共客户端注册、回调前复核发起管理员仍为 approved、令牌表无客户端策略且对 anon/authenticated 撤销权限。
- **AI 工具可用性使用数据库授权**：`resolveTravelAvailability` 调用 `travelChannelStatuses` 时传入运行时读取到的 FlyBest 数据库 OAuth 状态；没有环境 `FLYBEST_ACCESS_TOKEN`、数据库有未过期有效令牌且管理员已启用 FlyBest 时，模型能看到并实际调用 `compare_travel_hotels`。令牌解除（无有效访问令牌）或管理员停用后工具列表隐藏、模型强制调用被拒绝且无供应商外呼。有效令牌只在 FlyBest 被选中并预检通过后按需使用，未过期时不刷新；刷新仍只在需要时懒执行。
- 真实 handler 行为测试（`tests/round6-agent-tool-loop-regression.mjs`）覆盖员工/管理员内部与普通用户的可用性差异，并断言模型收到的工具列表、调用结果、数据库令牌使用、无 token endpoint 请求以及历史记录不含佣金/内部渠道 ID。

## 8. 权限与只读

- 管理接口对管理员、员工（含只有 `settings.manage` 的非管理员模拟）、普通用户、未批准管理员、未批准普通用户分别做请求级测试；非管理员全部 403，profile 读取失败 503，缺少 Bearer 401。
- 员工/普通用户不能保存渠道、测试、启停或读取 OAuth 令牌；令牌表没有客户端 SELECT 权限。
- 旅行工具只调用只读搜索/详情/价格工具，不锁价、不预订、不占位、不支付、不取消、不写订单/财务；已有第六轮“明确发起并确认”的录单流程不变。

## 9. 验证结果

### 9.1 本地模拟（全部通过）

- Node 单测：`60/60`，零跳过（第二次返工 58 项基础上增加第三次返工行为测试）。
  - 新增 `tests/round7-rework-permission-oauth-regression.mjs`：管理员/员工/普通用户/未批准账号的真实请求处理器、管理接口 403/503、连接测试不隐式启用、OAuth state 单次/过期/管理员降权/解除后旧回调/重授权后旧回调/刷新期间解除授权。
  - 新增 `tests/round7-rework-pricing-isolation-regression.mjs`：每个渠道的定价断言、2 间×3 晚×1000=6000、总价权威与尾差、LiteAPI 净价成本/无佣金、FlyBest 佣金/权益过滤、酒店身份错店/歧义、对客字段白名单、沙盒隔离；第二次返工加入 `Deluxe Room - Commission 10%` 夹具、房型/套餐回退/餐食/床型/取消/权益清理、USD 100 权益进入员工客户报价、儿童在 MyTour/OAuth 前阻止及纯成人对照；第三次返工改为净价采购夹具（404.74 净总价等）。
  - 新增 `tests/round7-rework-preferences-migration-regression.mjs`：PGlite 执行真实迁移后，用真实 `recordTravelChannelObservations` 首次插入再读取，验证未设置仍启用、明确关闭保持关闭、连接测试、连续查询、并发保存、收费渠道始终默认关闭。
  - 新增 `tests/round7-rework-customer-labels-regression.mjs`：服务端渠道名称映射与价格规则，默认查询/点名查询/全部渠道/无结果，普通用户、员工内部、管理员内部及两者生成的客户报价，Directrate 客户完全隐藏（不调用/无占位/提示/计数）而内部积分仍可见，LiteAPI 供应商净价作为成本 +7%、佣金字段被忽略。
  - 新增 `tests/round7-rework03-liteapi-net-regression.mjs`：纯净价响应（无零售字段）、单间 1000→1070、两间总额 2000→客户 2140（每间每晚 535、差价 140）、每间净价不等且可核对总额、无总额时仅在完整覆盖时求和、缺失/重复 occupancy/币种冲突/总分冲突/零售与佣金-only 等 8 种待核价状态、含税/未含税/缺 included/空列表/部分房间未知、未知税费不参与严格最低价。
  - 新增 `tests/round7-rework03-legacy-rates-regression.mjs`：旧道旅房型/套餐/床型/餐食/取消的服务端清理、7% 只加一次、内部原始文本保留、`travelToolResultForModel` 后仍无内部文本与预订链接。
  - 扩展 `tests/round6-agent-tool-loop-regression.mjs`：真实 AI handler 下验证数据库 OAuth 令牌参与工具可用性、模型实际调用 `compare_travel_hotels`、员工/管理员内部 Directrate 积分、普通用户隐藏与强制调用拒绝、客户工具 schema/参数/历史不含内部渠道 ID；第三次返工新增旧 `get_travel_hotel_rates` 对客响应/模型输入清理与内部原文保留场景。
  - 新增 `tests/round7-rework-security-regression.mjs`：HTTP/JSON-RPC/工具/嵌套业务/OAuth 错误中的测试凭据不落入结果、模型输入、工具记录、审计或遥测；全局/管理员停用与配置读取失败时外呼为 0。
  - 既有 53 项安全/回归断言保留并更新通过。
- SQL 行为（PGlite 隔离数据库）：四组脚本全部通过；验证 `enabled/is_default/preference_configured` 默认 false、升级时管理员旧偏好回填、OAuth 版本列、RLS/令牌权限、旧旅行消息/工具记录重写、新内部记录脱敏、customer-safe 记录保留；新增普通会话缺 `travel_results` 键/空数组/普通记账消息的摘要与 metadata 保留、仅真实旅行工具记录仍清理、迁移重跑幂等且脱敏占位稳定。
- 浏览器（Edge headless）：
  - 第七轮专用脚本通过：11 渠道、四种独立状态、Secret 名称弹窗、保存/测试/授权跳转、测试可能收费的确认、桌面/390px 无溢出、三类多源卡片；新增客户/旧历史渠道名称归一化、旧卡片佣金/供应商文本清理、Directrate 行与含隐藏渠道的可比组过滤、内部保留积分渠道标签断言。
  - 原有全量浏览器 E2E 通过：旧单渠道卡片、客户报价白名单/复制/导出/图片/草稿、订单保存、批量导入、账号切换、AI 草稿与拒绝对象保护；新增 FlyBest 客户报价（房型占位、3000 总价、USD 100 权益）在预览/复制/导出文本/图片中的断言和重开不二次加价断言；第三次返工新增 LiteAPI 两间 2140 报价（535/间/晚）、旧道旅员工客户报价安全占位、旧 customer-safe 单渠道历史卡片清理，均在预览/复制/导出/图片中验证。
- `tsc -p tsconfig.round6.json`、`tsc -p tsconfig.round7.json` 均通过。
- Edge 入口（`admin-travel-channels/index.ts`、`travel-channel-oauth/index.ts`）使用 Deno shim 严格类型检查通过；入口语法检查通过。**入口本身没有在真实 Deno/Supabase 运行时执行**；request-level 测试是 Node 直接调用 `handler.ts`。
- `git diff --check` 通过。

### 9.2 真实只读联调

- 第二次、第三次返工均没有新增真实供应商、真实 OAuth 或真实模型联调；本节记录的是第一次返工后留存的免 Key 公共只读证据，不能替代后续部署后联调。第一次返工后再次执行免 Key 公共只读查询（合成日期/人数，无凭据、无预订/支付）：Trivago、Skiplagged 酒店、Skiplagged 机票、Kiwi、Viator、MyTour 最终一次全部成功（Trivago 2 个报价、Skiplagged 酒店 16 个、Skiplagged 机票 3 个、Kiwi 3 个、Viator 3 个、MyTour 1 个身份匹配）。重试过程中曾遇到公共 MCP 的 429 限流，随后重试成功；安全错误提示没有泄露供应商文本。结果保存在仓库外 `E:\hotelmanage-round7-evidence\rework-live-adapter-check.json` 与 `.log`；脚本为同目录 `rework-live-check.mjs`。
- 额外用公开 Trivago 接口核对多间口径（2027-03-15→17，Rosewood Guangzhou，2 间）：`price_per_night` 从 1 间的 29,879 变为 2 间的 59,758，`price_per_stay` 从 59,758 变为 119,516，证明返回的夜间价/总价覆盖全部房间；因此 Trivago 缺少总价时用 `nightly × nights`（不再乘 rooms）是正确回退，展示的“每间每晚”由总价反算。Skiplagged 详情同时存在 `pricePerNightInDollars` 与 `totalPriceInDollars` 时优先使用供应商总价，只有夜间价时以 `nightly × nights` 回退；搜索页只有起价时不给总价。
- 返工前曾成功的免 Key 查询仍保留旧证据：Trivago、Skiplagged 酒店/详情、Skiplagged 机票、Kiwi、Viator、MyTour。

### 9.3 尚未验证（必须如实告知上线负责人）

- **第二次、第三次返工的真实 OAuth、真实供应商（含 FlyBest 权益字段、LiteAPI 净价/多房 occupancy/税费字段）和真实模型联调均未执行；本次复审的通过数全部来自本地模拟、真实 handler 控制模型、PGlite 或 Edge headless 浏览器。**
- **未部署，未在生产 Supabase 执行迁移，未在真实 Edge Function 运行时执行管理接口/回调。**
- **LiteAPI、Directrate、携程问道未做真实密钥调用。** 金额、身份、错误隔离均由模拟响应验证；真实 LiteAPI 回包的净价字段名、净额覆盖房间/间夜范围、occupancyNumber 语义、税费字段与计费单位仍需部署后用测试账号核对。`netTotal`/`netPrice`/`occupancyNumber` 是本次本地模拟契约，不代表供应商已确认字段。
- **FlyBest OAuth 完整真实授权未完成。** PKCE/注册/换码/版本原子性由模拟请求测试；真实 FlyBest 返回的佣金字段名、币种、比例/基数结构尚未真实观察，当前只按结构化试探字段解析，不能把模拟字段当成供应商已确认字段。
- **FlyBest 首次真实 rate 返回结构**仍需人工核对；仅无结构文本时返回 reference_text，内部可见、对客不转发。
- **Trip Deals 官方工具列表仍为空**，只验证真实握手和“重新检测”。
- **真实模型调用新工具的完整对话未验证**；新工具 schema、路由、prompt 和真实 AI handler 的旧工具路径由单测/Node 控制模型测试覆盖，没有使用真实 `AI_API_KEY` 跑模型工具选择。
- 生产供应商价格单位/计费（LiteAPI 净价/税费字段与多房口径、Directrate credits、问道额度、FlyBest 权益价含税与取消截止）需要部署后实测确认。
- PGlite 与生产 Supabase Postgres/RLS/触发器在并发和权限细节上可能仍有差异。
- 供应商实际返回的 OAuth client/refresh token 可能轮换；代码按版本 CAS 处理，但没有真实并发授权演练。

## 10. 上线步骤（审核后执行，当前未执行）

1. **部署前向业务负责人明确说明**：执行迁移 `supabase/migrations/20261231100000_travel_channel_management.sql` 会把现有内部旅行历史（`assistant_messages.metadata` 中**非空** `travel_results` 数组，或会话存在实际旅行工具调用记录）**永久改写为脱敏占位**，原内部价格/佣金/供应商文本不再可回放；普通会话缺键/空数组/普通记账消息不受影响，customer-safe 记录保留。执行前必须按现有流程完成数据库备份，并准备恢复方案：优先整库/相关表备份恢复；至少保留 `assistant_messages`、`assistant_tool_calls`、`assistant_conversations` 与 `travel_channel_settings` 的迁移前快照，必要时恢复到独立 schema/临时库核对后再回导。该迁移可重跑，但已脱敏的内部历史不会因重跑恢复原文。
   - 迁移同时新增 `preference_configured`，并只把旧 `updated_by is not null` 的管理员偏好行回填为已配置；遥测/测试创建的行保持未设置。没有 `updated_by` 的旧管理员显式偏好需在上线后由管理员重新保存。
2. 重新部署 `ai-accounting`（客户渠道名称/价格映射、FlyBest 文本清理与权益、儿童阻止、数据库 OAuth 工具可用性都在该函数内）。
3. 部署 `admin-travel-channels`（保持 JWT 校验）。
4. 部署 `travel-channel-oauth --no-verify-jwt`（公开回调）。
5. 管理员登录 → 设置 → AI 渠道管理：
   - 核对每个渠道的“已配置 / 测试结果 / 启用 / 默认参与”；
   - 逐个测试时注意 Ctrip 等可能计费的提示；
   - FlyBest 点“登录授权”，完成邮箱验证后刷新并测试；
   - 明确启用并设置默认参与后再开始普通 AI 查询。**计费渠道未设置偏好时默认关闭，不会自动消耗额度。**
6. 核对哪些账号持有 `travel.raw_price`（现在会看到 FlyBest 佣金以及 LiteAPI 供应商净成本），不要给员工授予 admin。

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
- FlyBest 当前不支持携带儿童查询（未核实供应商字段）；系统会在查酒店身份和刷新 OAuth 前停止并提示，不会生成只算成人的报价。后续若供应商确认字段，需要补真实字段映射和回归。
- LiteAPI 当前只信任显式 `netTotal` / `net_total` / `totalNet` / `total_net`（房型全程净总额）和 `netPrice` / `net_price` / `netTotal` / `net_total`（房间分项）以及 `occupancyNumber` 覆盖信息，这是本地模拟契约；真实供应商若使用其他字段名或 occupancy 语义，系统会保守显示“待核价”而不是猜成本。上线后需用脱敏真实回包补充字段映射与回归。
- RollingGo、Trivago、Skiplagged 等没有明确税费字段的渠道，税费口径一律保持未知，不进入严格最低价可比组；旧单渠道房型参考价也不再把税费写成含税。跨渠道最低价仍受库存、税费等字段缺失限制，保留并列展示。
- 第三次返工的客户端清理可改善旧 customer-safe 历史卡片的显示，但已经持久化的旧原始 metadata 若含不安全文本，仍需要在备份后做数据清理/重新查询或迁移；客户端显示清理不能替代数据库处置。
- `preference_configured` 依赖管理员保存时写入 `updated_by` 区分旧偏好与遥测行；升级前仅由遥测/测试写入、从未被管理员保存过的行会被当作未设置，管理员如曾用旧版本隐藏设置但数据库没有 `updated_by`，需重新保存一次。
- Directrate 积分仍仅内部参考，不进入对客报价和最低价组；Ctrip 问道原文仅内部可见。
- 真实模型调用新工具、真实付费渠道金额、真实 OAuth 和供应商计费单位尚未验证，不以本地模拟通过代替真实验收。
