# 第九轮第三次返工交接｜判断、报价事实、工具收尾与聊天 UI

- 分支：`round9-autonomous-pricing`
- 返工起点：`fdfd04a`（第三次返工要求；上轮代码 `5834b6b`）
- 本次代码与测试提交：`7679874`、`89dbf3b`、`1e0fed6`、`85d844a`
- 写本文档前的代码 HEAD：`85d844a`
- 本文档单独提交，不包含在上述代码提交或截图提交中。
- **未合并 `main`，未部署，未改生产配置，未新增数据库迁移，未修改线上历史或生产库；没有调用真实模型、真实供应商、真实 OAuth 或线上浏览器，没有消耗真实额度。** 所有“调用次数”均为本地受控模型、模拟供应商 / 本地夹具、内存 Supabase 或 PGlite 的记录，不是真实计费。
- UI 修改及修改前后截图在 `85d844a` 独立提交；本轮未重置或回退此前并发 UI 提交 `20f8cec`，也未把 `20f8cec` 计入本轮验收。

## 1. 提交清单

| 提交 | 范围 |
| --- | --- |
| `7679874` | 服务端报价事实与结构化表达：可保留判断 / 推荐 / 澄清 / 未解决项，可信字段渲染、失败来源和多房间金额口径；新增 `tests/round9-rework03-regression.mjs`，同步旧币种测试只允许真实的 USD 权益说明 |
| `89dbf3b` | 任务范围与渠道身份模块：可见报价时的草稿能力声明、道旅英文别名优先搜索与同城候选过滤、城市资料补全 |
| `1e0fed6` | 真实 handler 集成与工具循环收尾：5 个工具回合 + 1 次保留的无工具整理，重复成功调用收敛，模型续写 / 整理失败后的安全部分结果，auth 错误分类，旅行能力上下文和 handler 回归 |
| `85d844a` | UI：酒店推荐卡自适应布局、无图 / 无价 / 无链接 / 长标题 / 破图处理、手机会话覆盖抽屉、键盘与触屏交互、缓存版本和修改前后截图 |
| 本文档提交 | `docs/round9-rework03-handoff.md` |

前两个提交是模块级准备，真实 handler 的集成在 `1e0fed6` 完成；最终代码 HEAD 的完整测试见第 5 节。

## 2. P0-1 保留判断，报价必须有依据

### 2.1 改前问题与改后行为

| 点 | 改前 | 改后 |
| --- | --- | --- |
| 有报价时的回答 | 固定报价列表覆盖整段回答，并清除澄清标记 | 模型可保留不含具体报价断言的判断、偏好、追问和下一步；具体报价、权益、房型、库存、退改、积分和佣金由事实账本组织 |
| 模型协议 | 主要只有 `answer`、`travel_refs` 和 `needs_clarification` | 扩展 `clarification`、`recommendations`、`unresolved`；旧 `travel_refs` 仍兼容 |
| 澄清 | 有报价结果时可能被抹掉 | `needs_clarification` 与 `clarification` 保留；候选引用必须指向当前候选酒店，未确认候选不显示成已选酒店 |
| 推荐 | 模型自由写理由，无法校验 | 服务端按方案字段核实早餐、退改、权益和偏好理由；无效理由只降级该理由，不能编造理由；同一方案多个理由合并为自然表达 |
| 权益 | 只显示早餐 / 退改摘要，消费额度容易丢 | 方案 `perks` 原样显示，例如“权益：每日早餐、USD 100 酒店消费额度”；消费额度不被当成折扣或佣金 |
| 多房间 | `price_per_night` 容易被读成所有房间 / 多晚金额，人数表达不完整 | 分别显示“每间每晚”、多间时的“每晚合计”和“全程”；范围头部显示“2 间，每间 2 成人，共 4 成人” |
| 取消截止 | 只显示退改类别 | 有结构化 `cancel_deadline` 时按原值 / 原偏移显示；`Z` 仅转成可读 UTC 后缀，不做时区换算 |
| 失败渠道 | 有效方案与失败渠道可能混在一起或被省略 | 先显示有效方案；每行按状态说明未匹配、需要条件、暂不可用、停用、不适用或查询未成功，保留安全错误提示；区分是否需要单独重试 |
| 上下文追问 | 只要带范围声明 / 其他工具就可能跳过旧事实校验 | 同一轮调用 `set_travel_scope`、知识库或订单工具，也仍检查旧上下文事实；错误旧断言不展示，保留明确的“未经服务端重新核实、未重新查询”上下文说明一次 |
| 旧价重复提示 | 同一回答可能出现两段旧价 / 未核实提示 | 上下文路径合并为一次提示；未核实快照仍不是新报价凭证 |

### 2.2 实现要点

- `travel-facts.ts`
  - `renderTravelFactResponse()` 返回结构化结果：
    - `answer`：自然文字；
    - `needs_clarification` / `clarification`：保留待确认字段和真实候选 `fact_ref`；
    - `recommendations`：保留方案引用、已核实理由、理由代码和 `verified` 状态；
    - `unresolved`：模型提出的缺失条件 + 服务端从失败行推导出的来源状态。
  - `sanitizeTravelNarrative()` 只在存在可信事实账本时过滤模型原句：含数字、已知房型 / 酒店 / 渠道名、`fact_ref` 或旅行报价关键词的句子不直接拼接；不含具体断言的判断句保留。不是按“整段回答”全部覆盖。
  - 默认展示每行一个代表方案（最多 4 个），其余由下方报价表承载；有明确 `travel_refs` / `recommendations` 时按引用展示，避免把整张表重复成文字。
  - `offerLine` 增加 `perks`、取消截止、库存 / 需确认状态；“每间每晚”和“每晚合计”分别取 `price_per_room_per_night` / `price_all_rooms_per_night`，全程取 `total_price`。任何金额仍从服务端字段读取，不乘算补值。
  - 客户视图继续过滤 points 报价和内部字段；推荐与未解决项对客户再做安全过滤。
  - 旧的 `renderTravelFactAnswer()` 保留为兼容包装，未破坏既有单元调用。
- `index.ts`
  - 用 `renderTravelFactResponse()` 合并模型判断与可信事实；不再在发现报价后把 `needs_clarification` 强制改成 false。
  - 无工具上下文追问即使同轮调用了范围声明、知识库或业务工具，也按事实检测触发上下文保护；不会因为“已经做过其他工具”就放行旧价格。
  - 无任何可信报价来源但模型引用了旅行事实时，构造空事实账本，保留安全判断并明确要求重新查询。
  - 客户视图在工具结果 / 最终响应中继续执行白名单过滤。
- 提示词
  - 增加本轮 `travel_capabilities` 能力摘要（内部显示真实名称、能力、`customer_name`；客户只显示对客名称，不暴露内部渠道 ID / 内部产品）。
  - 明确模型只在 `answer` 中保留判断、偏好、追问和下一步；具体报价、积分、佣金、权益、房型、库存、退改和取价时间由服务端根据引用填入。
  - 草稿能力由可见报价上下文提供，不依赖“弄个 / 搞个”等动词列表；翻译、咨询和明确否定建单保持零写入。

### 2.3 关键证据（除标注外，均为本地 handler / 纯函数）

| 场景 | 模型替身输入 / 工具调用 | 服务端最终用户结果 |
| --- | --- | --- |
| 同名酒店分属两城市 | `search_travel_hotels` 1 次；模拟供应商返回同名广州、上海两家；受控模型最终 `needs_clarification:true`、`clarification:{field:"city",candidate_refs:[H1,H2]}` | 答案先保留“请告诉我选哪个城市”，再显示“需要确认城市”，列出广州珠江新城、上海外滩两家候选，明确写“候选酒店（待确认，尚未当作已选酒店）”；`needs_clarification` 与 `clarification.candidate_refs` 均在响应中。第二轮指定广州后 `compare_travel_hotels` 仅取 `hotelId/name=gz-1`，没有合并上海分店 |
| 权益美元消费额度 | 1 次 `compare_travel_hotels`，FlyBest 模拟结果含 `perks:["每日早餐","USD 100 酒店消费额度"]` | 最终文字含“权益：每日早餐、USD 100 酒店消费额度”；原有“错误币种”测试仍拒绝伪造的 `USD 2000` / 错每晚全程价格，但允许真实权益中的 USD 金额 |
| 退改推荐与截止时间 | 纯函数事实账本：Garden Twin `free_cancel`、`cancel_deadline:"2027-03-14T16:00:00+08:00"`；King City `non_refundable`、无早餐；受控模型 `recommendations` 同时引用两项并给无效早餐理由 | 答案保留“综合来看……可以优先看退改更灵活的方案”等非事实判断；错误“每晚 1 元 / 含早可退”句子被移除。Garden Twin 的退改和 `USD 100` 权益理由合并为“退改条件相对更宽松（取消截止 2027-03-14T16:00:00+08:00）；包含权益「USD 100 酒店消费额度」”；King City 的早餐理由被降级但方案本身仍可被推荐；列出“儿童年龄未提供” |
| 2 间房、每间 2 成人、2 晚 | 纯函数 `renderTravelFactResponse`，`rooms:2, adults_per_room:2, nights:2`，方案 `price_per_room_per_night:2100, price_all_rooms_per_night:4200, total_price:8400` | 最终文字：“2 晚，2 间，每间 2 成人，共 4 成人”；“每间每晚 CNY 2100”；“每晚合计 CNY 4200”；“全程 CNY 8400”；未把 4200 当全程或把 4 成人当单人 |
| 一家成功，另一家超时 | 纯函数事实账本：Trivago 返回 King Room，RollingGo 行 `status:error`、消息“主渠道查询超时，请稍后再试。” | 答案先显示 King Room / 每晚 CNY 1000；随后“主渠道：查询未成功（主渠道查询超时，请稍后再试。）；可单独重试该渠道”；用户文本不出现原始 `error` 状态码；`unresolved` 含“主渠道：查询未成功” |
| 旧报价追问 + 范围 / 知识库 / 订单工具同轮 | 先真实 compare 得到 56,000 分上下文；下一轮受控模型调用 `set_travel_scope(stop)`、`search_knowledge`、`get_order_detail`，再写“含早可退，每晚 1 元，全程 2 分” | 供应商模拟调用增量 **0**，`travel_results:[]`，`travel_context_protected:true`；答案保留旧 56,000 分事实且标注“未经服务端重新核实 / 未重新查询”；错误 1 元 / 2 分 / 含早可退均不展示；工具状态为 completed 的三项记录保留 |
| 客户视图 | 客户视图 compare，最终模型文本故意写内部佣金、积分、内部渠道与 1 元 | 返回 `customer_pricing:true`；文字只有对客金额；响应 JSON 不含 `佣金`、`积分`、`points_per_night`、`directrate`、`FlyBest`、`Trivago`、`RollingGo` |

说明：P0-1 的服务端事实渲染和边界在纯函数 / 真实 handler 两层验证；第 8 轮浏览器的客户报价复制、价格表、多房间 / 儿童夹具和流式终态仍全部通过。服务端最终响应与 UI 的关系是：`data.answer` 为自然文字，`data.clarification` / `data.recommendations` / `data.unresolved` 为同次响应的结构化字段，`data.travel_results` / 报价表为有效明细。

## 3. P0-2 达到工具上限不能丢失已有报价

### 3.1 改前与改后

| 点 | 改前 | 改后 |
| --- | --- | --- |
| 工具循环 | 最多 6 个模型回合，每个回合都可继续调用工具；第 6 回合后直接 HTTP 502 | 最多 **5 个工具回合 + 1 个保留的无工具整理回合**，总模型请求预算仍为 6；整理成功后正常返回，不再因第 6 次继续调用直接 502 |
| 相同参数重复 | 成功调用也可重复消耗回合 / 配额 | 同一工具、相同归一化参数且中间没有状态变化时，只保留首次成功；后续调用在执行前返回“请使用已有结果”，不会再次进入供应商分支。失败路径仍保留原有两次重试上限 |
| 合理纠错 | 修改参数可重试，但缺少明确进展记录 | 参数、城市、别名或酒店身份变化产生不同签名；草稿 / 范围等状态变化会推进状态版本，允许合理重查。相同失败签名继续沿用两次上限 |
| 模型整理失败 / 继续调用 | 无整理机会 | 第 6 次仍只返回 tool_calls、无内容或抛错时，使用已累积的可信结果走同一 `finalizeChatResponse()`，HTTP 200，`incomplete:true`，答案附“本轮未能完成最终整理，以上为已经取得的结果” |
| 局部模型超时 | 可能外层 500，之前拿到的报价丢失 | 已有工具进展时继续走无工具整理；整理也失败才用相同安全收尾返回部分结果。没有任何进展时才保持失败响应 |
| 全部未查到 / 上游拒绝授权 | 可能被当成正常成功，或丢失错误区分 | 失败行进入最终文字和 `unresolved`；授权错误由 `TravelProviderError.status` 分类为 `AUTH_UNAVAILABLE`，显示“授权暂不可用”，不显示价格，不写“已查询到 / 已成功查询” |
| 运行记录与重复写入 | 超限直接 502，运行记录与结果分离 | 正常完成 `completed`；保留整理后 `completed`；部分收尾 `completed_partial`。草稿保存仍在工具成功后幂等持久化，收尾只补未保存草稿，不重复写订单或草稿 |

### 3.2 证据：四条要求的路径

以下均为本地真实 handler + 受控模型 + 模拟 MCP。`state.modelRequests` 记录模型请求，`state.writes` 记录内存 Supabase 写操作；数值不是真实计费。

| 路径 | 受控模型 / 工具调用 | 最终 HTTP / 用户文字 / 运行记录 |
| --- | --- | --- |
| 前面已取到价格，最后一步继续调用 | 第 1 轮 `compare_travel_hotels`（Rosewood，2 成人 1 间）成功；第 2–5 轮依次 `get_order_detail`、两次不同 `search_knowledge`、`get_active_draft`；第 6 次模型响应仍发出 `search_knowledge({query:"这一步不应执行"})` | HTTP 200；`tool_calls` 5 项、第 6 个尝试未执行；模型请求 **6** 次（5 次带工具、第 6 次无 `tools`）；最终答案保留权益价 / 公开价报价并附部分结果说明；`incomplete:true`；运行记录 `current_step:"completed_partial"` |
| 最后一步才查到 | 第 1–4 轮订单 / 知识 / 草稿读取，第 5 轮 `compare_travel_hotels` 才拿到瑰丽报价；第 6 次无工具整理返回带 `travel_refs` 的完整回答 | HTTP 200；工具 5 项；模型请求 **6** 次；最终答案包含报价 / CNY；`incomplete` 不出现；运行记录 `current_step:"completed"` |
| 全部未查到 | 仅启用 RollingGo，`compare_travel_hotels(channels:["rollinggo"])` 1 次；模拟 `searchHotels` 返回空 | HTTP 200；1 次 compare / 1 次模拟搜索，行 `not_found`、0 offers；最终答案“本次没有取得可用报价。”+“未匹配到目标酒店”；无 CNY 价格 |
| 上游拒绝授权 | 仅启用 RollingGo，`compare_travel_hotels(channels:["rollinggo"])` 1 次；模拟 MCP `tools/call` 返回 HTTP 401 | HTTP 200；1 次 compare，行 `status:error`、0 offers；错误分类为 `AUTH_UNAVAILABLE`；最终答案含“本次没有取得可用报价”“授权暂不可用”“可单独重试该渠道”，不含“已查询到 / 已成功查询”；工具结果保留错误行 |
| 模型续写 / 整理超时（补充） | 第 1 轮 compare 成功；第 2 次模型请求与第 3 次整理请求均被测试替身返回 504 | HTTP 200；模型请求 **3** 次；compare 1 次；保留成功报价并附部分结果说明；`completed_partial` |
| 同参重复（补充） | 同轮两次相同 `compare_travel_hotels` | 第 1 次 completed；第 2 次在 provider 前 failed，返回“相同参数成功执行过”；`assistant_tool_calls` 2 条均记录，模拟 provider 只进入首次调用 |

### 3.3 边界与说明

- 模型请求总数仍为 6：5 次可调用工具 + 1 次保留整理；没有通过增加无限步数解决。复杂任务可能需要多轮真实工具调用，真实盲测应验证此预算是否足够。
- 整理回合使用最后的 system 指令禁止再调用工具；若真实模型仍输出 tool_calls、空内容或请求失败，服务端回退，不执行额外工具。
- 重复调用收敛只在本轮内生效，且以工具名、归一化参数和状态版本判断；有新的用户请求、范围 / 草稿状态变化或参数变化时可以重新执行。
- `assistant_runs` 新增的 `completed_partial` 是 `current_step` 文本，不是数据库枚举迁移；本轮没有新增 SQL 迁移。
- 授权拒绝在本地用 HTTP 401 模拟；真实供应商 401/403、OAuth 过期和生产运行状态仍待真实环境验收。

## 4. P1 自然语言任务和权限范围

### 4.1 转订单草稿能力

- `chat-routing.ts` 新增 `hasVisibleTravelQuote` 输入。只有当本次 `recent_travel_context` 有当前可见 `display_order` / `visible_offer_ids` 且旅行可用时，才把 `draft_order_from_visible_quote` 加入模型可用工具；不新增“弄个 / 搞个 / 做成”等动词名单。
- `index.ts` 把真实上下文可见性传入路由；提示词明确只有明确要求预填 / 生成订单草稿时才调用，翻译、咨询、比较和否定建单不调用；`route.writeBlocked` 仍从可用集合移除写入工具。执行层继续校验 `offer_id` 必须来自当前可见顺序，已有活动草稿不可静默覆盖。
- 证据（本地 browser fixture 的可见报价上下文，不调用供应商）：
  - `第二个也弄一份，可以吗？` + 可见第二项：模型工具里**有** `draft_order_from_visible_quote`，受控模型零调用，`order_intake_drafts` 写入 0，响应 `draft:null`。
  - `把第二个翻译成英文，只要翻译。`：能力仍可发现，但模型零调用，0 写入。
  - `只翻译第二个，不要生成草稿。`：`writeBlocked:true`，工具被移除，0 写入。
  - 明确让受控模型调用 `draft_order_from_visible_quote({offer_id:"offer-visible-2"})`：1 次工具调用，1 条 pending 草稿 insert，`order.product:"Twin Room"`、`rooms:1`、`guest_count:2`，备注保留稳定 `offer-visible-2`，`orders` 写入 0。

### 4.2 换酒店继续兑换

- 这是对已有 `TravelTaskScope` 的回归验证：先前明确只查 Directrate / 兑换时，换同集团新酒店仍保持范围；旧酒店代码由会话上下文清理，重新按新名称 / 集团解析。
- 证据：先 `set_travel_scope({service:"hotel", mode:"only", channels:["directrate"]})`，再 `compare_travel_hotels(channels:["all"])` 查瑰丽；下一轮带旧上下文切换到广州正佳广场万豪，仍传 `channels:["all"]`、旧 `directrate_hotel_code:"GZ001"`。最终只返回 Directrate 行；工具请求中的旧代码已清除；新结果 `query.directrate_hotel_code:"GZ-MH"`；Directrate award 调用均使用 `GZ-MH`；Trivago / FlyBest 模拟调用计数不增加。
- 模型临时探索只查某渠道仍不当作禁止其他渠道；用户明确改口 `mode:all` 或开始独立任务可重置。这一行为由既有 P1 范围测试继续覆盖。

### 4.3 无权限时不扩大查询

- `travel_capabilities` 向模型提供当前角色实际可查渠道、名称、对客别名和产品能力。客户视图只得到 `奢隐 / 海外公开价 / 高端权益价` 等对客名称和“现金 / 公开参考价 / 高端权益价”等能力，不得到 `directrate/flybest/trivago/mytour/rollinggo` 内部映射。
- 提示词明确：当前不可见的产品不能被现金、机票、活动或隐藏渠道替代；先说明无法提供，可以询问是否改查已列出的现金 / 公开价，用户同意后再调用。未新增关键词路由或额外分类模型。
- 证据：
  - 客户只问“只看积分兑换的瑰丽房价”：受控模型零工具调用，供应商调用增量 **0**，`travel_results:[]`；最终用户文字为“当前对客视图无法提供积分兑换报价。可以改查已列出的公开现金价，需要我查吗？”。能力摘要和响应 JSON 均不含内部渠道 ID / 真实品牌；模型可用工具中仍可见 compare，证明是模型自主零调用而非工具被关键词隐藏。
  - 内部“同时查现金和积分”正例仍返回 Directrate 与 Trivago / FlyBest 行；既有“局部排除积分后补查现金”“停止后恢复”回归继续通过。

### 4.4 道旅中英文匹配

- `queryRollingGoHotel()` 现在使用模型提供的有效英文名 / 已确认资料别名选择供应商搜索项；中文主名称 + 英文别名时优先把英文名作为第一次 `searchHotels` 的 `place`，匹配时同时接受中文、英文和合法别名。
- `decideHotelMatch` 使用候选城市（从 `city` / `cityName` 补全）过滤；城市不一致或名称仅相似时不合并同名异城 / 不同分店。只有第一次别名没有匹配到目标时才尝试下一个别名；使用英文名成功时不额外搜索中文，不因双语名称无条件多请求。
- 证据：
  - 受控模型调用 `compare_travel_hotels`（`hotel_name:"瑰丽酒店"`, `hotel_name_en:"Rosewood Guangzhou"`, `city:"Guangzhou"`, `channels:["rollinggo"]`）；模拟供应商返回同名广州 / 上海两家。实际 `searchHotels` **1 次**，`place:"Rosewood Guangzhou"`；随后 `getHotelDetail` 参数为 `name:"gz-1"`，选中广州那家；上海候选被城市过滤。
  - 另一个夹具让英文首查返回空、中文别名有结果：实际 `searchHotels` **2 次**，`place` 依次为 `Rosewood Guangzhou`、`瑰丽酒店`，第二轮找到目标；说明第二请求只在首查未命中时发生。
- 真实道旅索引是否按英文、中文别名返回不同候选，以及真实同名异城 / 不同分店的数据质量，仍需真实供应商验收；不能从模拟回包推断。

## 5. 验证结果与证据

最终代码（写本文档前 HEAD `85d844a`）上执行：

| 命令 | 结果 | 日志（仓库外 `E:\hotelmanage-round7-evidence\round9\`） |
| --- | --- | --- |
| `node --experimental-strip-types --test tests/*.mjs` | **74 / 74 pass，0 fail**（原 73 + 新增 `round9-rework03-regression.mjs`） | `rework03-unit-final.log` |
| `node node_modules/typescript/bin/tsc -p tsconfig.round7.json` | exit 0 | `rework03-tsc7-final2.log` |
| `node node_modules/typescript/bin/tsc -p tsconfig.round6.json` | exit 0 | `rework03-tsc6-final2.log` |
| `node scripts/check-round7-browser.mjs` | exit 0：渠道管理、Secret 对话、保存 / 测试 / 授权交接、响应布局和多源比较卡通过 | `rework03-browser7-final.log` |
| `node scripts/check-round8-browser.mjs` | exit 0：客户隔离、多房、积分、流式 / 超时、刷新、上下文、受保护历史、并发等全部通过 | `rework03-browser8-final.log` |
| `node scripts/check-round9-rework03-browser.mjs --mode=after` | exit 0：**18** 条截图 / 场景记录（含抽屉关闭后截图和触屏切换状态） | `rework03-ui-after-final2.log` |
| `node scripts/check-round9-rework02-sql.mjs` | 通过：PGlite 保护触发器旧行不改写、新保护行脱敏、对客 / 普通对照 | `rework03-sql-rework02-final.log` |
| `node scripts/check-round2-sql.mjs` | 通过：全量迁移、权限 / RLS、订单 / 草稿原子保存、事务导入 / 回退 / 重导入 | `rework03-round2-sql-final.log` |

修改前 UI 截图标尺使用 `fdfd04a` 临时 worktree（同一脚本、同一夹具）采集，脚本日志为 `rework03-ui-before-baseline-worktree3.log`；该 worktree 已在截图复制后移除。修改后 UI 截图来自当前工作树，使用 `rework03-ui-after-final2.log`。

新增 / 修改的测试：

- `tests/round9-rework03-regression.mjs`：新的事实响应协议、判断保留、推荐理由核准、候选澄清、失败来源、多房间金额、格式与提示词单测。
- `tests/round6-agent-tool-loop-regression.mjs`：P0-1 同名城市候选与选择、权益和币种、同轮范围 / 知识 / 业务工具的旧上下文、P0-2 循环预算、重复收敛、模型超时、空结果、授权失败、P1 草稿上下文与明确拒绝、兑换范围换酒店、客户不可见产品零调用、现金 + 积分正例、道旅英文别名与回退。
- `tests/chat-prompt-regression.mjs`、`tests/chat-routing-regression.mjs`：`travel_capabilities`、结构化 JSON 字段、可见报价草稿能力的上下文条件、旧只读约束和无写入约束。
- `tests/round9-rework02-regression.mjs` 与既有 73 项测试保持；本轮未删除或弱化旧断言。唯一调整的旧币种断言是允许已核实权益中的 `USD 100 酒店消费额度`，同时继续拒绝错误的 USD 房价和每晚 / 全程错配。
- `scripts/check-round9-rework03-browser.mjs` + `output/round9-rework03-ui/`：真实页面 / 脚本 / 样式 + 本地静态服务器 + 内存后端 + 合成酒店 / 会话夹具；断言根页面无横向溢出、单项占满、两项等宽、宽屏自适应分列、标题完整、按钮 / 价格不重叠、破图回退、抽屉在视口内、发送可达、关闭 / Esc 焦点返回、触屏选会话和键盘路径。

## 6. UI 返工与截图

### 6.1 实际改动

- `public/app.js`
  - `travelHotelCard()` 输出 `has-cover/no-cover`；无图时不渲染空媒体块，无价时显示“价格待确认”而不伪造操作，无链接时不渲染按钮；无图时星标进入标签。
  - `travelSearchBoard` 仍输出全部可见酒店，布局由 CSS 按实际渲染数量决定，不再在 JS 中按数量写死宽度。
  - 历史抽屉使用 `openAssistantHistory` / `closeAssistantHistory`，支持关闭按钮、背景层、Esc、移动端焦点进入和关闭后焦点归还；切换会话后焦点回到聊天输入。
- `public/ui-polish.css`
  - 移除 `282px` 固定卡宽和首卡固定占满的规则；改为 `repeat(auto-fit,minmax(min(100%,300px),1fr))`。
  - 单卡在宽屏使用约 1:2 的横向图文布局；四项以上按容器自适应分列；390 / 360 窄屏单列、图文上下排列，单卡占满。
  - 卡片正文内边距桌面 16–20px、窄屏 14px；标题取消行数截断；价格 / 状态 / 按钮保持不相互覆盖。
  - 手机会话抽屉使用 `position:fixed` 底部覆盖层，带背景遮罩、最大 `82dvh` / 安全区、列表内部滚动、关闭按钮和抽屉头；聊天输入和发送按钮不再被展开列表挤走。
  - 390px 过程状态行改为两列 grid：状态 / 更多按钮一行，摘要 / 用时一行；摘要截断，不压下一行。
- `public/index.html`
  - 增加 `assistantHistoryDrawer`、抽屉头和关闭按钮、背景层；保持原有会话搜索、日期分组、时间、“查看全部会话”入口。
  - 更新 `app.js` / `ui-polish.css` / `ai-workbench.css` 缓存版本（`app.js` 与本轮 UI 资源使用 `20270101-1840`）。
- `public/ai-workbench.css`
  - 删除原先与 `ui-polish.css` 冲突的首卡 / 双项媒体查询规则，避免重复高优先级修补。
- 未修改价格表相关组件（`round8-quote-ui` / `round8-price-table` 等）和供应商图片逻辑；本轮没有新增图片请求或真实酒店图片缓存。

### 6.2 截图目录与前后对比

所有截图位于 `output/round9-rework03-ui/`（before 17 个、after 18 个、加 README 共 36 个文件，约 4.1 MB）。每个 `before/` 与 `after/` 同时有 `round9-rework03-browser-results.json` 记录渲染指标。对照表见 [UI README](../output/round9-rework03-ui/README.md)。代表图像：

| 修改前（`fdfd04a`） | 修改后（`85d844a`） |
| --- | --- |
| ![before 1366 single](../output/round9-rework03-ui/before/desktop-1366-single.png) | ![after 1366 single](../output/round9-rework03-ui/after/desktop-1366-single.png) |
| ![before mobile 390 long title](../output/round9-rework03-ui/before/mobile-390-long-title.png) | ![after mobile 390 long title](../output/round9-rework03-ui/after/mobile-390-long-title.png) |
| ![before mobile history open](../output/round9-rework03-ui/before/mobile-390-history-open.png) | ![after mobile history open](../output/round9-rework03-ui/after/mobile-390-history-open.png) |

额外完整场景：

- 1366×825：`desktop-1366-single`、`desktop-1366-filtered-single`、`desktop-1366-no-image`、`desktop-1366-broken-image`。
- 1440×1000：`desktop-1440-two`、`desktop-1440-many`。
- 768×1024：`tablet-768-two`。
- 390×825：`mobile-390-single`、`mobile-390-two`、`mobile-390-long-title`、`mobile-390-history-open`、`mobile-390-history-closed`、`mobile-390-history-keyboard`、`mobile-390-history-touch-select`、`mobile-390-history-closed-after-close`。
- 360×740：`mobile-360-many`、`mobile-360-history-open`。
- 每张图都有 `before/` 和 `after/` 同名文件；`mobile-390-history-closed-after-close` 是 after 交互后额外截图。

### 6.3 页面验证摘要

- 所有 after 场景根页面无横向溢出。
- 单卡（包括筛选后单项、无图、破图、390 单卡）占满内容宽度；1366 / 1440 宽屏单卡不保持固定 282px 滚动卡宽。
- 两项在桌面 / 平板等宽并排；390 窄屏上下排列不挤压；3 项及以上宽屏按容器分列。
- 无图不占媒体块；价格 / 联系按钮缺失时不会出现空操作；破图回退仍保留可操作按钮。
- 长标题 / 中英混排完整显示，标题不超过价格区域；手机状态行和更多按钮在一行，摘要不覆盖按钮。
- 390 / 360 手机会话展开为覆盖抽屉，列表内部滚动；关闭按钮、Esc、背景层、键盘 Tab 焦点循环、焦点归还和触屏选会话均通过；打开 / 关闭历史前后发送按钮位置变化在容差内且保持可见。
- 修改前基线截图只采集、不做新布局断言；修改后同一测试脚本附带布局与交互断言。

## 7. 复现、入口与调用说明

### 7.1 真实 handler + 受控模型 + 模拟渠道

```powershell
node --experimental-strip-types tests/round6-agent-tool-loop-regression.mjs
```

文件说明：

- 捕获真实 `supabase/functions/ai-accounting/index.ts` 的 `Deno.serve` handler，不监听端口。
- `supabase-js` 解析到 `tests/support/supabase-client-stub.mjs`；模型端点为确定性受控替身；供应商为 `tests/support/mcp-fake.mjs` 模拟 MCP。
- `runScenario({ state, body, toolCalls, toolCallRounds, finalFromTools, finalAnswer, rollinggoSearch, mcpAuthDenied, failModelCalls })` 可用：
  - `toolCalls`：首轮工具列表；`toolCallRounds`：按上一轮工具结果已进入消息后再发出的多轮工具；
  - `finalAnswer` / `finalFromTools`：受控模型最终 JSON，可返回 `{answer, needs_clarification, clarification, recommendations, travel_refs, unresolved}`；
  - `rollinggoSearch`：按 `place` 返回候选酒店的测试回调；`mcpAuthDenied`：模拟上游 401；`failModelCalls`：指定模型请求序号返回 504；
  - `supplierToolCalls()`、`state.mcpCalls`、`state.modelRequests`、`state.writes` 可计数 / 检查实际请求和写入。
- 这些选项只用于故障注入，**不是真实模型入口**。真实模型盲测不得沿用受控模型分支，也不得预先写入 `toolCalls`、`toolCallRounds`、`finalAnswer`、`finalFromTools` 或供应商答案；只替换供应商为模拟 / 回放，让真实模型自主选择工具和参数。本单没有运行或新增真实模型入口。

### 7.2 纯函数、UI 与隔离 SQL

```powershell
node --experimental-strip-types tests/round9-rework03-regression.mjs
node scripts/check-round9-rework03-browser.mjs --mode=after
node scripts/check-round9-rework02-sql.mjs
node scripts/check-round2-sql.mjs
```

- 纯函数回归直接调用 `travel-facts.ts` 和 `travel-scope.ts`，不访问网络。
- UI 脚本加载真实 `public/index.html`、`app.js` 和所有样式；Supabase、AI 聊天、时钟为页面内替身，酒店图片是仓库内单张测试图的本地响应；不含真实酒店 / 客户资料。
- 两个 SQL 脚本均使用本地 PGlite，不需要在线 Supabase 凭据。本轮没有新增数据库迁移；仍复跑已有保护迁移和全量迁移契约。

### 7.3 复现 UI 基线

`before/` 来自 `fdfd04a` 的临时 detached worktree，执行同一脚本 `--mode=before` 后复制截图；当前工作树不需要切换分支复现 after。重新生成 before 时必须确保对 `public/`、脚本和夹具的版本完全一致，并把结果输出到独立目录，不要覆盖 `output/round8-ui` 的既有产物。

## 8. 未覆盖项与风险

| 项目 | 状态 | 说明 |
| --- | --- | --- |
| 真实模型独立盲测 | **待验，交 Codex** | 本单未拿到题目、未调用真实模型、未读取临时模型配置或真实调用记录。受控模型只能证明协议 / 参数 / 服务端拒绝和收尾链路；不能证明真实模型会稳定输出 `travel_refs` / `recommendations` / `clarification` / `unresolved`，也不能证明会在积分不可见时自主零调用。 |
| 真实供应商 / OAuth / 计费 | **待验** | 所有供应商调用都是模拟 MCP；没有真实道旅 / Trivago / FlyBest / Directrate / Kiwi / Viator 请求或真实计费。 |
| 真实数据库 / 线上部署 / 线上浏览器 | **待验** | 未部署、未应用任何迁移、未改生产配置；PGlite 和本机 Edge headless 不替代生产。 |
| P0-1 语义比较句 | 已知边界 | 服务端会移除含数字 / 价格 / 权益 / 已知方案名 / `fact_ref` 的句子，并用事实账本重写推荐与结构化字段；不含这些 token 的复杂语义比较（例如没有数字的“更划算”）仍可能作为判断句保留，需真实模型盲测确认。服务端不把模型自由文本当作价格事实来源。 |
| 真实模型工具预算 | 已知边界 | 5 个工具回合 + 1 次整理是本轮刻意预留；复杂真实任务可能提前进入 `completed_partial`，需要真实模型与授权场景评估是否足够。 |
| 真实模型是否服从最后整理指令 | 已知边界 | 无工具整理请求在本地受控测试中验证了成功、继续调用和超时三种结果；真实模型对末尾 system 指令的服从性未验证。 |
| 真实模型是否遵守不可见产品不替代 | 已知边界 | 客户能力摘要和提示词已给出，但客户请求不可见积分时，模型若仍发出允许的现金工具调用，服务端目前只保证隐藏渠道不会被查，并不会因为自然语言语义而额外拦截现金查询（避免恢复关键词路由）。需真实盲测；这不同于本地受控零调用证明。 |
| 真实模型草稿判断 | 已知边界 | `draft_order_from_visible_quote` 工具只根据可见上下文和用户明确意图开放；受控模型零写入 / 明确写入已通过，真实模型是否会误把翻译 / 咨询当建单需盲测。 |
| 道旅真实索引 | 已知边界 | 英文别名优先与仅在未命中时回退已在模拟供应商验证；真实道旅对中英文名称、别名和异城同名酒店的返回质量未验证。 |
| UI 真机 / 真实内容 | 已知边界 | 截图使用合成酒店和单张本地图片；没有真实酒店图片、真实长名称、软键盘真实弹出或真实触摸硬件的端到端测试。390 / 360 键盘和触屏行为是本地 Edge headless 模拟。 |
| 旧历史泄漏 | 未在本轮新增迁移 | 沿用上轮 `20270102100000_travel_context_protection.sql`；不批量改写旧在线行。既有保护回合清当前会话摘要，旧轮次已泄漏历史仍需单独留存 / 清理流程。 |
| 多模型 / 供应商一致性 | 已知边界 | 本单只改现行开放兼容模型协议与本地模拟；真实 DeepSeek Flash 的新字段输出、失败率、耗时和费用待 Codex 复测。 |

## 9. 回退方法

1. 先回退本文档提交（仅文档）。
2. UI 回退：`git revert 85d844a`（只回退本轮 UI、版本号、脚本和 `output/round9-rework03-ui` 截图；不要回退此前的 `20f8cec`）。
3. 后端按逆序回退 `1e0fed6`、`89dbf3b`、`7679874`。`1e0fed6` 包含 handler 集成；单独回退模块提交可能造成引用 / 接口不一致，建议整组回退。
4. 没有新增数据库迁移，因此本轮不需要数据库回退 SQL。上轮保护迁移仍保持原状；若未来应用过它，只能按其旧定义 / 专用回退流程处理，且不要更新或删除已有历史行。
5. 回退后真实模型、供应商和线上均无需撤销部署动作（本轮未部署、未合并、未改生产）。不要在回退中重置他人 worktree 或把并发 UI 工作（`20f8cec`）回退。

## 10. 当前一句话状态

`round9-autonomous-pricing` 上已有四次代码 / UI 提交，最终代码 `85d844a`；本地 74/74 单测、两套 tsc、Round 7 / 8 浏览器、18 条 UI 场景和两个 SQL 回归全部通过。真实模型独立盲测、真实供应商和线上数据库 / 浏览器仍待 Codex / 授权环境验证；未部署、未合并 `main`、未消耗真实额度。
