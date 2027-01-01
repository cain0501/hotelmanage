# 第八轮 DS → Codex 数据协议

更新时间：2026-12-31（Asia/Shanghai）。

本协议是 [第八轮需求](round8-smart-pricing-and-ui.md) 第 4 节的可实现版本，保留现有 `hotel_channel_comparison`、`rows`、`offers`、`comparable_groups`、`customer_quotes` 的含义，只做向后兼容的增量字段。字段改名必须先同步；`public/` 不在 DS 分支修改。

## 1. 入口与传输

### 1.1 直接询价 / 进度流

服务端提供 `POST /functions/v1/ai-accounting`，登录方式和其它 AI 功能一样使用 Supabase 用户 JWT。新增 mode：

```json
{
  "mode": "travel_quote",
  "request_id": "客户端可选，建议 UUID；未提供则服务端生成",
  "conversation_id": "当前会话 ID，可省略或为 null",
  "refresh_channels": ["trivago"],
  "query": {
    "hotel_name": "Rosewood Guangzhou",
    "city": "Guangzhou",
    "country": "CN",
    "check_in": "2027-03-15",
    "check_out": "2027-03-17",
    "adults": 2,
    "rooms": 1,
    "children": 0,
    "child_ages": [],
    "currency": "CNY",
    "room_keyword": "双卧",
    "channels": ["trivago", "skiplagged"],
    "directrate_chain": "marriott",
    "directrate_hotel_code": "12345"
  }
}
```

- `query` 的字段与 `compare_travel_hotels` 工具参数同名；`channels` 仅用于用户明确点名，普通默认查询不要传。
- `query` 在拼接默认值前先做严格校验：`rooms` 1-10、`adults` 1-16、`children` 0-8、儿童年龄 0-17 且必须为整数；`channels` 最多 10 个且未知渠道名直接 400；`currency` 必须为三位 ISO 代码。越界值、非整数、超长渠道列表等不会被静默夹到上限。
- `refresh_channels` 可选，仅内部字段，用于“刷新该渠道”场景：值为内部 `channel_id` 数组，命中的渠道跳过本次短缓存并重新取价，不影响其它渠道；客户视图可传但客户渠道无法借此访问未授权的内部渠道。
- 响应为 `text/event-stream`，每个事件一行 `data: <JSON>\n\n`，不使用命名 `event:` 字段，事件类型在 JSON 的 `type`。心跳使用 SSE 注释 `: keepalive\n\n`。
- 需要有效登录、已审核账号和 AI 使用权限。普通用户（没有 `travel.raw_price`）得到客户裁剪结果；有权限的管理员/员工得到内部结果。权限读取失败、无可用对客渠道或参数无效时，在开始流之前返回普通 JSON 错误（HTTP 400/401/403/503）。
- 直接询价不经过模型，不产生 AI 回复文本。Codex 可在对话中直接调用该 mode 展示真实分批进度，再把完成结果作为该条消息的旅行卡片；模型聊天路径仍返回相同最终 `hotel_channel_comparison` 结构（见 1.2）。

### 1.2 模型工具路径

`compare_travel_hotels` 的工具结果继续使用 `travel_reference.kind = "hotel_channel_comparison"`，最终结构与直接询价的 `query_completed.result` 相同（内部或客户裁剪取决于当前用户权限）。模型路径目前是一次性返回最终快照；直接询价 mode 提供真实分批事件。两者共用同一套渠道规划、适配器、价格、权限和稳定标识实现。

### 1.3 短缓存与并发合并

- 直接 `travel_quote` 入口对成功、非沙盒的渠道取价结果做**实例内**短缓存，默认 TTL 10 分钟、上限 500 条；缓存仅存在于当前 Edge worker 内存，实例重启或换实例后不保留，跨实例不共享，也不持久化。
- 缓存 key 包含调用者账号与内部/客户视图（`scopeId`）、渠道及配置状态、酒店/日期/入住人数/间数/儿童/币种/筛选/渠道点名与酒店资料资格字段。不同账号、内部与客户视图、不同查询条件互不共享。
- 同一 key 的并发请求会合并为一次供应商调用，后到者复用同一 Promise；失败的调用和沙盒结果不缓存。
- 模型工具路径不做跨请求短缓存（`ttlMs: 0`），只保留并发合并，避免聊天上下文中的旧价被长时间复用；`ttlMs<=0` 时不读取任何已写入的缓存条目。
- 缓存命中时仍返回完整 `row`，内部行 `cache_hit: true`、`planning.cache.hits` 记录渠道 id，`retrieved_at` 为实际取价时间，不是本次点击时间；`planning.cache.misses` 记录本次实际发起的渠道。客户版不下发 `cache_hit` 或 `planning`。
- `refresh_channels` 只删除并刷新指定内部渠道，其它渠道仍可复用缓存；缓存只是成本优化，不是价格库存保证，下单前仍须重新确认。

## 2. SSE 事件

所有事件都含：

| 字段 | 类型 | 含义 |
|---|---|---|
| `type` | string | `query_started`、`channel_started`、`channel_result`、`query_completed`、`query_error` |
| `request_id` | string | 本次请求标识，所有事件相同 |
| `conversation_id` | string \| null | 回显会话标识；同一会话隔离由客户端使用该字段完成 |
| `seq` | integer | 从 1 递增，按服务端实际写出顺序 |
| `at` | ISO string | 事件产生时间 |
| `customer_pricing` | boolean | `true` 表示本流为客户裁剪版 |

事件顺序：先 `query_started`；每个实际执行的价格渠道先 `channel_started`，完成或失败后 `channel_result`；最终必须 `query_completed`。预检失败、不适用、未请求的渠道不会产生 `channel_started`；若它仍在本次选定范围内但预检失败，可直接产生空的 `channel_result`。不适用/未选中的渠道只在内部 `query_started.plan.skipped` 说明，不占 `rows`。单渠道失败不影响其它渠道，`query_completed.result` 一定包含已返回的其它行。

### 2.1 `query_started`

```json
{
  "type": "query_started",
  "request_id": "r8-demo-001",
  "conversation_id": "demo-chat",
  "seq": 1,
  "at": "2027-01-01T00:00:00.000Z",
  "customer_pricing": false,
  "query": {
    "hotel_name": "Rosewood Guangzhou",
    "city": "Guangzhou",
    "country": "CN",
    "check_in": "2027-03-15",
    "check_out": "2027-03-17",
    "nights": 2,
    "rooms": 1,
    "adults_per_room": 2,
    "children": 0,
    "child_ages": [],
    "currency": "CNY",
    "room_keyword": null,
    "channels_mode": "default",
    "requested_channels": []
  },
  "plan": {
    "mode": "default",
    "requested_channels": [],
    "hotel": {
      "name": "Rosewood Guangzhou",
      "city": "Guangzhou",
      "provider_hotel_id": "rgz-001",
      "chain_code": "MC",
      "hotel_code": "12345",
      "sabre_code": "MC 12345",
      "loyalty_program": "",
      "points_eligibility": "not_applicable",
      "perks_eligibility": "confirmed",
      "eligibility_verified_at": "2026-12-31T10:00:00.000Z",
      "profile_verified_at": "2026-12-31T10:00:00.000Z",
      "profile_source": "hotel_profile"
    },
    "selected": [
      { "channel_id": "rollinggo", "channel_label": "奢隐主渠道", "role": "cash", "selection": "default_cash" },
      { "channel_id": "trivago", "channel_label": "公开住宿价渠道一", "role": "cash", "selection": "default_cash" },
      { "channel_id": "skiplagged", "channel_label": "公开住宿价渠道二", "role": "cash", "selection": "default_cash" },
      { "channel_id": "flybest", "channel_label": "权益价渠道二", "role": "benefits", "selection": "eligible_benefits" }
    ],
    "helpers": [],
    "skipped": [
      { "channel_id": "directrate", "channel_label": "积分渠道", "role": "points", "reason_code": "eligibility_not_applicable", "reason": "酒店资料已确认不适用积分兑换。" },
      { "channel_id": "ctrip", "channel_label": "独立授权渠道一", "role": "cash", "reason_code": "not_requested", "reason": "携程问道默认不自动补查。" }
    ]
  }
}
```

- `query` 客户版不包含 `channels_mode`、`requested_channels`；内部版包含。
- `plan` 仅内部版完整返回。客户版 `plan` 只有 `mode` 和 `selected: [{ channel_label, role }]`，不含 `channel_id`、`skipped`、`helpers`、资格或任何不可见渠道数量。
- `role`：`cash` 现金、`benefits` 权益、`points` 积分、`helper` 辅助。
- `selection`（内部）：`default_cash`、`eligible_benefits`、`eligible_points`、`explicit_request`、`all_eligible`。
- `reason_code`（内部）：`not_requested`、`not_default`、`disabled`、`missing_authorization`、`missing_credentials`、`unavailable`、`not_implemented`、`config_unavailable`、`eligibility_unknown`、`eligibility_not_applicable`、`missing_points_chain`、`missing_points_code`、`unsupported_conditions`、`helper_not_needed`、`customer_hidden`、`budget_not_available`。
- `helpers` 仅列出确需执行的辅助（当前只有 MyTour 身份解析）；已验证 Sabre 编码时为空。MyTour 不产生价格行。

### 2.2 `channel_started`

```json
{
  "type": "channel_started",
  "request_id": "r8-demo-001",
  "conversation_id": "demo-chat",
  "seq": 2,
  "at": "2027-01-01T00:00:01.000Z",
  "customer_pricing": false,
  "row_id": "row_demo_trivago",
  "channel_id": "trivago",
  "channel_label": "公开住宿价渠道一",
  "role": "cash"
}
```

客户版省略 `channel_id`，`channel_label` 用对客名称（如 `海外公开价`）。`at` 是实际开始时间。

### 2.3 `channel_result`

```json
{
  "type": "channel_result",
  "request_id": "r8-demo-001",
  "conversation_id": "demo-chat",
  "seq": 3,
  "at": "2027-01-01T00:00:03.000Z",
  "customer_pricing": false,
  "row_id": "row_demo_trivago",
  "row": {
    "row_id": "row_demo_trivago",
    "channel_id": "trivago",
    "channel_label": "公开住宿价渠道一",
    "status": "ok",
    "message": "",
    "retrieved_at": "2027-01-01T00:00:03.000Z",
    "latency_ms": 2000,
    "offers": []
  }
}
```

`row` 是完整的 `HotelComparisonRow`，与最终 `result.rows` 中的同 `row_id` 对象一致。客户版 `row` 没有 `channel_id`、`latency_ms`、`error_code`，并只含客户白名单 offer 字段。`status` 取值：`ok`、`not_found`、`needs_input`、`unavailable`、`disabled`、`error`、`not_applicable`。错误只给安全提示和安全错误码，不传供应商原文。

### 2.4 `query_completed`

```json
{
  "type": "query_completed",
  "request_id": "r8-demo-001",
  "conversation_id": "demo-chat",
  "seq": 8,
  "at": "2027-01-01T00:00:06.000Z",
  "customer_pricing": false,
  "elapsed_ms": 6000,
  "result": { "kind": "hotel_channel_comparison" }
}
```

`result` 是完整最终快照，包含最终 `rows`、`comparable_groups`、`reference_groups`、员工客户报价（内部）或客户裁剪字段。断线后 Codex 可保留已收到的行；重连由 Codex 决定是否发起新请求。服务端不依赖客户端定时器伪造进度。

### 2.5 `query_error`

流开始后若发生无法转成单渠道行的异常：

```json
{ "type": "query_error", "request_id": "r8-demo-001", "conversation_id": null, "seq": 1, "at": "...", "customer_pricing": false, "error": "旅行查询暂时不可用，请稍后再试。" }
```

不返回供应商正文、令牌或堆栈。

## 3. 最终 `hotel_channel_comparison`

在现有结构上增加：

| 字段 | 范围 | 含义 |
|---|---|---|
| `rows[].row_id` | 两者 | 本次结果内稳定的行标识；使用每次请求随机盐生成的不透明哈希，跨请求不可关联，不解析、不跨请求拼接内部渠道 |
| `rows[].match_summary` | 两者 | 该渠道本次返回的匹配统计：`total_offers`、`matched_offers`、`returned_offers`、`room_type_count`、`matched_room_type_count`、`returned_room_count`、`truncated`、`keyword`、`keyword_matched`、`fallback_used`；关键词未命中时 `keyword_matched=false` 且 `fallback_used=true`，保留全部方案。空/失败响应且无返回方案时 `keyword_matched=null`、`fallback_used=false`，不冒充关键词未命中。供应商明确标记了自身的行数截断时还会出现 `upstream_truncated: true`（与本地 `truncated` 分开） |
| `rows[].cache_hit` | 仅内部 | 本次行是否复用短缓存或合并了同一并发请求；客户版不下发该内部计数 |
| `offers[].offer_id` | 两者 | 本次结果内稳定的方案标识；同一来源的 `customer_quotes[].offer_id` 可对应 |
| `offers[].bed_class` | 两者安全值 | `two_bedroom`、`king`、`twin`、`double`、`single`、`unknown`；由房型/床型文字保守判断 |
| `offers[].breakfast_count` | 两者安全值 | `0`、`1`、`2`、`4`、`null`；未知绝不填 0 |
| `offers[].cancellation_class` | 两者安全值 | `non_refundable`、`free_cancel`、`conditional`、`unknown` |
| `offers[].commission_estimate_percent` | 内部 | FlyBest 预计比例：担保/未全款 8，原文明确全款/预订时付清 9（2027-01-01 按负责人指示更新） |
| `offers[].commission_pretax_total` | 内部 | 已验证的全程税前基础房费；缺失不填 |
| `offers[].commission_estimate` | 内部 | 税前基数 × 对应比例（8% 或 9%）的预估金额；仅在基数可用时出现 |
| `offers[].commission_estimate_currency` | 内部 | 预估币种，与原币种一致，不做汇率换算 |
| `offers[].commission_estimate_note` | 内部 | 给人看的预估说明；基数缺失时明确“按税前房费 × 8%/9% 预估，待核税前房费” |
| `offers[].points_value_per_10k` | 内部 | 每万分价值（同条件现金总价 − 补款 − 额外费用）÷ 全程积分 × 10,000；无法计算时不填 |
| `offers[].points_value_currency` | 内部 | 估值币种 |
| `offers[].points_benchmark_per_10k` | 内部 | 参考基准：万豪 410、IHG 330、凯悦 1,000、希尔顿 250（可调整，集中管理） |
| `offers[].points_benchmark_currency` | 内部 | 基准币种，暂为 CNY |
| `offers[].points_advantage` | 内部 | `true` 仅当估值超过基准；低于/等于基准为 `false`；无基准或无对照不填/为 null |
| `offers[].points_cash_total` | 内部 | 用于估值的同条件现金总额；缺失不填 |
| `offers[].points_cash_currency` | 内部 | 现金对照币种 |
| `offers[].points_copay` | 内部 | 兑换所需现金补款；缺失不填 |
| `offers[].points_fees` | 内部 | 额外费用；缺失不填 |
| `offers[].points_program` | 内部 | 积分计划/集团 id（如 marriott、ihg、hyatt） |
| `offers[].points_value_basis` | 内部 | 固定字符串 `same_condition_cash_minus_copay_and_fees`，表示估值口径 |
| `comparable_groups[]` | 两者 | 原有严格可比组；客户版同样可产生非空严格组（使用对客总价口径）。组内报价带 `offer_id`、`row_id` 和渠道安全名；客户版不返回真实 `channel_id` |
| `comparable_groups[].offers[].offer_id` | 两者 | 对应方案标识 |
| `reference_groups` | 两者 | 参考比较，**不是严格最低价**；另见第 4 节 |
| `customer_quotes[].offer_id` | 内部 | 对应客户版 offer 的稳定标识，便于从具体方案生成客户报价 |
| `planning` | 仅内部 | 与 `query_started.plan` 相同的计划/跳过/酒店资格信息；客户结果不返回 |
| `planning.cache` | 仅内部 | `{ hits: [channel_id], misses: [channel_id] }`；只记录渠道，不记录令牌或原始响应 |

所有新增字段在客户结果中只能出现安全白名单字段（`row_id`、`offer_id`、`bed_class`、`breakfast_count`、`cancellation_class`、安全报价字段）。`commission_*`、积分估值、`price_basis` 的内部口径、`planning`、内部错误、沙盒标记和供应商文本永远不进入客户结果。

严格组和参考组基于渠道本次**全部匹配并按条件分组后的完整方案**计算，而 `rows[].offers` 只展示前 12 条（单渠道旧工具 60 条）。因此组内 `offer_id` 可能不在该行首屏 `offers` 数组里；Codex 必须以组内对象展示或提示展开，并用 `offer_id`/`row_id` 绑定，不能因为首屏没出现就判断不是最低或忽略该组。`rows[].match_summary.truncated` 仍只表示本地展示是否截断。

### 3.1 空值与未知

- 价格/税费/库存/取消条件缺失一律不填零：相应数字字段省略或 `null`；`tax_included` 只能是 `true`、`false` 或 `null`。
- `tax_included: null` 表示供应商没有给出可核实的税费口径；`inventory_status: "unknown"` 表示库存未确认，不等于无房。
- `breakfast_count: null` 表示餐食份数未知，不参与“无早/双早”同条件分组。
- `cancellation_class: "unknown"` 不参与取消大类相同的参考比较。
- `match_summary` 的计数来自供应商本次返回；`total_offers` 不是酒店真实总房型数，`truncated:false` 也不能推断“酒店没有更多方案”。
- `upstream_truncated: true` 仅表示供应商自己声明还截断了行；没有该字段不代表供应商一定返回了全部方案（例如供应商不提供截断标志）。
- 缺少现金对照、全程积分或补款/额外费用时，不计算积分每万分价值，不用 0 代替。
- FlyBest 没有可拆分税前基数（日本 ÷1.265 或税费/服务费构成）时，只保留 `commission_estimate_percent`（8 或 9）与待核提示，不出现 `commission_estimate`；不得直接用含税总价乘百分比。可拆分时按该基数与对应比例估算，并标明“估算”。
- 状态行无结果时 `offers: []`；`not_found` 不等于售罄或无房。

### 3.2 稳定标识

- `row_id` 和 `offer_id` 是服务端生成的字符串，只用于本次结果和事件去重/绑定，不按数组下标绑定。Codex 不要解析 ID。
- 同一次请求内 `channel_started`/`channel_result`/`query_completed` 及 `customer_quotes` 引用共享同一组 ID；请求之间重新随机加盐，同一渠道在不同请求中 ID 不同，不能用于跨请求关联。
- 内部版可通过 `row.channel_id` 识别渠道；客户版不得从 ID 反推/展示渠道 ID。
- `customer_quotes[].offer_id` 与对应客户版 `offers[].offer_id` 相同，重开/复制/导出只复用该客户报价，不重新加价。

## 4. `reference_groups`（参考比较，非严格最低价）

```json
{
  "reference_groups": [{
    "is_reference": true,
    "not_strict_lowest": true,
    "basis": "同酒店、同日期与入住条件；房型/床型可对应、早餐份数相同、取消大类一致、同币种、同一价格口径。仅作参考比较，不是严格最低价。",
    "currency": "CNY",
    "lowest_price_per_night": 2150,
    "lowest_total_price": 4300,
    "offers": [{
      "offer_id": "offer_demo_trivago",
      "channel_id": "trivago",
      "channel_label": "公开住宿价渠道一",
      "price_per_night": 2150,
      "total_price": 4300,
      "price_per_room_per_night": 2150,
      "price_all_rooms_per_night": 2150,
      "room_name": "Deluxe King Room",
      "bed_type": "1 King Bed",
      "meal_plan": "Breakfast for 2",
      "cancel_policy": "Free cancellation until 2027-03-13 18:00",
      "tax_included": null,
      "inventory_status": "unknown",
      "price_basis": "public_price",
      "flags": ["tax_included_unknown", "inventory_unknown"]
    }]
  }]
}
```

- 严格 `comparable_groups` 继续保留原有保守条件，只有它们能叫“最低价”。`reference_groups` 必须与严格组分开显示，并标明“参考比较”。
- 参考组允许未知税费/库存，但必须在组内 offer 的 `flags` 标出 `tax_included_unknown`、`inventory_unknown`、`on_request_unknown`，已知需人工确认时标 `on_request`；未知税费不得当作零。已知库存余量低于本次请求间数、或沙盒/身份不明/异常报价不进入参考组。
- 参考组不包含积分、自然语言摘要、未返回房型/床型、未知早餐份数、未知取消大类或明显异常报价；内部参考组按价格口径分列（渠道参考/公开价/权益价），客户参考组使用对客总价口径。
- 内部参考组 offer 含 `channel_id` 与 `price_basis`；客户参考组不含这两个字段，只含公开渠道名和客户可比较的摘要字段。
- 参考组至少需要两个不同渠道；没有足够条件时返回空数组，不强行制造比较。

## 5. 第一批脱敏模拟数据

静态样例位于 `tests/fixtures/round8/`，每个文件是一个包装对象：

```json
{
  "fixture": "guangzhou-rosewood-internal",
  "audience": "internal",
  "scenario": "A01",
  "description": "…",
  "mock_calls": {
    "rollinggo": { "called": true, "adapter_calls": 1, "upstream_tools": ["searchHotels", "getHotelDetail"] },
    "directrate": { "called": false, "adapter_calls": 0 }
  },
  "events": [ /* query_started, channel_started, channel_result, query_completed */ ]
}
```

- `mock_calls` 只用于样例/测试断言，证明哪些渠道实际被调用、调用几次、上游只读工具是什么；真实服务端不返回此字段。
- `events` 的 `seq` 严格递增；`channel_started`/`channel_result` 的 `row_id` 与最终 `result.rows[].row_id` 一致；`channel_result.row` 与最终同 id 行内容一致（客户版按客户白名单）。
- 未知/不适用渠道不出现在 `rows`；内部 `plan.skipped` 和 `mock_calls` 可以证明零调用。
- 所有价格为合成样例，不代表真实供应商当前报价。

第一批文件：

| 文件 | 场景 | 说明 |
|---|---|---|
| `events-guangzhou-rosewood-internal.json` | A01/A07 | 广州瑰丽，2 晚 1 间 2 成人；现金 + 有资格 FlyBest；无积分/机票/活动/问道调用 |
| `events-guangzhou-rosewood-customer.json` | A01/A06 | 同上客户版；安全渠道名、无内部字段/佣金/积分/真实渠道 ID |
| `events-points-hotel-internal.json` | A02/A08 | 有积分资格酒店（内部）：现金、FlyBest、Directrate 积分；积分估值与基准 |
| `events-points-hotel-customer.json` | A02/A06 | 同上客户版：不调用/不显示 Directrate，无积分与内部字段 |
| `events-multiroom-children-internal.json` | A05 | 多房带儿童；不支持渠道说明原因；不减少人数/间数，单间价不当全程价 |
| `events-multiroom-children-customer.json` | A05/A06 | 多房带儿童客户版；不泄露内部原因 |
| `events-timeout-mixed-internal.json` | A09 | 1 秒成功、5 秒成功、抛错各一家；先到先显示，失败只影响自身 |
| `events-timeout-mixed-customer.json` | A09/A06 | 同上客户版安全提示 |

生成/校验脚本：`scripts/round8-generate-fixtures.mjs`（仅生成样例）和 `tests/round8-contract-fixtures.mjs`（协议/隔离/事件顺序校验）。

## 6. 模型与旧工具兼容

- `compare_travel_hotels` 返回的最终对象新增上述字段，但保留 `kind`、`rows`、`comparable_groups`、`customer_quotes`。客户版仍只含安全字段；`travelToolResultForModel` 继续移除预订 URL、图片等，并保持内部/客户隔离。
- 旧单渠道 `get_travel_hotel_rates` 的 `rates[]` 继续保留原字段和 60 条摘要上限；新增匹配/分组使用同一套房型/床型/早餐/取消判定，并增加 `keyword_matched`、`fallback_used`、匹配/原始计数等说明。旧页面不需要解析新卡片字段。
- 旧单渠道工具只在其主渠道已启用、可用且被管理员设为**默认参与查询**时开放；否则模型只能通过 `compare_travel_hotels` 按点名范围查询。旧工具仍保留原有单渠道返回结构。
- 机票、活动工具不读取酒店计划；酒店工具不调用 Kiwi、Viator、携程问道（除非明确点名并经允许）。`Directrate` 永远不为普通用户调用/显示。
- 渠道选择的共同规则：默认查询自动加入“适用 + 启用 + 已授权 + 管理员设为默认参与 + 酒店资格已确认（或该渠道无需资格）”的渠道；仅启用但非默认的权益/积分渠道不会自动调用，明确点名可查询（`not_applicable` 仍跳过）。全部渠道(`all`)可包含已启用且符合资格的渠道，但未知名称会直接失败，不会扩大为全部。Directrate 在内部也必须同时具备集团/积分计划和已验证的酒店代码才会调用，不会仅凭城市自动解析消耗 credits。
- 携程问道（内部 `ctrip`、`独立授权渠道一`）是自然语言参考，不是结构化报价：
  - 默认查询内部不自动补查携程；仅在管理员已设为默认/启用或内部明确点名时按既有规则调用，`plan.skipped` 给出 `not_requested`。
  - 客户版默认和 `all` 都不自动调用携程（即使管理员把它设为默认）。只有客户**明确点名**携程/问道（`channels` 含 `ctrip` 或对应中文渠道名）且渠道可用时才调用并返回该行。
  - 客户行只保留脱敏后的 `reference_text` 摘要、`price_kind: "reference_text"`、渠道安全名与“非结构化可订报价”的 `price_note`；其它供应商品牌、佣金/净价/成本/利润用词会被移除或替换。该行没有 `total_price`、`price_per_night`，不进入 `comparable_groups`、`reference_groups` 或 `customer_quotes`，不能被当作结构化报价生成客户报价。
  - 内部行保留中性化后的来源摘要（原始供应品牌按其它渠道内部标签替换）以及内部渠道标识；佣金/成本口径仍只在内部字段中出现。
- `public/` 不在此协议修改范围；Codex 消费本协议并负责 UI。

## 7. 第一批对齐后的待确认项

1. `reference_groups` 的字段名和是否同时用于内部/客户视图（本协议暂定两者都有，内部按价格口径分列，客户按对客总价）。
2. `travel_quote` 模式下 Codex 是否复用现有 `ai-accounting` 的 JWT/CORS；本协议暂定复用。
3. 酒店资料库新字段（集团、积分计划、权益/积分资格、Sabre/酒店代码、核验时间）默认 `unknown`/空；`confirmed` 必须同时有 `eligibility_verified_at`。这些字段会触发付费查询，因此只能由服务端管理员能力（service role/后台 SQL）写入；账号主人通过 REST 更新普通资料字段可以，但不能改写资格、核验时间或供应商代码（数据库触发器和 CHECK 约束会拒绝）。后续酒店资料库编辑 UI 必须走管理员服务端接口，不能直接由浏览器写入这些字段。默认查询不会盲查积分接口；权益价（FlyBest）可由已启用/默认参与的查询调用，客户视图仍只接收权益价并隐藏成本和其他内部字段。2027-01-02 起 VIP 客户可默认调用 Directrate，并在 FlyBest 权益价上看到服务端预计佣金；普通用户仍不可调用积分、也不显示 FlyBest 佣金，详见第 10 条。
4. 任何字段改名先同步，再同时更新样例与测试。
5. 酒店资料别名行与跨语言匹配（2027-01-01 服务端补充，字段不变）：`hotel_profiles` 按 `(user_id, match_key)` 保存，同一家酒店可能因保存了不同别名而出现多行。服务端会把同一 `provider_id`（无编号时按城市 + 英文名/中文名）的匹配行合并成一份资料，任一别名行已确认的权益/积分资格视为酒店级确认；不同编号或不同城市的同名酒店仍拒绝合并。查询城市为英文而资料城市为中文时，可用已验证的英文酒店名确认城市，无关城市仍拒绝。对返回英文名的境外供应商，服务端会用资料里的英文名/别名请求并匹配（Trivago、Skiplagged、LiteAPI、FlyBest 的 MyTour 解析），同时保留中文原名匹配。`hotel_profiles.provider_id` 是酒店资料库（RollingGo 目录）的编号，不会作为 LiteAPI 等其他供应商自己的酒店 ID 复用。
6. 2027-01-01 第三轮“目标优先”调整（协议字段向后兼容）：`compare_travel_hotels` 新增可选 `hotel_name_en`，模型能确定酒店英文名时传入；内部查询不再要求预存权益/积分资格或 Directrate 酒店代码：只要渠道启用/可用且设为默认参与，FlyBest 可由内部查询直接调用，Directrate 在集团明确时由服务端通过其 `hotels` 工具自动解析酒店代码（会消耗 credits）。**FlyBest 不再使用城市搜索 `sabre_hotel_search`**；它由服务端通过 SVAMI/MyTour `find_hotel` 查 Sabre 连锁/酒店代码后再直达 `sabre_hotel_rates_coded`（详见第 8 条）。客户视图同样可以默认调用已启用/默认参与的 FlyBest，仅展示权益价，价格保持 FlyBest 原报价不加价，成本和内部字段不返回。2027-01-02 更新：VIP 客户可默认调用 Directrate 并以“积分兑换”展示安全积分字段，还可在 FlyBest 权益价上看到服务端预计佣金；普通用户仍完全不调用/隐藏 Directrate，也不显示 FlyBest 佣金，酒店明确为 `not_applicable` 时仍跳过。内部选路 `channel_label` 仍是通用标签；管理员内部展示应使用真实渠道名（道旅 RollingGo、Trivago、FlyBest、Directrate、携程问道等），普通用户及客户报价才使用对客名称（奢隐、海外公开价、高端权益价、携程问道；VIP 的 Directrate 为“积分兑换”）。FlyBest 文本摘要中的“含双早/含双人早餐”及英文 “breakfast for up to two” 等写法会解析为结构化早餐数 2 参与筛选；未返回早餐/床型等信息的渠道在对应筛选条件下不展示，并给出筛选说明。
7. 模型上下文隔离（2027-01-01，字段不变）：内部查询结果除供应商安全字段外，模型可见版本还会删除 `customer_quotes`（对客加价报价仅供前端员工预览/复制/导出和客户报价使用）；内部 AI 摘要只引用内部 `rows`，避免混用 +7% 对客价。前端 SSE/卡片仍收到原始 `customer_quotes`，普通用户及客户视图只能拿到对客脱敏数据。
8. 2027-01-01 MUSE FlyBest 流程（协议字段向后兼容，新增内部字段）：SVAMI/MyTour `find_hotel` 的 `q` 填酒店名，读取 `gds.sabre`（如 `RW 324222`）拆 `chain_code` / `hotel_code`；每个名称重试、尝试英文名/别名/中文原名/加城市名，阈值 0.9，整体 30 秒上限；查不到不猜代码。FlyBest `sabre_hotel_rates_coded` 传代码、日期、人数、`with_perks: true`、`perks_top_n: 10`（供应商上限）、`negotiated_only: false`、`max_rows: 400`、`currency: CNY`。文本方案逐条解析为 `TravelOffer`：计划名含 Virtuoso/STARS/Privé/PenClub/Destined/Elite 或 `NEGOTIATED partner rate` 为 `price_kind=perks`；`public rate` 为 `cash` + `price_basis=public_price`；会员专属/不可预订行不输出；只有公开价时模型须写“无权益价/仅公开价”，客户视图 FlyBest 只接收权益价。内部 `TravelOffer` 新增可选 `flyBestEstimateRate`（8 或 9）：担保默认 8%，原文 `charge_at_booking` 等于总价（全款/预订时付清）为 9%；供应商返回的佣金字段不引用。税前基数日本按含税总价 ÷ 1.265；其他地区按 `tax breakdown` 税费加已包含服务费拆分；缺基数只输出百分比与待核提示，不输出金额。外币保留原币，使用 FlyBest 返回的 `≈ CNY`（Sabre 换算估算）标注人民币估算，未返回则不猜汇率。`rate_plan_name`、`bed_type`、`meal_plan`、`breakfast_count`、`cancel_policy`、`cancel_deadline`、`perks` 均按方案输出；解析失败/无 `[N]` 块时仍走 `reference_text` 兜底。
9. 2027-01-01 渠道移除（协议向后兼容）：`liteapi`（LiteAPI / Nuitée）与 `skiplagged`（酒店及机票）不再是有效渠道 ID。`compare_travel_hotels` / `search_travel_flights` 的 `channels` 不再包含它们；收到这些旧 ID 会按未知渠道拒绝，不创建结果行、不调用供应商。`travel_channel_settings` 中对应行已删除，`/admin-travel-channels` 只返回 8 个保留渠道；`customerTravelChannelLabel` 不再返回“海外优惠价/公开住宿价渠道二”。旧客户历史消息中的旧渠道对客名称可能仍保留，但不会产生新的查询；服务端品牌黑名单仍将这些名称归一化为内部通用标签，防止旧文本泄漏。内部/客户报价字段结构不变。
10. 2027-01-02 VIP / 普通用户积分分层（协议字段向后兼容，新增角色、客户积分字段和 VIP FlyBest 佣金字段）：`profiles.role` 允许 `admin` / `vip` / `user`。现有客户账号迁移为 `vip`；新账号默认 `user`（普通用户，没有积分）。服务端仅对 `vip` 客户视图传入 `customerPointsView=true`，普通用户即使请求积分也不会选路、调用或返回积分行。VIP 客户选中 Directrate 后，行标签为“积分兑换”，`rows[].channel_id` 仍不返回；客户积分 offer 使用 `price_kind="points"`，只允许 `offer_id`、`currency`、安全房型/餐食/退改/库存、`points_per_night`、`points_total`、`cash_copay`、`cash_fees`、`points_program` 和安全说明 `price_note` 等字段；`points_program` 仅接受 marriott/ihg/hyatt/hilton。积分估值（`points_value_per_10k`、`points_value_currency`、`points_benchmark_*`、`points_advantage`、`points_value_basis`）、`lowest_cash`、`cents_per_point`、`points_cash_total`、`points_copay`、`points_fees`（内部字段）、`award_type`、`rate_plan_name`、`price_basis`、成本、其他内部佣金和内部渠道 ID 均不进入 VIP 客户结果、模型事实/上下文、历史回放和前端 DOM。唯一例外是 VIP 客户 FlyBest 权益价的服务端预计佣金：允许 `commission_estimate`、`commission_estimate_percent`、`commission_estimate_currency`、`commission_pretax_total`、`commission_estimate_note` 及对应 CNY 参考字段；不得返回 `commission_amount` 等实际佣金或成本字段。普通用户永远不接收这些 FlyBest 佣金字段。员工生成的 `customer_quotes` 仍只包含现金/权益报价，积分不能变成现金客户报价，员工对客现金报价也不含佣金。刷新、降级到普通用户、切换账号后，前端按当前服务端角色重新过滤旧历史中的积分行和 FlyBest 佣金；普通用户不显示积分占位、空行、“积分兑换”标签或 FlyBest 佣金。
