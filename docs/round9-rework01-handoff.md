# 第九轮第一次返工交接｜AI 自主查价与统一业务规则

- 分支：`round9-autonomous-pricing`
- 返工基线：`ca345bf`（上一轮文档收尾）
- 代码 HEAD（写本文档前）：`940b478`
- 本文档单独提交，不包含在代码 HEAD 中。
- **未合并 `main`，未部署，未改生产配置。** 没有新增数据库迁移，没有改模型或 API 凭据，没有恢复 LiteAPI、Skiplagged/Nuitée、Trip Deals 等已移除渠道，也没有新增下单或支付入口。
- 本轮没有调用真实模型、真实供应商或线上浏览器，没有使用旧轮次付费额度。没有新增或恢复供应商；只修正了现有 FlyBest 费率块、床型分类和佣金预估中的事实判断。

## 1. 提交清单

按时间顺序：

| 提交 | 范围 |
| --- | --- |
| `0fb3ed6` | 服务端锁定报价事实：床型冲突待核、FlyBest 严格按币种最小单位判断全款并按费率方案归属 8%/9%、RollingGo 启用即可独立发现 |
| `a889cd2` | 核心提示词与工具契约改写；只读能力常驻；移除关键词旅行查询与执行拦截；可见方案转草稿；活动草稿保护；酒店身份清理 |
| `cb48820` | 前端按实际筛选/展开顺序传上下文；积分详情只读服务端字段；真实 handler 与浏览器回归补齐 |
| `23292c5` | 航班工具明确 IATA 三码契约，增加 Kiwi 模拟与“上海直飞东京”handler 用例 |
| `940b478` | 移除已不再产生的 `travel` 路由意图类型 |
| 本文档提交 | `docs/round9-rework01-handoff.md` |

改动文件共 18 个（17 个修改 + 新增 `tests/round9-rework01-regression.mjs`），详见 `git diff --stat ca345bf..940b478`。

## 2. 改动范围

### 2.1 提示词、工具说明与路由（`a889cd2`、`23292c5`、`940b478`）

- `supabase/functions/ai-accounting/index.ts`
  - 采用返工单建议的核心提示词（`assistantCoreRules`）：模型自行选择工具、条件、顺序和停止时机；尊重指定/排除；业务事实以服务端结果为准；不得擅自下单、占房、付款、充值、取消或保存变更。
  - 删除相互冲突的 `travelBasePromptRules`、`travelPromptRules`、`travelCustomerPromptRules`、`travelComparisonBaseRules`、`travelComparisonCustomerBaseRules` 等旧数组，以及 `route.travelQueryBlocked` 提示。
  - 保留并统一角色与事实规则：内部视图可用真实渠道名、税前基数、佣金预估、积分基准/本次兑换价值，但以服务端字段为准；对客视图只用服务端返回的对客价格、渠道名称和字段，不输出内部渠道、成本、佣金、积分、利润或加价。旅行报价只是只读参考，不锁价、不预订、不付款。
  - 工具说明改为契约写法：用途、必填/可选参数、单位或真实格式、返回字段、费用属性、常见错误；删除“普通默认比价不要传 channels”“仅在用户明确问机票/航班时调用”“仅在用户明确问活动时调用”等行为限制。
  - `search_travel_hotels` 明确 `destination` 是道旅 `place`、`place_type` 只支持八个中文枚举；`place_type` 错误文案改为列出允许值并说明 `destination` 才是地点值。
  - `compare_travel_hotels` 说明 `channels` / `exclude_channels` / `refresh_channels`、`["all"]`、返回的 `status`/`message`/`retrieved_at`/`offers`/`match_summary`/`planning`、严格同条件组与参考组；说明 FlyBest 通过酒店名/英文名/别名解析 Sabre 连锁和酒店代码后直达查价，未解析到时可补充名称、英文名或城市，不猜代码。
  - `search_travel_flights` 明确 `origin`/`destination` 使用 IATA 三字码（如 PVG、NRT），城市名需由模型先转换为 IATA 码；`search_travel_activities` 说明渠道、返回行结构和费用。
  - 新增 `draft_order_from_visible_quote`：只接受当前界面 `recent_travel_context.display_order` 中 `current_visible` 且位于 `ui_state.visible_offer_ids` 的方案 ID；服务端按该方案生成待核对草稿，不复制客户、预订人、售价/GMV、成本、已收/已付款、开票和佣金；不写订单或收入表。
  - `draft_accounting` 说明仍可整理用户提供的字段或把可见方案预填，但明确已有活动草稿时不得静默覆盖。
  - 最终回答规则禁止输出原始 URL、域名、Markdown 链接和密钥。
- `supabase/functions/ai-accounting/chat-routing.ts`
  - 新增 `READ_ONLY_TOOL_NAMES`：所有已授权只读工具（业务查询、知识、`get_active_draft`、全部旅行只读工具）在普通聊天中始终可见；工具是否真正存在于可用列表仍由身份、功能权限、渠道开关、凭据和授权决定。
  - 删除 `NO_TRAVEL_QUERY`、`TRAVEL_REQUEST`、`FLIGHT_REQUEST`、`ACTIVITY_REQUEST` 等按措辞决定旅行工具或整个查询的逻辑；删除 `travelQueryBlocked` 字段和所有相关分支。
  - 写工具仍按任务开放：`draft_accounting`、`draft_data_change`、`draft_memory`、`update_active_draft`、`discard_active_draft` 等不会进入兜底集合；`fallbackAll` 不再负责加入任何工具或数据。
  - `fallbackAll` 不再注入材料或活动草稿；材料只在 `forceMaterial`、材料相关文本或活动草稿编辑时注入；活动订单草稿只在 accounting / draft_edit 时注入。
  - `writeBlocked` 只移除 `DRAFT_WRITE_TOOL_NAMES`，保留只读 `get_active_draft` 和旅行只读工具。
  - 新增 `explicitNewOrder`：用户明确要求新建另一单时，服务端才允许新草稿工具覆盖活动草稿；否则在工具循环中拒绝并提示先确认更新还是新建。
  - 从 `ChatIntent` 移除不再产生的 `travel`；旅行句子的路由意图可为空并进入兜底，但所有授权只读工具仍在可用清单中。
- `supabase/functions/ai-accounting/index.ts`（工具循环）
  - 删除 `route.travelQueryBlocked` 的二次执行拦截；是否访问供应商由模型结合完整语义决定，服务端执行已确定的权限、排除、授权和参数校验。
  - 拒绝静默覆盖活动订单草稿；`recentTravelContext` 传入工具执行上下文供草稿工具使用。
  - 单渠道旧工具可用性改为 `legacyHotelChannelAvailable`：RollingGo 启用、状态可用、有酒店价格能力且非 helper 即可被模型显式选择，不再要求它是管理员默认；是否默认只影响默认计划组合。
- `supabase/functions/ai-accounting/travel-comparison.ts`
  - 拆出 `legacyHotelChannelAvailable`，保留 `legacyDefaultHotelChannelAvailable` 供原有用处/测试。
- `supabase/functions/ai-accounting/index.ts`（酒店身份）
  - `travelArgsForConversationContext` 以新旧主名称、城市、英文别名的集合一致性判断是否同一酒店；主名称与旧英文名/城市/代码冲突时，不因任一别名相同就沿用旧身份。
  - 换酒店时清除模型带回的旧英文名、旧集团提示（新名称不能独立支持同集团时）和旧 Directrate 酒店代码；旧代码比较大小写不敏感。
  - 同一酒店的中英文合法别名互换不视为换店，可保留已核实代码；同集团换店可保留仍匹配的集团线索，但旧代码必须清除并重新解析。

### 2.2 服务端报价事实（`0fb3ed6`）

- `supabase/functions/ai-accounting/travel-room-match.ts`
  - `travelRateBedClass` / `travelOfferBedClass` 先按明确的床型描述分类；明确床型与房型名、套餐名、餐食文本冲突时返回 `unknown`，前端显示“床型未确认”，不会把两张单人床当大床，也不参与同条件比较。保留原始文本供核对。
- `supabase/functions/ai-accounting/travel-pricing.ts`
  - 新增币种最小单位换算：JPY/KRW/VND/CLP 为 0 位，其余为 2 位。
  - `flyBestAmountsMatchFull` 要求双方金额都存在、按币种最小单位四舍五入后严格相等；币种都明确且不同直接为 false；取消 99% 和 `max(1, 0.5%)` 容差。
  - `flyBestFullPrepaymentText` 解析 `quote currency`、`charge_at_booking` 和总价的币种/金额；金额冲突或跨币种不判全款；保留否定、担保、部分预付、到店付款和英文 partial 条款判断。
  - `estimateFlyBestDraft` 把基础币种传给文本判定，8%/9% 只绑定当前酒店、房型、费率方案、付款条款和入住范围；税前基础房费默认 8%，只有确认预订时付清全款为 9%。
- `supabase/functions/ai-accounting/travel-keyed-providers.ts`
  - FlyBest 文本费率块改用 `flyBestAmountsMatchFull`；逐费率块写入各自的 `flyBestEstimateRate`（混合方案不会跨块套用）。
  - 文字摘要 fallback 也传入本次请求币种。
- 积分基准与本次兑换价值的服务端计算沿用现有实现（万豪 410、IHG 330、凯悦 1000、希尔顿 250；`points_value_per_10k`、`points_benchmark_per_10k`、`points_advantage` 等）；本轮只让前端不再自行重算。

### 2.3 连续对话、可见顺序与积分 UI（`cb48820`）

- `public/round8-quote-ui.js`
  - 新增并导出 `Round8QuoteUI.currentVisibleTravelView()`：取最后一个已完成（非 live）的价格板，按当前 `filters`、`extrasOpen`、`buildRateChannelGroups` 计算实际可见顺序，返回 `order`、`filters`、`unit`、`expandedGroups`、`result`、`conversationId`。
  - `display_order` 每项写 `offer_id`、渠道/房型、内部视图的床型、`room_index`、`display_index`、`channel_visible_index`、`current_visible=true`。
  - 积分详情不再用基准乘积分计算“积分测算”“差额”“倍数”；只读服务端 `points_value_per_10k`、`points_benchmark_per_10k`、`points_advantage`、`points_cash_total`、`points_copay`、`points_fees`。标题改为“积分参考”，显示“本次兑换价值 / 参考基准”，结论只依据服务端 `points_advantage`。
- `public/app.js`
  - `assistantModelContext()` 改用 `assistantTravelContextForModel()`：优先从 `currentVisibleTravelView()` 重建当前会话最新价格板上下文，写入实际 `display_order` 与 `ui_state`；会话 ID 不匹配、板仍 live 或当前账号无权查看内部价格时不用该板。
  - 原有按用户/会话隔离的内存缓存和整页重载后的降级策略保持。
- `supabase/functions/ai-accounting/travel-context.ts`
  - 归一化保留 `display_index`、`channel_visible_index`、`current_visible`；新增顶层 `ui_state` 白名单：餐食/床型/免费取消筛选、`unit`、`expanded_groups`、`visible_offer_ids`。客户视图继续按客户白名单重建，不保留内部字段。

## 3. 改动前后

| 点 | 返工前 | 返工后 |
| --- | --- | --- |
| 旧酒店/房价/资料/航班/活动工具 | 按关键词正则决定是否给模型；否定词或措辞变化可能让工具消失 | 已授权只读能力始终可见；是否调用由模型决定；写工具仍按任务开放 |
| “不用查积分 / 别查机票 / 先别重新查价 / 只查价不要保存” | 靠隐藏整个工具集或执行层二次拦截 | 所有只读工具可见，模型选条件或零调用；服务端只执行权限、排除、授权和已确定范围 |
| 无关消息的兜底 | `fallbackAll` 加入只读集合并注入材料/活动草稿 | 只读工具常驻但兜底不注入材料/活动草稿；写工具不进入兜底 |
| 把可见方案做成草稿 | 模型用 `draft_accounting` 自行抄字段，可能带入金额或覆盖旧草稿 | `draft_order_from_visible_quote` 按服务端验证的可见 `offer_id` 预填基础字段；活动草稿不静默覆盖 |
| 酒店身份 | 任一英文别名或旧代码可能被沿用 | 主名称/城市/英文别名冲突即换店；旧英文名、集团、代码按新酒店重新核实；同店合法别名可保留 |
| 床型 | 文本中出现“大床”即可被当大床 | 明确床型描述优先；与房型名/套餐文本冲突标 `unknown`，不参与同条件最低价 |
| FlyBest 全款 | 存在 99% 和绝对容差；可能跨币种同数值判全款；混合费率块可能共用估算 | 同币种、按货币最小单位严格相等才判全款；跨币种/金额冲突不判全款；每个费率块独立归属 8%/9% |
| 积分详情 | 前端用基准乘积分自行算价值、差额、倍数和“更划算” | 只显示服务端本次兑换价值、基准、补款/费用和 `points_advantage` 结论 |
| 用户说“第二个方案” | 前端默认顺序，未反映当前筛选/展开 | 浏览器把实际筛选、展开后的可见顺序和 `ui_state` 传给服务端；草稿按 `offer_id` 取实际可见项 |
| 旧单渠道 | RollingGo 必须是管理员默认才暴露 | 启用且可用的 RollingGo 即可被模型显式选用；默认仍是查询计划偏好 |

## 4. 模型可见工具清单

#### 只读业务与知识（在账号有相应功能权限时）

`summarize_business`、`get_order_detail`、`find_unpaid_orders`、`find_supplier_payables`、`find_commission_outstanding`、`find_invoice_issues`、`find_duplicate_orders`、`search_other_income`、`search_knowledge`、`get_active_draft`。

#### 只读旅行（旅行已授权且对应渠道/能力可用时）

`get_travel_hotel_tags`、`search_travel_hotels`、`get_travel_hotel_info`、`get_travel_hotel_rates`、`compare_travel_hotels`、`search_travel_flights`、`search_travel_activities`。

- 旧单渠道 `get_travel_hotel_tags` / `search_travel_hotels` / `get_travel_hotel_info` / `get_travel_hotel_rates` 只在 RollingGo 启用、可用且有酒店价格能力时出现；不要求它是默认渠道。
- 多源 `compare_travel_hotels`、`search_travel_flights`、`search_travel_activities` 由各自渠道能力决定；客户视图会移除 `directrate_chain`、`directrate_hotel_code` 等内部字段，并对渠道枚举使用对客名称。
- 所有只读工具常驻时，模型可以不调用；服务端仍会拒绝未在本次路由可用清单中的工具调用。

#### 写/草稿工具（只在用户任务明确需要时出现）

`draft_accounting`、`draft_order_from_visible_quote`、`draft_data_change`、`draft_memory`、`update_active_draft`、`discard_active_draft`。

- `draft_order_from_visible_quote` 需要本次旅行渠道查询能力开启，且当前会话有可信的可见报价上下文。
- “只查价不要保存”或其他只读决定会移除全部 `DRAFT_WRITE_TOOL_NAMES`（包括旧草稿工具的更新/丢弃），只保留只读 `get_active_draft`。

## 5. 验证结果

最终分支头 `940b478` 上执行：

```text
node --experimental-strip-types --test tests/*.mjs
→ 72 tests / 72 pass / 0 fail

node node_modules/typescript/bin/tsc -p tsconfig.round7.json
node node_modules/typescript/bin/tsc -p tsconfig.round6.json
→ 均 exit 0

node scripts/check-round7-browser.mjs
node scripts/check-round8-browser.mjs
→ 均 exit 0
```

日志目录：`E:\hotelmanage-round7-evidence\round9\`。

- `rework01-unit-final3.log`：72/72。
- `rework01-tsc7-final3.log`、`rework01-tsc6-final3.log`：类型检查通过。
- `rework01-browser7-final2.log`、`rework01-browser8-final2.log`：最终两套浏览器回归通过。
- `rework01-handler-5.log`：包含最终 Kiwi 航班、地点纠错、FlyBest 纠错、同集团换店与双语别名等 handler 场景。

新增/改写的测试：

- 新增 `tests/round9-rework01-regression.mjs`：全部授权只读工具常驻、写工具边界、旧渠道非默认可发现、床型冲突、积分排除、`ui_state`/可见顺序归一化。
- `tests/chat-routing-regression.mjs`、`tests/chat-prompt-regression.mjs`、`tests/ai-travel-regression.mjs`、`tests/ai-workbench-eval.mjs` 及夹具：从“按关键词隐藏旅行工具”的旧期望改为“授权只读工具常驻 + 实际调用/费用/返回结果”的新期望；兜底不再注入材料/活动草稿；核心提示词与工具契约断言更新。
- `tests/round6-agent-tool-loop-regression.mjs`：加入分轮受控模型（可在看到工具错误后纠正参数）、可见方案草稿、活动草稿防覆盖、积分/机票局部排除、地点类型纠错、FlyBest 标识纠错、同集团换店与双语别名，以及 Kiwi 航班 handler 场景。原“不要查”测试改为受控模型零调用、工具仍可见、零供应商调用，并移除服务端关键词二次拦截断言，原因与本轮设计一致。
- `scripts/check-round8-browser.mjs`：新增“双早筛选 + 展开后请求的 `display_order` 与 DOM 行顺序一致、`ui_state`/可见 ID 正确”的场景；积分断言改为服务端事实，并禁止旧前端重算数字。
- 未删除既有测试文件；原 71 个测试文件 + 新增 1 个 = 72 个。

## 6. 代表用例（原话 → 可见工具/实际调用/结果）

除特别标注外，均为**本地模拟：受控模型 + 模拟 MCP 渠道，运行真实 Edge handler / 路由 / 工具循环 / 权限与聚合代码**。可见工具来自路由或测试夹具记录；调用由受控模型夹具发出，不代表真实模型一定会这样选择。

### 6.1 反例短句的工具可见性（路由单元，真实 `routeChatRequest`）

输入：`不用查积分，只查杭州柏悦现金价`、`别查机票，帮我看看北京王府半岛明天多少钱`、`先别重新查价，直接总结`、`只查价，不要保存`、`从上海直飞东京明天多少钱`、`酒店含往返接送吗`、`换成双床呢`、`只查 FlyBest`。

- 可见：上述 10 个业务/知识只读工具 + 7 个旅行只读工具（若实现提供全部），共 17 个只读能力；`get_active_draft` 仅作为只读工具可见。
- 不可见：`draft_accounting`、`draft_order_from_visible_quote`、`draft_data_change`、`draft_memory`、`update_active_draft`、`discard_active_draft`。
- `includeMaterials=false`、`includeActiveDraft=false`（测试同时传入材料和旧草稿证明不会自动注入）；不存在 `travelQueryBlocked` 字段。
- `只查价，不要保存`：`writeBlocked=true`，全部写工具被移除，所有只读工具仍在。
- `把刚才第二个方案做成草稿`：`draft_accounting` 与 `draft_order_from_visible_quote` 可见，`explicitNewOrder=false`（不是自动新建另一单），所有只读工具仍在。

### 6.2 “先别重新查价，直接总结”

- 层级：受控模型 handler。
- 可见工具：全部只读（包括 `compare_travel_hotels`、机票、活动工具）。
- 实际调用：受控模型零工具调用；`supplierToolCalls` 前后相同，RollingGo MCP 调用数为 0。
- 结果：模型根据已有上下文回答，说明未重新查询；没有新增供应商调用。

### 6.3 “只查价不要保存”（`广州瑰丽 2027-03-15 到 2027-03-17，两人，只查价不要保存`）

- 层级：受控模型 handler。
- 可见工具：只读工具与 `compare_travel_hotels`；无 `draft_accounting`。
- 实际调用：`compare_travel_hotels`，`hotel_name="Rosewood Guangzhou"`、`hotel_name_en="Rosewood Guangzhou"`、`city="Guangzhou"`、`check_in="2027-03-15"`、`check_out="2027-03-17"`、`adults=2`、`rooms=1`。
- 结果：返回参考报价；`draft=null`，没有 `order_intake_drafts` 写入。

### 6.4 “不用查积分，只查广州粤海喜来登现金价”

- 层级：受控模型 handler。返工单中的“杭州柏悦”版本在 6.1 的路由测试中按原句验证。
- 可见工具：全部只读旅行工具（包括 Directrate 是内部积分渠道，但只在授权内部视图中以渠道枚举存在）。
- 实际调用：`compare_travel_hotels`，`hotel_name="广州粤海喜来登酒店"`、`hotel_name_en="Sheraton Guangzhou Hotel"`、`check_in="2027-03-15"`、`exclude_channels=["directrate"]`。
- 结果：结果行含 Trivago、FlyBest，无 Directrate；Directrate `award` 调用数在请求前后不变（零积分调用）；没有生成草稿。

### 6.5 “别查机票，帮我看看广州瑰丽明天多少钱”

- 层级：受控模型 handler。返工单中的“北京王府半岛”版本按原句进入 6.1 路由测试。
- 可见工具：全部只读旅行工具，其中 `search_travel_flights` 仍可见（不是按“机票”二字隐藏）。
- 实际调用：`compare_travel_hotels`，瑰丽、`check_in="2027-03-15"`、`adults=2`、`rooms=1`；未调用 `search_travel_flights`。
- 结果：返回酒店报价行；测试断言当前网络请求不含 `mcp.kiwi.com`，即局部排除机票时零机票请求。

### 6.6 “从上海直飞东京明天多少钱”

- 层级：受控模型 handler，Kiwi 为模拟 MCP（`sse: true`）。
- 可见工具：`search_travel_flights` 与其他授权只读能力。
- 实际调用：`search_travel_flights`，受控模型先转换为 IATA：`origin="PVG"`、`destination="NRT"`、`departure_date="2027-03-16"`、`adults=1`、`channels=["kiwi"]`；Kiwi `search-flight` 参数 `flyFrom=PVG`、`flyTo=NRT`、`departureDate=16/03/2027`、`adults=1`、`children=0`、`currency=CNY`、`locale=en`。
- 结果：`kind="flight_channel_comparison"`；`rows[0].channel_id="kiwi"`、`status="ok"`、`itineraries[0].price=2680`、`flight_numbers=["MU523"]`；Kiwi `search-flight` 调用 1 次；FlyBest/Trivago/Directrate 调用计数不变。没有查询酒店或活动渠道。

### 6.7 “把刚才第二个方案做成草稿”（浏览器 + handler）

- 层级：本机浏览器（真实页面/脚本/样式 + 模拟后端）+ 受控模型 handler。
- 浏览器：构造 6 个房型（4 个双早、2 个无早），点击双早筛选并展开后发送 `把刚才第二个方案做成草稿`。请求 `recent_travel_context.display_order` 与页面 `.r8-rate-row` 实际顺序完全一致；`ui_state.filters.meal="double"`；`ui_state.visible_offer_ids` 与可见顺序一致；展开后顺序包含第 4 个双早房型，不包含被筛掉的无早房型。
- handler：上下文中有两个可见方案，受控模型调用 `draft_order_from_visible_quote`，`offer_id="offer-visible-2"`。
- 结果：后一个可见方案 `Twin Room` 被预填；`service_date="2027-03-15"`、`check_out_date="2027-03-17"`、`rooms=1`、`nights=2`、`meal_plan="Breakfast for 2"`、`cancel_policy="refundable"`；客户、预订人、GMV、成本、已付款/收款、开票、佣金等字段不存在；notes 含 `offer-visible-2` 和“不是成交价、GMV”；没有写 `orders`；草稿状态为 pending，需用户核对并手动保存。
- 已有活动草稿时：同一调用被拒绝，返回“当前会话已有待确认订单草稿……不得静默覆盖”错误；旧草稿 `product="旧房型"` 保持不变，工具调用状态为 `failed`。

### 6.8 喜来登 → 瑰丽（模拟模型遗留旧英文名、旧集团、旧代码）

- 层级：受控模型 handler，Directrate/MyTour/FlyBest/Trivago 为模拟 MCP。
- 第一轮：`compare_travel_hotels` 只提供喜来登中英文名，模型未传集团/代码；服务端按品牌补 `marriott`，Directrate `hotels` 解析为 `GZ-SH`，`award` 返回 56,000 分/晚，`query.check_out="2027-03-16"`。
- 第二轮：换瑰丽，受控模型故意遗留 `hotel_name_en="Sheraton Guangzhou Hotel"`、`directrate_chain="marriott"`、`directrate_hotel_code="GZ-SH"`。
- 结果：执行前清除旧英文名、旧集团和旧代码；`query.hotel_name="广州瑰丽酒店"`、`hotel_name_en` 为空、`directrate_chain` 为空；瑰丽没有 Directrate 计划/行；Directrate `award` 调用数不再增加。

### 6.9 同集团换店与合法中英文别名

- 层级：受控模型 handler。
- 同集团换店：已核实喜来登 `GZ-SH` 后，换到 `广州正佳广场万豪酒店` / `Guangzhou Marriott Hotel Tianhe`，模型仍带 `directrate_chain="marriott"` 和 `GZ-SH`。执行前清掉旧代码，保留仍匹配的 `marriott` 集团；Directrate 用 `GZ-MH` 重新解析并查询积分；切换后的 `award` 调用都使用 `GZ-MH`，不借用 `GZ-SH`；结果含新酒店积分行。
- 合法别名：喜来登上下文之后，模型用 `hotel_name="Sheraton Guangzhou Hotel"`、`hotel_name_en="广州粤海喜来登酒店"` 并带 `marriott`/`GZ-SH`。服务端识别为同一家酒店，保留两个合法别名和已核实代码，结果仍命中喜来登积分行。

### 6.10 道旅 `place_type` 填错后的纠正

- 层级：受控模型 handler，真实酒店工具 handler + RollingGo 模拟 MCP（支持 `searchHotels` 和 `getHotelDetail`）。
- 第 1 轮：`search_travel_hotels` 传 `destination="Guangzhou"`、`place_type="City"`；工具返回可操作错误：`不支持的地点类型「City」。place_type 只能使用：城市、景点、机场、火车站、地铁站、酒店、区/县、详细地址；destination 才是要搜索的城市、景点、机场或酒店名称。`
- 第 2 轮：同一工具改为 `destination="Rosewood Guangzhou"`、`place_type="酒店"`；RollingGo `searchHotels` 返回 `Rosewood Guangzhou`，结果 `query.place_type="酒店"`。
- 第 3 轮：`get_travel_hotel_rates` 用 `hotel_id="900001"`、日期 2027-03-15/16、1 间、2 成人；RollingGo `getHotelDetail` 返回房型报价参考 `rates`。
- 结果：工具调用状态依次 `failed`、`completed`、`completed`；不仅重试了次数，最终拿到了正确酒店及有效房型参考。

### 6.11 FlyBest 酒店标识缺失/未匹配后的纠正

- 层级：受控模型 handler，FlyBest/MyTour 为模拟 MCP，酒店资料有瑰丽（Rosewood）档案。
- 第 1 轮：`compare_travel_hotels` 只传 `channels=["flybest"]`，缺酒店名；返回“请提供具体酒店名称”。
- 第 2 轮：传 `hotel_name="Unknown Hotel Guangzhou"`；MyTour `find_hotel` 返回空候选，FlyBest 行给出 SVAMI/MyTour 未解析的可操作错误（匹配 `/SVAMI|未解析|未找到|查不到/`），不猜代码、不用城市搜索。
- 第 3 轮：传 `hotel_name="Rosewood Guangzhou"`、`hotel_name_en="Rosewood Guangzhou"`、`city="Guangzhou"`、`channels=["flybest"]`、日期 2027-03-15/16、2 成人、1 间；最终结果只含 FlyBest 行，`status="ok"` 且有有效 offer；`query.hotel_name="Rosewood Guangzhou"`。

### 6.12 FlyBest 费率归属与积分/床型回归

- 层级：本地纯函数/回归测试。
- 全款：税前 2500，`charge_at_booking` 等于总价 → 9% → 预计佣金 225；担保或部分预付 → 8% → 200。
- 严格金额：`flyBestAmountsMatchFull(990, 1000, "CNY", "CNY") === false`；`USD 1000` 对 `CNY 1000` 为 false；`JPY 1000` 对 `JPY 1000` 为 true（0 位最小单位）。
- 混合费率文本：`PARTIAL ADVANCE` 8%、`FULL ADVANCE` 9%、`CROSS CURRENCY` 8%，逐方案归属。
- 床型：`roomName="Classic King Room"` + `bedTypeDescription="2 Single Beds"` → `unknown`；`roomName="Twin Room"` + 同样明确床型 → `twin`。
- 积分 UI（浏览器）：显示“积分参考”、`¥332`、`¥410`、`本次兑换价值低于服务端参考基准`；不再出现旧前端重算的 `¥2,193.5`、`¥417.3`、`1.23 倍`、`同条件现金更划算`。

### 6.13 普通用户与内部账号

- 层级：已有的受控模型 handler 旅程在本轮继续通过。
- 普通用户查喜来登：模型故意带 `directrate_chain`/`directrate_hotel_code`，服务端仍按客户视图跳过 Directrate；Directrate `hotels`/`award` 调用数不变；`customer_pricing=true`；结果无 Directrate、无 points offer；返回体和模型请求均不含 `directrate` 内部字段。
- 同条件内部/客户查询的金额与加价规则沿用上一轮已验证路径；本轮没有改对客加价逻辑。真实账号全角色实测仍需另授权验证。

## 7. 验证层级与待验

| 层级 | 本轮是否执行 | 说明 |
| --- | --- | --- |
| 本地模拟：受控模型 + 模拟渠道，真实 handler/路由/工具循环/权限/聚合 | 是 | 72/72 单测；Round 7、8 浏览器通过 |
| 真实模型 + 模拟渠道（至少 30 条盲测，不预填工具/参数/顺序） | **否，待验** | 本轮没有调用真实模型；受控夹具不能证明真实模型会按新提示词自主查价、局部排除或零调用 |
| 真实供应商 | **否，待验** | 未调用 RollingGo、Trivago、FlyBest、Directrate、Ctrip、Kiwi、Viator；未使用旧付费额度 |
| 线上浏览器 | **否，待验** | 未部署；生产页面、Function、模型未联调 |

### 7.1 已知边界与风险

- **真实模型行为是本轮最大待验项。** 所有反例只由受控模型证明“工具可见 + 传参/服务端规则 + 零/一次调用链路”可走通。真实模型是否会在“先别重新查价”时零调用、在“别查机票”时不调用航班、在“不用查积分”时传正确排除参数、在 30 条盲测中不误调用，仍需复审方盲测。按返工单要求，未授权不得执行真实模型或真实供应商联调。
- 已删除服务端按关键词否决整个查询及执行层二次拦截；因此“不要查”完全依赖模型遵守提示词。若真实模型仍然发出查询，服务端会在权限和工具可用范围内执行，不会再用正则猜测语义拦截。这是本轮按需求做出的设计取舍，已如实记录。
- 所有授权只读工具常驻可能增加真实模型的无关调用（例如酒店问题调用航班/活动，或本轮未要求时调用 `compare_travel_hotels`）。受控测试证明链路和零调用选择可行，但成本/误调用率需真实模型盲测统计。工具说明、核心提示词已提示“看到工具不等于必须调用”和服务范围。
- `legacyHotelChannelAvailable` 现在让 RollingGo 启用即暴露旧单渠道工具（此前必须默认）。模型可能在需要多渠道比较时选旧工具；提示词和工具说明指向 `compare_travel_hotels`，但真实选择率待验。
- 可见顺序：`currentVisibleTravelView` 取页面最后一个已完成价格板，跳过 live 板；浏览器场景覆盖单板筛选 + 展开。多个历史板/并发 live 板的歧义仍应依提示词先澄清；上下文限制仍为 16 行、120 个方案、120 个 display_order，超出会标记 `truncated`。
- 整页重载后的内部结构化旅行历史仍被既有数据库触发器脱敏；最近上下文仅存在于当前页面内存，不写数据库、不写回普通消息历史。此边界与上一轮相同。
- 报价转草稿基于当前可见快照，不自动刷新供应商；notes 带来源 `offer_id` 和取价时间，用户必须核对时效与方案。不会把报价当成交、GMV、已收款或已付款，不会自动保存。
- 本轮没有改客户加价、积分基准数值、渠道停用/授权、缓存键、直接报价流式事件和已下线渠道策略；这些沿用上一轮实现并通过现有回归。
- 未新增真实渠道或支付/下单能力；FlyBest 的修改只在既有费率解析/预估层，没有改其端点、认证、SVAMI 查号顺序或真实回包结构。

## 8. 回退方法

工作树除上一轮遗留的原型未跟踪文件外，无未提交源码改动；原型文件未加入本分支。

- 整体回到返工前：`git switch round9-autonomous-pricing && git reset --hard ca345bf`（仅在确认不需要保留返工提交时使用）。
- 按提交逆序撤销：`git revert --no-edit 940b478 23292c5 cb48820 a889cd2 0fb3ed6`。
- 只回退 AI 自主可见性/提示词/路由：`git revert --no-edit a889cd2`（注意 `23292c5` 的航班工具说明与 handler 测试可能依赖它，按需一并回退）。
- 只回退服务端报价事实：`git revert --no-edit 0fb3ed6`。
- 只回退前端可见顺序/积分 UI 与相关测试：`git revert --no-edit cb48820`。
- 本轮没有数据库迁移，不需要回滚生产表；没有部署，不需要回滚 Edge Function 或 Pages。回退代码后需重跑完整测试。

## 9. 复审入口与重点风险

建议按顺序阅读：

1. `supabase/functions/ai-accounting/chat-routing.ts`：只读常驻、写工具边界、无关键词旅行决策、显式新草稿保护。
2. `supabase/functions/ai-accounting/index.ts`：核心提示词、工具契约、新增草稿工具、循环与身份清理。
3. `supabase/functions/ai-accounting/travel-pricing.ts`、`travel-keyed-providers.ts`、`travel-room-match.ts`：FlyBest 严格全款、逐方案 8%/9%、床型冲突。
4. `supabase/functions/ai-accounting/travel-context.ts`、`public/app.js`、`public/round8-quote-ui.js`：实际筛选/展开顺序、`ui_state`、积分只读服务端字段。
5. 测试：`tests/round9-rework01-regression.mjs`、`tests/round6-agent-tool-loop-regression.mjs`、`scripts/check-round8-browser.mjs`。

重点复审风险：

- **真实模型 + 模拟渠道 30+ 盲测未执行**；不能用本轮受控模型结果替代。
- **工具常驻但依赖模型自律**：“不要查”已无服务端关键词拦截，必须验证真实模型不会在用户明确停止查询后继续访问供应商。
- **所有只读工具可见后的误调用与费用**：需要盲测统计查价成功、误调用、漏调用、错店、错价、重复请求和耗时。
- **草稿工具与活动草稿**：服务端已防止 `draft_accounting` / `draft_order_from_visible_quote` 静默覆盖；仍需确认真实模型会按提示先询问更新还是新建。
- **旧单渠道非默认可见**：确认不会让模型绕过渠道默认规划或重复消耗配额。
- **线上与真实供应商**：均未授权执行，待复审后另行安排；本分支不部署。
