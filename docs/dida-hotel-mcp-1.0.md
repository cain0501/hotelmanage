# 道旅（Dida / RollingGo）酒店 MCP 1.0 接入记录

日期：2026-12-17

## 一、当前结论

- 先接入 **酒店 MCP 1.0 跳转版**，供内部员工查酒店、比价、看房型，然后跳转到道旅 H5 下单。
- **2.0 闭环版暂不做**。锁价、下单、查订单、取消需要 OAuth 2.1 + PKCE 和用户级授权，开发量明显更高。
- 道旅技术确认：**国内版也能查海外酒店**，国内节点默认中文和人民币；如需其他语言/币种或国际节点，另行确认。
- API Key 还没下发，需要商务选定酒店产品后配置；账户、佣金/返点后续再对。
- 道旅技术确认：**QPS 5**，当前没有 IP 白名单。

## 二、接口和鉴权

国内版测试/生产地址：

| 模式 | 环境 | URL |
| --- | --- | --- |
| 跳转模式（API Key） | 测试 | `https://travelportal-api-staging.aigohotel.com/api/mcp` |
| 跳转模式（API Key） | 生产 | `https://mcp.rollinggo.cn/mcp` |

使用 `Authorization: Bearer <API Key>`，只支持 Streamable HTTP。协议版本通过 `initialize` 的 `protocolVersion` 协商；文档没有明确版本号，拿到 Key 后实际握手确认。

当前运行时配置（Supabase Secrets，不能放前端）：

```text
TRAVEL_PROVIDER=rollinggo
ROLLINGGO_API_KEY=<道旅 API Key>
ROLLINGGO_MCP_URL=https://travelportal-api-staging.aigohotel.com/api/mcp
TRAVEL_SEARCH_ENABLED=true
ROLLINGGO_QPS=5
```

可选：`ROLLINGGO_MCP_PROTOCOL_VERSION`、`ROLLINGGO_TIMEOUT_MS`。设置后需要重新部署 `ai-accounting`。

## 三、1.0 工具与本地实现

道旅 1.0 开放 4 个只读工具：

| 道旅工具 | 本地 AI 工具 | 当前状态 |
| --- | --- | --- |
| `getHotelSearchTags` | `get_travel_hotel_tags` | 已接入 |
| `searchHotels` | `search_travel_hotels` | 已接入 |
| `getHotelStaticInfo` | `get_travel_hotel_info` | 已接入 |
| `getHotelDetail`（房型报价） | `get_travel_hotel_rates` | 已接入 |

已对齐的字段/行为：

- `searchHotels` 的日期可省略；省略时道旅默认明天入住 1 晚、2 位成人。工具参数仍要求同时给或同时省略入住/退房日期。
- 搜索支持 `starRatings`、`maxPricePerNight`、`requiredTags`、`preferredBrands`、`distanceInMeters`、`size`、`nextPageToken`。
- 房型查询支持 `mealType`、`cancelable`；本地接受标准英文枚举和常见中文别名。
- 静态资料查询支持 `hotel_id` 或 `hotel_name`，以及 `basic/location/policy/facilities/images/tags/all` 分类，不需要入住日期。
- 搜索标签返回标签名称、分类和 `usageGuide`。
- 客户端解析 Streamable HTTP 的 JSON 和 SSE 响应；接口返回的酒店、房型、价格、设施、政策、图片等字段映射到本地结构。
- “换一批/下一页”会从当前会话的 `assistant_tool_calls` 恢复最近 2 小时的酒店搜索条件和 `nextPageToken`，由模型沿用条件继续翻页；`nextPageToken` 为 null 时提示已展示完毕。
- 单实例将道旅工具调用限制在 5 QPS 以下，避免超过对方配额；只按用户操作触发，不做后台轮询或批量抓取。

只读边界：

- 1.0 不提供锁价、下单、查单、支付或取消 MCP 工具。
- AI 只能返回参考价和 `bookingUrl`，用户仍需打开道旅 H5 下单和付款。
- 1.0 API Key 不能访问用户订单；查询/取消在道旅 H5 处理。
- 代码里 `confirmPrice`、`createBooking`、`listOrders`、`getOrderDetail` 仍然明确拒绝调用。

## 四、代码与回归

- 供应商类型和边界：[travel-provider.ts](../supabase/functions/ai-accounting/travel-provider.ts)
- 道旅适配器：[rollinggo-provider.ts](../supabase/functions/ai-accounting/rollinggo-provider.ts)
- MCP Streamable HTTP 客户端：[mcp-http-client.ts](../supabase/functions/ai-accounting/mcp-http-client.ts)
- 翻页游标恢复：[travel-state.ts](../supabase/functions/ai-accounting/travel-state.ts)
- AI 工具和提示词：[index.ts](../supabase/functions/ai-accounting/index.ts)
- 意图路由：[chat-routing.ts](../supabase/functions/ai-accounting/chat-routing.ts)
- 前端把助手回答中的原始 URL 渲染为可点击链接；道旅 `bookingUrl` 现在可以直接打开。

相关测试：

- [travel-provider-regression.mjs](../tests/travel-provider-regression.mjs)：工具调用、标签、静态资料、日期省略、筛选、SSE、会话重试、5 QPS 限流。
- [travel-state-regression.mjs](../tests/travel-state-regression.mjs)：最近搜索状态提取和游标恢复查询。
- [ai-travel-regression.mjs](../tests/ai-travel-regression.mjs)：工具暴露、只读边界、提示词。
- [chat-routing-regression.mjs](../tests/chat-routing-regression.mjs)：旅行意图和四个工具的路由。

## 五、未完成和待确认

1. 测试 API Key 尚未下发；所有真实接口尚未联调。
2. 道旅说的“MCP 协议版本：HTTP”实际是传输方式，具体 `protocolVersion` 和 `tools/list` 仍需用 Key 实测。
3. “换一批/下一页”的游标恢复已实现；卡片式“换一批”按钮和分页前的酒店卡片尚未实现。
4. 酒店/房型卡片、每张卡片上的“查看房型并预订”按钮尚未实现；目前是聊天文字和可点击 URL。
5. 2.0 闭环版未实现；如果以后要自动查单、取消或把道旅订单回写 `hotelmanage`，需要单独评估 OAuth、回调地址、用户授权和订单同步。
6. 跳转版订单归属的商户账户、佣金/返点和财务结算方式仍需与道旅商务确认。道旅技术对“结算”一词未理解；技术上只确认了 H5 自助发票和退款。
7. 国际节点/英文或 USD 报价、机票 MCP 文档尚未获取；技术确认当前国内版可以搜索海外酒店，但仍需按实际账号验证。
