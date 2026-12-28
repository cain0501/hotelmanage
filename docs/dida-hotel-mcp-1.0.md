# 道旅（Dida / RollingGo）酒店 MCP 1.0 接入记录

日期：2026-12-17

## 一、当前结论

- 先接入 **酒店 MCP 1.0 跳转版**，供内部员工查酒店、比价、看房型，然后跳转到道旅 H5 下单。
- **2.0 闭环版暂不做**。锁价、下单、查订单、取消需要 OAuth 2.1 + PKCE 和用户级授权，开发量明显更高。
- 道旅技术确认：**国内版也能查海外酒店**，国内节点默认中文和人民币；如需其他语言/币种或国际节点，另行确认。
- 2026-12-28：生产 API Key 已配置并通过真实联调（见下方配置与第六节）；测试节点用同一 Key 返回 401，线上改用生产节点。账户、佣金/返点仍待商务确认。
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
ROLLINGGO_API_KEY=<道旅生产 API Key，已写入 Supabase Secrets，不落文档>
ROLLINGGO_MCP_URL=https://mcp.rollinggo.cn/mcp
TRAVEL_SEARCH_ENABLED=true
ROLLINGGO_QPS=5
```

可选：`ROLLINGGO_MCP_PROTOCOL_VERSION`、`ROLLINGGO_TIMEOUT_MS`。2026-12-28 已写入以上 5 项并部署 `ai-accounting` 版本 43；生产握手协商出的协议版本为 `2025-06-18`。

## 三、1.0 工具与本地实现

道旅 1.0 开放 4 个只读工具：

| 道旅工具 | 本地 AI 工具 | 当前状态 |
| --- | --- | --- |
| `getHotelSearchTags` | `get_travel_hotel_tags` | 已接入 |
| `searchHotels` | `search_travel_hotels` | 已接入 |
| `getHotelStaticInfo` | `get_travel_hotel_info` | 已接入 |
| `getHotelDetail`（房型报价） | `get_travel_hotel_rates` | 已接入 |

已对齐的字段/行为：

- 取消政策筛选使用道旅生产字段 `filter.cancelPolicy`（`CANCELABLE` / `NON_CANCELABLE`）；餐食筛选使用 `WITH_BREAKFAST` / `SINGLE_BREAKFAST` / `DOUBLE_BREAKFAST` / `NO_MEAL`。本地仍接受 `BREAKFAST_INCLUDED`、`ROOM_ONLY` 等旧别名并在适配器内归一。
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

## 四、AI 工作区卡片

卡片直接渲染在 AI 助手消息下方，使用线上 [app.js](../public/app.js) 的渲染函数和 [index.html](../public/index.html) 的样式。预览：[桌面版](travel-cards-preview.png) · [移动端](travel-cards-preview-mobile.png)（示例会话，图片和价格仅用于版式展示，非真实房价；线上卡片会优先使用供应商返回的酒店图片）。

用户侧品牌统一显示为 **奢隐**：卡片、AI 回答、工具描述和供应商错误信息中都不出现 Dida、RollingGo 或“道旅”。内部对接文档、代码类名和环境变量仍保留 Dida/RollingGo，仅用于工程维护。

- **酒店搜索卡**：封面图/渐变占位、星级、品牌、酒店名、地址和距搜索点、参考价、标签，以及“查看房型并预订”按钮。
- **房型卡**：房型名、含早/退改/床型、参考均价、面积和“查看房型并预订”按钮；一次最多展示 8 个房型。
- **酒店资料卡**：名称、星级、地址、电话、入住/退房时间、设施、政策和预订按钮；无需日期。
- **筛选标签卡**：按分类展示标签；同一轮有酒店、房型或资料结果时自动隐藏标签卡，避免把中间步骤堆进回答。
- **同类型去重**：同一轮多次调用同一类工具时，只展示最后一次结果，避免重复卡片。
- 卡片顶部显示来源（用户侧显示为奢隐）、实时/离线状态和查询时间；搜索卡下方保留“换一批”提示。
- 图片只允许供应商图片 CDN，加载失败会移除图片并显示渐变占位；按钮只允许 https 的供应商/aigohotel 链接，空链接时隐藏。
- 所有卡片按钮使用 `target="_blank"` 和 `rel="noopener noreferrer"`，在供应商 H5 新标签页打开。
- 回答文字会提示“结果以卡片展示”，模型以简短总结为主，不重复罗列全部卡片内容；参考价声明仍保留。
- 模型收到的工具结果会剔除 `booking_url`、图片字段、`provider` 和 `mini_program` 等供应商信息；预订链接只保留给前端卡片按钮。
- 相关测试：[ai-travel-cards-regression.mjs](../tests/ai-travel-cards-regression.mjs) 覆盖搜索卡、房型卡、静态资料卡、标签筛选、同类型去重、链接/图片白名单和空链接隐藏；[travel-model-view-regression.mjs](../tests/travel-model-view-regression.mjs) 覆盖模型视图脱敏。

## 五、代码与回归

- 供应商类型和边界：[travel-provider.ts](../supabase/functions/ai-accounting/travel-provider.ts)
- 道旅适配器：[rollinggo-provider.ts](../supabase/functions/ai-accounting/rollinggo-provider.ts)
- MCP Streamable HTTP 客户端：[mcp-http-client.ts](../supabase/functions/ai-accounting/mcp-http-client.ts)
- 翻页游标恢复：[travel-state.ts](../supabase/functions/ai-accounting/travel-state.ts)
- AI 工具和提示词：[index.ts](../supabase/functions/ai-accounting/index.ts)
- 意图路由：[chat-routing.ts](../supabase/functions/ai-accounting/chat-routing.ts)
- 前端把助手回答中的原始 URL 和 `travel_results` 渲染为可点击链接与酒店卡片：[app.js](../public/app.js)
- 卡片样式、响应式布局和供应商图片 CDN 放行：[index.html](../public/index.html)

相关测试：

- [travel-provider-regression.mjs](../tests/travel-provider-regression.mjs)：工具调用、标签、静态资料、日期省略、筛选、SSE、会话重试、5 QPS 限流。
- [travel-state-regression.mjs](../tests/travel-state-regression.mjs)：最近搜索状态提取和游标恢复查询。
- [ai-travel-cards-regression.mjs](../tests/ai-travel-cards-regression.mjs)：搜索/房型/资料/标签卡片、去重、白名单和链接隐藏。
- [ai-travel-regression.mjs](../tests/ai-travel-regression.mjs)：工具暴露、只读边界、提示词。
- [chat-routing-regression.mjs](../tests/chat-routing-regression.mjs)：旅行意图和四个工具的路由。

## 六、未完成和待确认

1. 2026-12-28 已用生产 Key 完成 MCP 握手（`protocolVersion=2025-06-18`）、`tools/list`（12 个工具）和本地适配器的 4 个酒店工具真实调用；登录后的 AI 工作台端到端（模型触发工具、卡片、H5 跳转、图片 CDN、移动端）仍待用户实测确认。
2. 传输方式确认为 Streamable HTTP；生产 `tools/list` 中除 4 个酒店工具外还有 `compareHotels`、`searchMultiDateRates` 与 6 个门票工具，当前本地未暴露。
3. “换一批/下一页”的游标恢复已实现；卡片式“换一批”按钮尚未实现。
4. 酒店、房型、静态资料和标签卡片及预订按钮已实现；仍需在拿到测试 Key 后验证真实字段、图片 CDN 地址、H5 跳转和移动端加载。
5. 2.0 闭环版未实现；如果以后要自动查单、取消或把道旅订单回写 `hotelmanage`，需要单独评估 OAuth、回调地址、用户授权和订单同步。
6. 跳转版订单归属的商户账户、佣金/返点和财务结算方式仍需与道旅商务确认。道旅技术对“结算”一词未理解；技术上只确认了 H5 自助发票和退款。
7. 国际节点/英文或 USD 报价、机票 MCP 文档尚未获取；技术确认当前国内版可以搜索海外酒店，但仍需按实际账号验证。
