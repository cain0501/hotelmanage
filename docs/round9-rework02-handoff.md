# 第九轮第二次返工交接｜报价事实、受限上下文与查询范围继承

- 分支：`round9-autonomous-pricing`
- 返工单基线：`1642f15`（首返代码 `940b478`）
- 本次代码提交：`1982acf`、`2948e92`
- 写本文档前的代码 HEAD：`2948e92`
- 本文档单独提交，不包含在上述代码提交中。
- 分支上另有并发 UI 提交 `20f8cec`（Polish AI conversation sidebar and hotel reference cards），已在本地及远端。该提交属于独立 UI 微调，本单保留它但不将其纳入本次 P0-1 / P0-2 / P1 的验收或代码提交；未重置或回退。
- **未合并 `main`，未部署，未改生产配置，未应用线上数据库迁移；没有调用真实模型、真实供应商或线上浏览器，没有消耗真实额度。** 本文所有模型和供应商调用证据均来自本地受控模型、模拟 MCP / 脱敏夹具或内存 Supabase 替身。PGlite 只验证隔离 SQL 行为，不等同于生产迁移。

## 1. 提交清单

| 提交 | 范围 |
| --- | --- |
| `1982acf` | 服务端锁定报价事实、受限上下文保护标记与摘要处理、任务查询范围继承；新增 `travel-facts.ts`、`travel-scope.ts`、上下文保护迁移和相关 handler / 纯函数 / SQL 回归 |
| `2948e92` | 客户端排除受保护历史、持久化保护标记、清除本地摘要、降权隐藏与恢复清理；浏览器回归增加受保护历史、报价复制和实际保存 metadata 断言 |
| 本文档提交 | `docs/round9-rework02-handoff.md` |

相对 `20f8cec` 的两次代码提交共 20 个文件、3154 行新增、55 行删除：

- 新增：`supabase/functions/ai-accounting/travel-facts.ts`、`travel-scope.ts`、`supabase/migrations/20270102100000_travel_context_protection.sql`、`tests/round9-rework02-regression.mjs`、`scripts/check-round9-rework02-sql.mjs`。
- 修改：`supabase/functions/ai-accounting/index.ts`、`chat-routing.ts`、`travel-comparison.ts`、`public/app.js` 及对应提示词 / 路由 / 工具循环 / 浏览器 / SQL 回归测试。
- 未提交任何 `output/round8-ui/prototype-*`、`output/ui-polish-final/` 或其他原型、截图、测试产物。

## 2. P0-1 文字结论和报价表共用同一份事实

### 2.1 改前与改后

| 点 | 改前 | 改后 |
| --- | --- | --- |
| 最终答复来源 | 模型自由文本和结构化 `travel_results` 并列返回；模型可写出错误积分、币种、每晚 / 全程或混用方案 | 有报价型旅行工具结果时，服务端从当前角色可见结果构建事实账本并生成最终答复；模型自由文本不再充当报价事实来源 |
| 方案引用 | 无可校验引用 | 工具结果和 `recent_travel_context` 中每个可报价方案带稳定 `fact_ref`；模型在 `travel_refs` 中引用，服务端只接受当前账本中有效的引用 |
| 刷新 / 重查 / 换范围 | 旧文案可能和新价格并列 | 同一范围、同一渠道的新批次覆盖旧行；旧批次引用失效；不同酒店 / 日期保留独立范围 |
| 无效 / 已失效引用 | 可能直接输出模型文本 | 降级为当前有效结果的服务端摘要，不重新查询供应商 |
| 对客视图 | 模型文案可能泄露佣金、积分、内部渠道 | 客户视图的事实账本只保留客户可见字段，过滤 points 报价、佣金与内部渠道；最终答案和响应体都不含内部字段 |
| 无工具追问 | 模型可重复错误价格或积分 | 仅使用标注为“浏览器上一轮可见上下文（未经服务端重新核实、未重新查询）”的上下文快照生成简短结论；普通订单号、日期、人数和一般金额不误拦 |
| 最终展示 / 复制 | 结构化表和文字可能各说一套 | 服务端答复、结构化结果、浏览器报价板和客户报价复制使用同一组服务端金额；客户报价复制不再由前端重算 |

### 2.2 实现要点

- `travel-facts.ts`
  - `annotateTravelReference` 给工具结果加 `fact_batch_id` 和每项 `fact_ref`。房型 / 方案引用形如 `B1.R1.O1`、`B1.R1.P1`，航班 / 活动 / 酒店候选使用各自的 `F`、`E`、`H` 编号；同一 `offer_id` 在不同批次或不同渠道下也可区分。浏览器上下文使用 `C.R1.O1`。
  - `buildTravelFactBook` 以当前角色可见的规范化结果为唯一事实来源；客户视图在构建前再次过滤 `price_kind: points` 和内部字段。同一范围同一渠道的新结果覆盖旧行，换酒店 / 日期保留独立范围；只保留当前有效批次。
  - `renderTravelFactAnswer` 根据有效引用选择方案，按每个方案自己的房型、方案名、每晚 / 全程、币种、含税口径、早餐、退改、积分和佣金渲染。引用无效或被刷新覆盖时退回当前有效结果摘要。上下文快照路径显式标注“未经服务端重新核实、未重新查询”。
  - `travelAnswerLooksFactual` 仅用于决定无工具上下文回答是否需要服务端重写；订单号、入住人数、普通金额和一般聊天数字不触发。只有存在 points 上下文时，裸数字加分才作为积分主张处理。
- `index.ts`
  - 在送入模型前和保存工具结果时附加事实引用，并在最终回答前用事实账本重写模型报价结论；服务端已自己生成的草稿 / 材料答案不被覆盖。
  - 无工具上下文追问在模型给出旅行事实、引用 `C.*` 或缺少其它非旅行工具依据时改用带标注的服务端上下文摘要；`set_travel_scope` 回合跳过该替换，避免把“停止 / 恢复”的回答替换成报价摘要。
  - 提示词要求模型用 `fact_ref` / `travel_refs` 选择方案和解释偏好；旅行禁用时提示词不含 `travel_refs` 要求。未恢复关键词路由、强制查价顺序或全局否定词拦截。
- 客户视图在响应前再次按客户白名单过滤结构化旅行结果；直接报价 SSE 的终态本来就由服务端结构化结果生成，不含模型自由文本。

### 2.3 最终答复故障注入证据（本地受控模型 + 真实 handler + 模拟 MCP）

以下均在 `tests/round6-agent-tool-loop-regression.mjs`，真实 import 并调用 `supabase/functions/ai-accounting/index.ts`；仅 Supabase 状态、模型 HTTP 响应和供应商 MCP 为本地替身。工具调用数不是收费次数，所有供应商调用都是模拟 MCP 记录。

| 场景 | 注入和实际工具调用 | 改后实际返回 / 断言 |
| --- | --- | --- |
| 错误积分与餐食退改 | 受控模型调用 1 次 `compare_travel_hotels`（`channels:["directrate"]`），Directrate 模拟返回 56,000 分；模型最终文本写“每晚 1 元，含早可退，全程 2 分” | `answer` 含 `56000`，不含 `1 元`、`含早`、`可退`、`2 分`；结构化 `points_per_night` 仍为 56000 |
| 错币种、每晚 / 全程颠倒 | 1 次 `compare_travel_hotels` 默认可查渠道；模型写“每晚 USD 2000，全程 CNY 1000，含早可退” | `answer` 含 `每晚 CNY 1000`、`全程 CNY 2000`、`每晚 CNY 1500`、`全程 CNY 3000`，不含 `USD`、`每晚 CNY 2000`、`全程 CNY 1000`、`含早可退` |
| 同渠道两个方案混用早餐 / 佣金 | 1 次 `compare_travel_hotels`（`channels:["flybest"]`），FlyBest 模拟返回 Garden Twin（含早、可退、税前 2000）和 King City（不含早、不可退、税前 2500）；模型引用两个方案但写“双早可退，两个方案佣金都是 200 元” | 两行分别渲染：Garden Twin 含早餐、可免费取消、预计佣金 `CNY 160`；King City 餐食未标明、不可退、预计佣金 `CNY 200`；不出现“双早可退”或“佣金都是 200 元” |
| 无效引用 | 1 次 `compare_travel_hotels`；模型返回 `travel_refs:[{"fact_ref":"B9.R9.O9"}]` 和错误低价 | 服务端以当前有效结果摘要替换；含 `每晚 CNY 1000`，不含 `1 元`、`含早可退`、`B9.R9`；最终答复阶段的 `supplierToolCalls()` 与调用前相同，未额外查价 |
| 刷新后旧引用失效 | 两轮 `compare_travel_hotels`，第二轮 `refresh_channels:["directrate"]`；Directrate 模拟序列为 56000、60000；模型引用第一轮旧 `fact_ref` | 两批 `fact_ref` 不同；最终 `answer` 只使用新批次 `60000`，不含旧 `56000` |
| 普通用户引用内部字段 | 客户视图 1 次 `compare_travel_hotels`；模型文本故意写“内部佣金 300 元，积分 56000 分，真实渠道 FlyBest，每晚只要 1 元” | 结构化结果 `customer_pricing:true`；`answer` 含 `每晚 CNY 1000`，不含 `佣金`、`积分`、`FlyBest`、`Trivago`、`directrate`；整个响应 JSON 不含 `points_per_night`、`directrate`、`FlyBest`、`Trivago`、`RollingGo` |
| 无工具上下文追问 | 先真实查询瑰丽得到上下文；下一轮受控模型零工具调用，并写“含早可退，每晚 1 元，全程 2 分”；提供 `recent_travel_context` | `travel_results:[]`；供应商模拟调用增量 0；`answer` 明确含“未经服务端重新核实”“未重新查询”，沿用上下文中的 `每晚 CNY 1000` / 含早餐，不含错误 1 元 / 2 分 |
| 不误拦普通订单数字 | 携带同一受限上下文，受控模型零工具，回答“订单 S12345 利润 500 元，入住 2 人。” | 该普通回答原样返回；供应商调用增量 0；因携带内部上下文，`travel_context_protected:true` 仍保护保存历史 |
| 客户安全报价与无关聊天对照 | 客户视图对客查询 + 对客安全追问；另发普通“你好” | 两轮对客安全追问均返回 `travel_context_protected:false`；无关聊天也为 false；对客安全报价仍能正常回答 |

### 2.4 浏览器报价板与复制证据

`scripts/check-round8-browser.mjs` 使用真实 `public/index.html`、`public/app.js`、样式与脚本，Supabase 和 AI 接口为本地测试替身：

- 客户视图报价板总价断言为服务器给出的 `¥4,387`；`#travelQuotePrice` 值锁定为 `4387` 且不可编辑；不得出现佣金、内部、积分、税前、Directrate、Trivago、RollingGo。
- 复制客户报价时捕获到 `Rosewood Guangzhou`、`对客总价：¥4,387`，且复制文本不含 `佣金`、`内部`、`积分`、`税前`、`Directrate`、`Trivago`、`RollingGo`。
- 既有 360px 直接报价 SSE 的流式加载、终态和超时回归仍通过；本次新增的范围 SSE 终态断言使用服务端 `query_completed.result.rows`，不依赖模型自由文本。

## 3. P0-2 无工具追问继承内部保护范围

### 3.1 改前与改后

| 点 | 改前 | 改后 |
| --- | --- | --- |
| 保护判定 | 主要看 `travel_results` 是否非空；无工具追问可能既不标记也不脱敏 | 服务端把“使用了受限上下文”与“本轮调用了工具”分开：初始送入内部 `recent_travel_context`、任一非客户安全旅行工具结果、内部视图的 `recentTravelSearch` 任一成立即标记 `travel_context_protected:true`，不依赖 `travel_results` |
| 恢复摘要 / 滚动摘要 | 保护回合可能进入滚动摘要，旧摘要可被后续复用 | 保护回合把模型输入中的 `conversation_summary` 置空，不调用摘要模型；服务端清空当前会话 `assistant_conversations.summary`，响应返回空摘要，前端同步清本地摘要 |
| 前端保存与历史 | 仅 `travel_results` 非空才写旅行标记 | 前端把服务端 `travel_context_protected` 写入 assistant 消息 metadata；受保护消息不进入模型历史或可复用摘要，刷新 / 同页重建后同样过滤 |
| 降权 / 切换账号 | 无 `travel.raw_price` 时可能仍显示无结果数组的受限回复 | 无 `travel.raw_price` 账号隐藏受保护消息与相关报价；当前内部账号仍可在同页查看自己刚产生的回复；清会话状态同时清除消息和旅行上下文缓存 |
| 数据库触发 | 触发器依赖 `travel_results` 或内部 JSON 检测 | 新迁移先检查 `metadata.travel_context_protected=true`，即使没有 `travel_results` 也把 content / metadata 替换为既有脱敏 placeholder，并保留保护标记 |
| 已有在线历史 | — | 新迁移不含 `update` 或数据改写；不改写既有行、不修改旧迁移。保护回合只清理当前会话摘要 |

### 3.2 数据库迁移

- 新文件：`supabase/migrations/20270102100000_travel_context_protection.sql`。
- 只执行 `create or replace function public.assistant_messages_redact_internal_travel()` 和重建 trigger；新路径读取 `metadata.travel_context_protected`，无 `travel_results` 时也输出既有 `travel_history_redacted` / placeholder 形状。
- 迁移文件没有 `update` / `delete` / 数据回填；旧迁移 `20261231100000_travel_channel_management.sql` 未修改。
- 迁移仅在本地 PGlite 隔离数据库验证，**尚未应用到任何在线数据库**。

### 3.3 证据：实际保存载荷、摘要和后续模型输入

#### handler 完整路径（本地真实 handler + 受控模型 + 模拟 MCP）

1. 内部账号首轮真实 `compare_travel_hotels`，模拟 Directrate 返回 56,000 分；响应 `travel_context_protected:true`。
2. 第二轮使用该上下文，发“不要重查，刚刚要多少积分”，带 `message_count:8` 和旧 `conversation_summary`；受控模型零工具，回答“刚刚是 56000 分。”
   - 供应商模拟调用增量 **0**；`travel_results:[]`。
   - `travel_context_protected:true`；`conversation_summary:""`。
   - `state.modelRequests.length === 1`：本轮只有对话模型请求，没有摘要模型请求。
   - `state.writes` 中存在 `assistant_conversations` 的 update，payload 为 `{summary:""}`，按会话与用户过滤。
3. 再追问“那早餐呢？”仍为 `travel_context_protected:true`，供应商模拟调用增量仍为 0。
4. 对照：客户安全对客报价首轮与追问均为 false；无关“你好”为 false。

#### 浏览器保存和后续请求（本地真实前端脚本 + 模拟后端）

`scenarioProtectedTravelHistory()` 先在页面中加载一条 `travel_results:[]`、`metadata.travel_context_protected:true` 的历史回复，然后：

- 当前内部账号（有 `travel.raw_price`）可在同页看到该回复；复制按钮得到的是验证后的回复内容（含 56000）。
- 打开模型上下文时，`conversation_summary` 为空；`history` 中不含 56000 或“佣金 300”。
- 再发一条对话并让模拟 AI 返回 `travel_context_protected:true`：
  - 写入模拟 `assistant_messages` 的 assistant 行 metadata 含 `travel_context_protected:true`；
  - 保存载荷没有空 `travel_results` 键；
  - 下一次请求的 `conversation_summary` 为空，`history` 不含 56000；
  - 本地会话摘要被清空。
- 撤销 `travel.raw_price` 后，受保护回复从 DOM 消失，模型上下文仍不含 56000 且摘要为空；恢复权限后可再次查看。
- 清会话状态后 `assistantMessages.length===0`、`assistantTravelContextCache.size===0`。

#### PGlite 隔离触发器（`scripts/check-round9-rework02-sql.mjs`）

- 先安装旧迁移，插入一条迁移前已存在的受保护无工具行，再执行新迁移两次（重复执行安全）。
- 旧行 content / metadata 原样保留，不获得新的 `travel_history_redacted` 标记，证明迁移不改写已有历史。
- 新插入受保护无工具行（无 `travel_results`，含 56000 分 / 佣金文字）被替换为既有 placeholder；保留 `travel_context_protected:true`，增加 `travel_history_redacted:true`；最终行 JSON 不含 `56000`、`佣金`、`chat_route`。
- 既有内部旅行结果路径仍脱敏；对客安全历史和普通聊天行保持可读。

### 3.4 P0-2 边界

- 真实在线数据库没有执行该迁移；PGlite 不是 Supabase 生产 / 预发。线上保存、降权重开和数据库触发器仍待授权环境验证。
- 新迁移不清理历史上已存在的泄漏行或旧摘要；它只保证迁移后的新插入 / 更新被保护。保护回合会清空当前会话摘要，但旧会话的旧摘要不会由该迁移批量改写。
- 浏览器测试使用内存后端验证“实际保存载荷”；没有进行真实 Supabase 网络写入或真实账号切换。服务端返回保护标记和前端源码契约另有单元断言。

## 4. P1 同一任务的查询范围持续有效

### 4.1 改前与改后

| 点 | 改前 | 改后 |
| --- | --- | --- |
| 范围来源 | 仅单次工具参数；下一轮漏传即丢失 | 显式用户边界由 `set_travel_scope` 结构化声明；同轮 compare 的显式排除也记入后续范围。模型临时只查 A 不视为禁止 B |
| 后续工具 | 补查、单查、重试、刷新、辅助查号可能重新扩大 | 执行层在所有后续旅行工具参数上统一继承仅查 / 排除 / 停用 / 全局停止；缺字段不能清空排除；`channels:["all"]` 只能缩到已确认范围 |
| 停止 | 停止只影响当前调用，强制重试仍可能请求供应商 | `mode:"stop"` 持久到任务；停止期间任何旅行工具在执行层直接拒绝，零供应商请求；只有 `resume` 才恢复 |
| 辅助查号 | 排除 `mytour` 仍可能被 FlyBest 组合适配器调用 | 排除 `mytour` 时 `mytourHelperAvailable=false`，FlyBest 不使用被排除的身份解析辅助 |
| 持久化 | 无任务级范围 | 无新表；从 `assistant_tool_calls` 读最新 completed `set_travel_scope`（按 user / conversation / status / audience），并可按时间恢复最新成功 compare 的 `exclude_channels`；显式范围与 compare 排除按时间先后合并 |
| 隔离 | 可能随会话 / 账号串用 | 查询都限定 `user_id` 和 `conversation_id`；不同会话、同 conversation_id 的不同账号互不继承 |
| 对客 | 可能返回内部渠道 ID | `safeTravelScope` 和声明参数只使用客户渠道名称；客户响应不含内部 channel id |
| 直接报价 / 刷新 | 不读取任务范围 | `mode:"travel_quote"` 也加载并应用范围；越界 refresh 在 SSE 前返回 400，允许的 `refresh_channels:["all"]` 按已确认范围收窄 |

### 4.2 实现要点

- `travel-scope.ts`
  - `TravelTaskScope` 按 `hotel` / `flight` / `activity` 保存 `only`、`exclude`、`disabled`，另有全局 `stop_queries`、`audience`、`updated_at`。
  - `applyTravelScopeDeclaration` 支持 `only`（设置本服务仅查并清空旧限制）、`exclude`（追加）、`all`（清空本服务限制）、`none`（停用）、`stop` / `resume`（全局）。先校验渠道对当前视图和服务是否有效，非法声明不会部分修改 scope。
  - `applyTravelScopeToToolArgs` 在执行层统一注入和拒绝：停止时零外部请求；禁用服务拒绝；compare 注入排除、拒绝显式越界；`all` 只收窄；legacy RollingGo、航班 / 活动默认集合减去排除；空范围不把模型探索性的 `channels:[A]` 当成用户禁止 B。
  - `loadTravelTaskScope` 从持久工具调用历史重建；显式 `set_travel_scope` 的结果按 audience 恢复，旧 compare 的排除项按时间补充。此方案复用现有表，没有新增数据库迁移。
- `index.ts`
  - 在旅行授权时注册 `set_travel_scope`；客户视图定义使用客户渠道名称。每轮把安全范围放入模型输入，执行层应用并记录隐式排除。
  - 直接报价路径在任何 SSE 输出和供应商调用前校验并应用任务范围。
- `travel-comparison.ts`
  - 比较输入明确排除 `mytour` 时关闭 MyTour 身份辅助能力，防止组合渠道绕过排除。
- `chat-routing.ts` / `tests/ai-workbench-eval.mjs` / `tests/chat-prompt-regression.mjs`
  - 将 `set_travel_scope` 作为旅行只读控制工具加入路由和评测契约；旅行禁用时不暴露，普通只读工具仍可见，未恢复关键词路由。

### 4.3 证据：工具参数、模拟供应商实际请求与返回

| 场景 | 受控模型工具调用（真实 handler） | 模拟供应商请求增量 / 结果 |
| --- | --- | --- |
| 首次排除积分后补查现金（同一轮） | 第 1 次 `compare_travel_hotels` 显式 `exclude_channels:["directrate"]` completed；第 2 次漏传排除、`channels:["directrate"]` failed；第 3 次 `channels:["trivago"]` completed | 第 2 次返回范围错误，未发出 Directrate `award` 或 `hotels`；Directrate 两个计数增量均为 0。结果行无 Directrate，仍有 Trivago 与 FlyBest |
| 跨轮继承排除 | 下一轮另发请求，强制 `compare_travel_hotels` 回传 `channels:["directrate"]` | 工具 failed；Directrate `award`、`hotels` 增量仍为 0；排除从已记录的 compare 历史恢复 |
| 探索性只查 A 不禁止 B | 同一轮先 `channels:["trivago"]` 再 `channels:["flybest"]` | 两次均 completed；结果分别含 Trivago 与 FlyBest，空范围没有把探索行为转成 only 范围 |
| 显式仅查 FlyBest 并跨轮 | `set_travel_scope`（`mode:"only"`, `channels:["flybest"]`）completed，随后 `compare_travel_hotels` `channels:["all"]` completed；下一轮再次强制 `channels:["all"]` | 首轮结果仅有 FlyBest；Trivago、Directrate 调用增量均为 0，FlyBest 有调用。下一轮仍只有 FlyBest，Trivago / Directrate 不再增加 |
| 用户明确清除范围 | 再调用 `set_travel_scope`（`mode:"all"`）后 `compare_travel_hotels` `channels:["trivago"]` | 清范围后 Trivago 调用增加并返回 Trivago 行；恢复查询能力 |
| 会话 / 账号隔离 | 在会话 A 设置只查 FlyBest；会话 B 强制查 Trivago；另一个账号复用同一 conversation_id 强制查 Trivago | 两个隔离请求均 completed，均返回 Trivago；范围不跨会话、不跨账号 |
| 排除身份辅助查号 | `set_travel_scope`（`mode:"exclude"`, `channels:["mytour"]`）后 `compare_travel_hotels` `channels:["flybest"]` | MyTour `find_hotel` 调用增量 0；FlyBest 行不宣称已查价，消息含身份 / 辅助 / 未查询 / 停用语义 |
| 停止后强制重试与恢复 | `set_travel_scope`（`mode:"stop"`, `service:"all"`）后强制 `compare_travel_hotels`；下一轮再强制 compare；再调用 `resume` 后 compare | stop 轮工具顺序为 `set_travel_scope completed`、`compare_travel_hotels failed`；stop 轮和下一轮重试的模拟供应商调用增量均为 0；resume 后 compare completed 且模拟供应商调用增加 |
| 客户视图范围 | 客户视图 `set_travel_scope` `mode:"only"`, `channels:["高端权益价"]`，随后 `channels:["all"]` | 只返回 1 行，`channel_label:"高端权益价"`；客户 scope 结果和整个响应均不含 `flybest`、`directrate`、`trivago`、`mytour`、`channel_id` |
| 直接报价越界刷新 | 先在会话内确认只查 FlyBest；`mode:"travel_quote"` 请求 `query.channels:["trivago"]`、`refresh_channels:["trivago"]` | HTTP 400，错误含“只允许 / 范围”，模拟供应商增量 0（在 SSE 前拒绝） |
| 直接报价允许的批量刷新 | 同一会话对 `refresh_channels:["all"]` 发起 `mode:"travel_quote"` | HTTP 200、`text/event-stream`；`query_completed.result.rows` 仅 `flybest`；FlyBest 请求增量 1，Trivago、Directrate 增量均为 0 |
| 无效声明与纯函数边界 | `tests/round9-rework02-regression.mjs` 直接调用声明 / 应用函数 | 非法 `mode` 抛出且原 scope JSON 不变；`none` 后禁用服务拒绝；空范围保持探索渠道；客户名称与内部 ID 双向映射只输出安全名称；facts 账本、旧批次失效、客户过滤等均断言通过 |

补充说明：

- `supplierToolCalls()` 统计的是本地模拟 MCP 的 `tools/call` 数，不等同于真实计费次数；测试中的 `state.writes` 是内存 Supabase 写记录。
- 查询范围的跨轮恢复依赖保留 `assistant_tool_calls` 历史；没有新增数据库表。若运维清理该历史，任务范围会回到空范围，需在用户再次说明或模型再次声明后重建。
- 当前没有独立的 UI 范围按钮或直接覆盖范围的控件；用户需要在对话中说“只查 / 排除 / 停止 / 继续”，并依赖模型调用 `set_travel_scope`。执行层负责“已经声明的范围”不丢失，不负责猜测模型没有声明出的自然语言意图。

## 5. 验证结果与日志

以下为本地最终验证。业务代码在最终日志后未再改动；补强浏览器保存断言后重新运行了全量单测和第 8 轮浏览器回归。

| 命令 | 结果 | 日志（`E:\hotelmanage-round7-evidence\round9\`） |
| --- | --- | --- |
| `node --experimental-strip-types --test tests/*.mjs` | **73 / 73 pass，0 fail**（原基线 72 项 + 新增 `round9-rework02-regression.mjs`） | `rework02-unit-final3.log` |
| `node node_modules/typescript/bin/tsc -p tsconfig.round7.json` | exit 0（输出为空） | `rework02-tsc7-final2.log` |
| `node node_modules/typescript/bin/tsc -p tsconfig.round6.json` | exit 0（输出为空） | `rework02-tsc6-final2.log` |
| `node scripts/check-round7-browser.mjs` | exit 0：渠道管理、Secret 名称对话框、保存 / 测试 / 授权交接、响应式布局和多源比较卡通过 | `rework02-browser7-final.log` |
| `node scripts/check-round8-browser.mjs` | exit 0：内部 / 客户、多房、积分、360px 直连报价、流式 / 超时、刷新、上下文、**受保护无工具历史（含实际保存 metadata）**、并发和错误回退均通过 | `rework02-browser8-final3.log` |
| `node scripts/check-round9-rework02-sql.mjs` | 通过：隔离 PGlite 中保护无工具行、迁移不改旧行、旧路径、对客 / 普通对照 | `rework02-sql-final2.log` |
| `node scripts/check-round2-sql.mjs` | 通过：隔离 PGlite 全量迁移、权限 / RLS / 财务写保护、订单 / 草稿原子保存、事务导入 / 回退 / 重导入 | `rework02-round2-sql-3.log` |

新增 / 强化的测试：

- `tests/round9-rework02-regression.mjs`：事实引用唯一性、同范围覆盖与跨酒店保留、客户积分过滤、上下文标注、误拦边界、范围声明语义、空范围探索、停止 / 恢复、非法声明不改写、客户安全 scope。
- `tests/round6-agent-tool-loop-regression.mjs`：P0-1 错积分 / 错币种 / 方案混用 / 无效引用 / 刷新旧引用 / 客户内部字段 / 无工具上下文 / 普通订单数字；P0-2 无工具追问、摘要模型零调用、摘要清空、再追问、对客 / 无关对照；P1 同轮和跨轮排除、only 跨轮、清范围、隔离、辅助查号、停止 / 恢复、客户名称、直连报价刷新。
- `tests/chat-prompt-regression.mjs`、`chat-routing-regression.mjs`、`ai-travel-regression.mjs`、`ai-workbench-eval.mjs`、`round9-rework01-regression.mjs`：`set_travel_scope` 工具契约、旅行禁用边界、其他既有失败注入保持。
- `tests/round2-sql-contract-regression.mjs`、`scripts/check-round2-sql.mjs`：迁移总数更新为 19，并在全量迁移列表中登记新迁移。
- `scripts/check-round8-browser.mjs`、`tests/travel-customer-pricing-regression.mjs`：受保护历史、复制客户报价、降权 / 恢复、清缓存和实际保存 payload 断言。

## 6. 可复用的本地入口与调用说明

### 6.1 真实 handler + 受控模型 + 模拟渠道

入口：`tests/round6-agent-tool-loop-regression.mjs`

```powershell
node --experimental-strip-types tests/round6-agent-tool-loop-regression.mjs
```

该文件：

- 通过 `registerHooks` 将 `https://esm.sh/@supabase/supabase-js@2` 解析到 `tests/support/supabase-client-stub.mjs`，用内存状态冒充 Supabase。
- 捕获真实 `supabase/functions/ai-accounting/index.ts` 的 `Deno.serve` handler，不监听端口。
- 仅替换三个边界：内存 Supabase、`https://api.openai.com/v1/chat/completions` 的确定性响应、以及 `tests/support/mcp-fake.mjs` 的模拟 MCP。路由、权限校验、上下文验证、工具分发、参数规范化、供应商结果转换、聚合和工具循环都调用真实代码。
- 可复用构造器：
  - `round9State({ userId, customer, profiles, ... })`：建内存账号 / 数据状态，其中 `profiles`、`travelChannelSettings`、`assistantToolCalls` 可覆盖。
  - `baseBody(text, businessContext, extra)`：构造 `mode:"chat"` 请求，可传 `conversation_id`、`recent_travel_context`、`message_count`、`conversation_summary`。
  - `runScenario({ state, body, toolCalls, toolCallRounds, finalAnswer, finalFromTools })`：重置模型 / MCP 记录，调用真实 handler，返回 `{response, body, state}`。
    - `toolCalls`：首轮受控模型发出的工具列表，每项 `{name, arguments}`。
    - `toolCallRounds`：多轮工具；每轮只在上轮工具结果已进入消息后再发出，用来覆盖真实工具循环和模型看到错误后的纠正。
    - `finalAnswer` 或 `finalFromTools(toolMessages)`：最终模型 JSON 的受控替身；可返回对象带 `travel_refs`。
  - `supplierToolCalls()`：所有模拟 MCP `tools/call` 的累计计数；也可直接读 `flybestMcp.calls`、`mytourMcp.calls`、`directrateMcp.calls`、`trivagoMcp.calls`、`kiwiMcp.calls` 的 `name`。
  - 故障注入：`directrateAwardSequence`（积分序列）、`flybestStructuredRates`（两方案），使用后须在 `finally` 恢复；`mcpError`、`rollinggoFixture` 也由 `runScenario` 支持；`state.modelRequests`、`state.writes`、`state.mcpCalls` 可检查实际请求和写记录。
- `recentTravelContext(result)` 通过真实浏览器模型工具从上一轮 `travel_results` 构造上下文，并写回 `conversation_id`，用于无工具追问用例。

**重要边界：** 该文件的 `globalThis.fetch` 分支会预设模型要发出的工具、参数、顺序或最终答案，属于故障注入 / 链路证明，**不能证明真实模型会自主选择工具**。做真实模型盲测时不要复用这个受控模型分支，也不要向真实模型请求注入 `toolCalls`、`toolCallRounds`、`finalAnswer` 或手工答案；只替换模型外的供应商为模拟 / 回放，保留真实模型自主输出，并让后端真实工具循环运行。本单没有执行或新增这样的真实模型入口。

### 6.2 纯函数回归

```powershell
node --experimental-strip-types tests/round9-rework02-regression.mjs
```

直接调用 `travel-facts.ts` 和 `travel-scope.ts`，不访问网络，用于快速核对事实账本、引用降级和范围语义。

### 6.3 隔离 SQL

```powershell
node scripts/check-round9-rework02-sql.mjs
node scripts/check-round2-sql.mjs
```

都使用 `@electric-sql/pglite` 的本地临时数据库，不需要 Supabase、在线连接或生产凭据。第一个专门验证新触发器；第二个读取全部本地迁移并验证既有契约。

### 6.4 本地浏览器

```powershell
node scripts/check-round7-browser.mjs
node scripts/check-round8-browser.mjs
```

使用 Playwright / Microsoft Edge headless 加载真实 `public/index.html`、`app.js` 和样式；Supabase、AI Edge 接口和时钟为页面内测试替身。`check-round8-browser.mjs` 的输出目录已有受跟踪测试产物，运行后应恢复这些产物，不要提交其中生成的截图或结果文件。

## 7. 未覆盖风险与待验项

| 项目 | 状态 | 说明 |
| --- | --- | --- |
| 真实模型 + 模拟渠道的 30 条独立盲测 | **待验，交 Codex** | 本单未取得题目、未访问线上账号 / 密钥、未使用真实模型额度。受控模型只能证明链路可执行，不能证明真实模型会遵守 `travel_refs`、会声明 `set_travel_scope`、会正确停止 / 恢复或在首次误解后自我纠正 |
| 真实供应商 / 真实 OAuth / 真实计费 | **待验** | 所有调用计数都是本地模拟 MCP；没有真实供应商请求、真实价格或费用 |
| 新数据库迁移应用与生产降权实测 | **待验** | 仅本地 PGlite 验证；未对在线数据库执行，未验证真实账号切换或真实 RLS / 触发器延迟 |
| 部署后线上浏览器与 Edge 网络 | **待验** | 未部署，未实测线上浏览器、SSE 缓冲 / 超时或真实并发 |
| 上下文仅来自浏览器上一轮快照 | 已知边界 | 服务端在无工具追问中复述该快照时明确标注“未经服务端重新核实、未重新查询”，不把它当作新报价或新供应商凭证；目前没有 HMAC 签名 receipt。若复审要求会话追问完全不能使用浏览器快照中的价格，需要进一步改成签名上下文或只提示重新查询，本单未实现该加强版 |
| 无工具历史保护与旧历史 | 已知边界 | 迁移不更新已有行；旧轮次可能泄漏的旧历史行 / 旧摘要仍保留在原库，需要单独的留存或人工清理流程。保护回合只清当前会话摘要 |
| 真实模型可能不输出结构化声明 | 已知边界 | 如果真实模型不返回 `travel_refs`，有工具结果时服务端仍会退回有效结果摘要，不会信任自由文本；如果不调用 `set_travel_scope`，执行层无法凭空知道用户说过只查 / 排除 / 停止。P1 的首次自然语言意图识别仍需盲测，本单只保证已确认 / 断言的边界后续不被执行层丢失 |
| 直接报价 / 刷新的范围覆盖 | 已知边界 | 任务范围会强制作用于直接报价 / 刷新；当前没有 UI 直接编辑或一键清除范围入口，用户必须在对话中明确改口，且依赖模型正确调用 `set_travel_scope`。越界请求在 SSE 前返回 400，不会静默重新查价 |
| 跨轮隐式排除恢复 | 已知边界 | 依赖 `assistant_tool_calls.arguments` 保留最新成功 compare 的排除项，并按时间与显式 scope 比较；清理工具调用历史后范围会回到空范围。没有新增专用表 |
| 上下文受保护标记与摘要 | 已知边界 | 受保护回合会阻止新摘要并清当前会话摘要；上下文如果来自非客户视图的 `recentTravelSearch` 也视为受限。不是对模型所有未来输出的实时 DLP，仍依赖服务端在请求结束前正确计算标记和数据库触发器执行 |
| 直接报价 SSE 的模型文本 | 不适用 | 直接报价 SSE 只返回服务端结构化结果 / 进度，不承载模型自由文本；本单对 SSE 终态验证的是范围和结构化行，对 P0-1 文字事实的故障注入集中在 chat 最终回答和浏览器报价板 / 复制 |
| UI 并发工作的评审 | 独立 | `20f8cec` 已保留在分支和远端；本单未回退、未重写，也未把它计作本单修复的证据 |

## 8. 回退方法

1. **代码回退**：按时间逆序回退 `2948e92`、`1982acf`（例如 `git revert 2948e92` 后再 `git revert 1982acf`）。**不要回退 `20f8cec`**，它是并发 UI 微调；不要重置他人工作树。
2. **前端回退**：`2948e92` 只改 `public/app.js` 与浏览器 / 定价回归断言；回退客户端保护时需同时回退该提交，否则前端仍会跳过受保护历史但服务端可能没有返回标记。
3. **数据库回退**：本迁移只替换函数和 trigger，不改数据。若未来在测试数据库应用过，可重新执行 `supabase/migrations/20261231100000_travel_channel_management.sql` 中旧的 `assistant_messages_redact_internal_travel()` 与 trigger 定义恢复旧行为；不要删除或更新已有 history 行。**当前未在任何在线数据库应用该迁移，生产回退无需执行 SQL。**
4. **回退后影响**：回到基线后，报价文字回到由模型自由文本与结构化结果并列，跨轮范围继承和无工具追问保护也会消失；P0-1 / P0-2 / P1 的故障注入应重新作为失败用例保留。
5. **不要做的事**：不合并 `main`、不部署、不改生产配置、不调用真实模型 / 供应商额度、不用真实客户数据验证。真实模型盲测由 Codex 独立保管并按授权执行；真实供应商验收单列。

## 9. 当前状态一句话

两项代码提交已在 `round9-autonomous-pricing`，本地 73/73 单测、两套 tsc、Round 7 / Round 8 浏览器、隔离 SQL 全部通过；交接文档提交后推送分支，未部署、未合并、未消耗真实额度。真实模型 30 条盲测、真实供应商、线上数据库迁移和线上浏览器仍待验证。并发 UI 提交 `20f8cec` 已保留。
