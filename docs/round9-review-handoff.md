# 第九轮复审交接｜AI 自主酒店查价

- 分支：`round9-autonomous-pricing`
- 父提交 / 本轮基线：`9badcf7`（`main`，第九轮任务单提交）
- 代码 HEAD（写本文档前）：`34ab0c9`
- 本分支从 `9badcf7` 新建，未合并 `main`，**未部署**。
- 本轮没有改数据库迁移、生产函数、Pages、模型或供应商适配器；上一轮记录的生产版本为 `ai-accounting` v74、`admin-travel-channels` v12，本轮没有重新部署或查询生产版本。

## 1. 提交清单

按时间顺序：

| 提交 | 范围 |
| --- | --- |
| `50008d6` | 酒店只读工具常驻、未识别意图安全兜底、航班触发收紧、显式“不要查”执行拦截 |
| `0a566a9` | 最近查价上下文、渠道排除、品牌→集团保守推断、缓存修正、单渠道刷新、隐藏条件传递及 UI 合并 |
| `454d14d` | FlyBest 佣金按付款条款/金额判断 8% 与 9% |
| `ed8695d` | 换酒店时清除模型遗留的旧集团/酒店代码，避免跨酒店复用隐藏参数 |
| `68f7e1a` | 英文部分预付（如 `10% deposit`）不得误判为全款 |
| `b2c37e6` | 旅行工具可见时，订单金额查询零供应商调用的行为测试 |
| `34ab0c9` | 前端权限助手名称修正；补齐切换会话后的上下文隔离测试 |

本文档单独作为交接文档提交，不包含在代码 HEAD 中。

## 2. 改动范围

### 2.1 工具可达性与路由（`50008d6`）

- `supabase/functions/ai-accounting/chat-routing.ts`
  - 旅行已授权时，普通聊天也始终选择 `compare_travel_hotels`；若旧版酒店工具可用而新对比工具不可用，才回退到 `search_travel_hotels`。
  - 业务关键词只作为提示，不再因此移除酒店只读入口。
  - `FLIGHT_REQUEST` 去掉单独的“往返”，必须出现机票/航班/往返机票等明确航空词；酒店“含往返接送吗”不会带出航班工具。
  - 未识别消息不再放开全部工具，改为安全只读集合（订单查询、知识、草稿只读查看），不暴露 `draft_accounting`、`draft_data_change`、`draft_memory` 等写入能力。
  - 新增 `travelQueryBlocked`，区分“不要保存”和“不要查”：前者仍可只读查价、禁止写入；后者隐藏旅行工具。
- `supabase/functions/ai-accounting/index.ts`
  - 工具循环对显式“不要查”的旅行工具调用执行二次拒绝，即使模型强行发出调用也不会触达供应商。
  - 提示词同步说明“看到工具不等于必须调用”，以及“只查价 / 不要保存”和“不要查 / 只总结”的区别。

### 2.2 连续追问上下文（`0a566a9`、`ed8695d`、`34ab0c9`）

- 前端 `public/app.js`、`public/round8-quote-model.js`
  - 从本会话最近一次可见酒店比价结果生成紧凑快照：上次条件、可见渠道行、报价摘要、取价时间，以及按界面渠道→房型→方案顺序计算的 `display_order`。
  - 快照只保留在浏览器当前会话内存中，按 `userId + conversationId` 隔离；清空会话、换账号、清空会话状态时清除。
  - `assistantModelContext()` 只附加当前会话的 `recent_travel_context`；原历史中的旅行结果仍不进入自由文本历史与会话摘要。
- 服务端 `supabase/functions/ai-accounting/travel-context.ts`
  - 按 `conversation_id` 校验，拒绝不匹配的上下文。
  - 客户视图只接受客户受众，并重新按白名单重建 query、row、offer 字段；不信任客户端已脱敏标记，剔除积分、佣金、税前、渠道 id、内部来源等。
  - 截断到 16 个渠道行、120 个方案和 120 条界面顺序，超出时标记 `truncated`。
  - 模型提示明确：上下文是会话提示、不是权威回包；新输入优先；换酒店清旧标识，换日期清旧价，无法确认“第几个方案”时先问。
- `supabase/functions/ai-accounting/index.ts`
  - 将归一化后的 `recent_travel_context` 送给模型；客户侧不泄露内部字段。
  - 换酒店时，若模型继续携带旧集团且新酒店名没有独立同集团证据，清除该集团提示；若继续携带旧 Directrate 酒店代码，直接删除。新酒店通过自身名称、资料或重新查号解析，避免把上一家酒店的积分代码用到新酒店。

### 2.3 渠道选择、缓存与刷新（`0a566a9`）

- `supabase/functions/ai-accounting/travel-comparison.ts`
  - 新增 `excludeChannels` / `exclude_channels`。显式排除优先于默认、全部和点名策略；与 `channels` 冲突时该渠道不查询，并保留 `explicitly_excluded` 说明行；被排除的 MyTour 查号辅助也不运行。
  - 新增保守的品牌→集团推断：喜来登/万豪/瑞吉/威斯汀等→万豪，希尔顿/华尔道夫/康莱德等→希尔顿，凯悦/柏悦/君悦/安达仕等→凯悦，洲际/金普顿/皇冠假日/假日等→洲际。名称不足以判断或品牌冲突时不推断；资料为 `not_applicable` 时不查询积分；客户视图始终跳过 Directrate。
  - 内部结果 `query` 增加 `hotel_name_en`、`directrate_chain`、`directrate_hotel_code`（包含本次通过 Directrate 解析出的代码）、`excluded_channels`；客户结果只保留可用且公开的字段。
  - 缓存键移除观测时间 `updatedAt`；保留账号范围、受众、渠道启停/默认/状态/授权过期、沙箱、helper 可用性、实际请求、酒店英文名和资料别名/代码/资格。查询观测写 `last_query_*` 只更新时间，不再导致下一次同请求失效。
  - 聊天工具路径缓存由 `ttlMs: 0` 改为 2 分钟；直接报价路径仍使用默认 10 分钟。`refresh_channels` 支持单渠道或 `all`，命中缓存保留真实 `retrieved_at`。
- `supabase/functions/ai-accounting/index.ts`
  - `compare_travel_hotels` 增加 `exclude_channels`、`refresh_channels`；`check_out` 改为可选。
  - 普通参考询价只有入住日时，服务端按入住日 + 1 晚试查，并在结果 query 返回实际日期；用户给出的日期/人数不改。
  - 客户工具定义/参数回显对 `channels`、`exclude_channels`、`refresh_channels` 做公开名称映射并移除 Directrate 等内部值。
- `public/round8-quote-model.js`、`public/round8-quote-ui.js`、`public/round8-price-table.css`、`scripts/check-round8-browser.mjs`
  - `normalizeQuery` / `queryFromResult` / `cleanQueryPayload` 保留 `hotel_name_en`、`directrate_chain`、`directrate_hotel_code`、`exclude_channels`；客户结果不回传内部集团/代码。
  - 单渠道刷新只调用目标渠道，`refresh_channels` 绕过对应缓存；成功时只替换目标行，其他渠道保留原时间，跨渠道最低价分组清空；失败时保留目标上次成功行并加“旧价 · 取价时间”标记，不丢旧价。
  - 打开“重新查询”表单时保留隐藏刷新条件；“刷新报价”明确绕过缓存。
  - 浏览器回归新增单渠道刷新成功/失败留旧价场景，以及同一页切换会话再返回的 AI 上下文隔离场景。

### 2.4 FlyBest 佣金（`454d14d`、`68f7e1a`）

- `supabase/functions/ai-accounting/travel-pricing.ts`
  - 只有付款金额/条款证明整段房费在预订时付清时才用 9%，其余默认 8%。
  - “全款”不再单独触发 9%；“担保，无需预付全款”“预订时付款 10%，到店付余款”“10% deposit”“No full prepayment required”等保持 8%；“明确预订时付清全款”“全款，预订时付清”“charge_at_booking 等于总价”等才用 9%。
  - 结构化文本解析、草稿和文字摘要共用这一口径；原有税前基数、日本 ÷ 1.265、其他地区税费拆分及忽略上游顾问佣金逻辑不变。

## 3. 回退方法

工作树无未提交源码改动；原型文件仍是上一轮遗留的未跟踪文件，不属于本分支提交。

- 整体回退：从 `9badcf7` 重新建分支，或 `git switch round9-autonomous-pricing && git reset --hard 9badcf7`（仅在确认不需要保留本轮提交时使用）。
- 按提交逆序回退：`git revert --no-edit 34ab0c9 b2c37e6 68f7e1a ed8695d 454d14d 0a566a9 50008d6`。
- 只回退佣金：逆序撤销 `68f7e1a`、`454d14d`。
- 只回退上下文/刷新：撤销 `34ab0c9`、`ed8695d`、`0a566a9`。
- 只回退路由可见性：撤销 `50008d6`。

本轮没有数据库迁移，不需要回滚生产表；没有部署，不需要回滚 Edge Function 或 Pages。回退代码后需要重新跑完整测试。

## 4. 前后对比

| 点 | 第九轮前 | 第九轮后 |
| --- | --- | --- |
| “查广州瑰丽明天的价格” | 可能只剩业务查询工具 | 业务查询工具与 `compare_travel_hotels` 同时可见，模型可自行选择零调用或查询 |
| “这家酒店含往返接送吗” | 因“往返”可能只剩机票工具 | 只出现酒店只读工具，无 `search_travel_flights` / `search_travel_activities` |
| “换成双床呢” / “只查 FlyBest” | 可能放开全部候选工具，包含写工具 | 安全只读集合 + `compare_travel_hotels`，不含草稿/记账/数据修改写工具 |
| 未识别请求 | `fallbackAll` 把全部工具给模型 | 只读兜底集合，写工具必须由明确任务触发 |
| “不要查了，只总结刚才的” | 可能仍能调用旅行工具 | 旅行工具隐藏，执行层二次拒绝，零供应商调用 |
| 同会话继续问 | 模型基本只有自然语言文本，看不到上一轮结构化报价 | 收到紧凑条件、可见报价与界面顺序；换酒店/日期的旧价和旧标识不会作为新结果 |
| 渠道排除 | 只能表达 `channels`，排除项可能被默认策略补回 | `exclude_channels` 在默认/全部/点名策略下都不会补回；冲突时说明未查询 |
| 喜来登积分 | 资料未填集团时可能 `missing_points_chain` | 内部可按可靠品牌补万豪；客户始终无 Directrate |
| 缓存 | 每次查询写观测时间会改变 `updatedAt`，使缓存键失效；聊天路径 TTL 为 0 | 观测时间不再影响缓存；聊天路径 2 分钟，显式刷新绕过目标缓存 |
| 单渠道刷新 | 新建一条只有目标渠道的查询，旧卡不变 | 只更新原结果的目标行；失败保留旧价并标记取价时间 |
| FlyBest 佣金 | “担保，无需预付全款”“预订时付款 10%”可能误用 9% | 8%（税前 2500 → 200）；只有明确全款才 9%（→ 225） |

## 5. 验证结果

本轮最终验证（分支代码 + 文档前的工作树）：

```text
node --experimental-strip-types --test tests/*.mjs
→ 71 tests / 71 pass / 0 fail

node node_modules/typescript/bin/tsc -p tsconfig.round7.json
node node_modules/typescript/bin/tsc -p tsconfig.round6.json
→ 均 exit 0

node scripts/check-round7-browser.mjs
node scripts/check-round8-browser.mjs
→ 均 exit 0
```

- 单测基础 69 项保留未删；新增 `tests/round9-autonomous-pricing-regression.mjs`、`tests/round9-commission-terms-regression.mjs`，合计 71 个测试文件。
- `tests/round9-flybest-muse-regression.mjs` 未改动，继续通过（SVAMI/MyTour 查号、名称变体、`sabre_hotel_rates_coded`、顾问权益价/公开价、日本税费、全款 9% 等）。
- Round 8 浏览器回归新增并通过：
  - `单渠道刷新只更新目标，失败保留旧结果并标记旧时间`
  - `同一页切换会话后，旅行追问上下文仍按会话隔离`
- 日志目录：`E:\hotelmanage-round7-evidence\round9\`，包含 `final-unit.log`、`final-tsc7.log`、`final-tsc6.log`、`final-browser7.log`、`final-browser8.log`，以及中途调试日志。
- 所有供应商调用均为本地模拟 MCP/回放夹具；没有真实供应商、真实模型或付费请求。浏览器测试使用真实 `public/index.html`、`app.js` 和样式资源，但 Supabase、`/functions/v1/ai-accounting`、时钟和 SSE 均为本地测试替身。**模拟只能证明链路与参数，不证明真实模型一定会主动查价。**

## 6. 代表用例

以下是按任务要求记录的“原话 → 实际可见工具 → 实际调用和关键条件 → 结果”。除特别标注外，均为**本地模拟（受控模型 + 模拟 MCP 渠道，运行真实 Edge handler）**。”可见工具“来自路由输出，模型实际调用由测试夹具控制。

### 6.1 广州瑰丽连续追问

1. `查广州瑰丽明天的价格`
   - 可见工具：`summarize_business`、订单只读查询工具、`compare_travel_hotels`；无写工具。
   - 实际调用：`compare_travel_hotels`，参数为 `hotel_name="Rosewood Guangzhou"`、`hotel_name_en="Rosewood Guangzhou"`、`city="Guangzhou"`、`country="CN"`、`check_in="2027-03-15"`、`adults=2`、`rooms=1`，未传 `check_out`。
   - 结果：服务端按 1 晚、1 间、2 成人试查，`query.check_out="2027-03-16"`、`nights=1`；模拟 Trivago 与 FlyBest 各调用一次，Rosewood 不调用 Directrate；返回两家渠道的参考报价。
2. `换成双床呢`
   - 可见工具：`compare_travel_hotels` 加只读兜底工具；无写工具。
   - 实际调用：无供应商调用。
   - 结果：模型下一轮收到 `recent_travel_context.query`（广州瑰丽、2027-03-15 至 03-16、1 间 2 成人）及上轮可见 offer；供应商 MCP 调用计数不变。
3. `只看双早可退`
   - 可见工具：`compare_travel_hotels`；如旧版酒店只读工具已授权，则同时有酒店只读工具；无航班/活动工具。
   - 实际调用：无供应商调用。
   - 结果：沿用同一上下文，不重复收费查询；受控模型回答筛选结果，未虚构新报价。
4. `含往返接送吗`
   - 可见工具：酒店只读工具 + `compare_travel_hotels`；无 `search_travel_flights`、无 `search_travel_activities`。
   - 实际调用：无供应商调用。
   - 结果：受控模型如实回答“当前报价没有接送信息，无法确认”，没有查询机票。

### 6.2 只查 FlyBest 与刷新

1. `广州瑰丽 2027-03-15 到 2027-03-17，两人，只查价不要保存`
   - 可见工具：`compare_travel_hotels` 与订单只读能力；无 `draft_accounting`、无活动/机票工具。
   - 实际调用：`compare_travel_hotels`，条件为瑰丽、2027-03-15 至 03-17、2 成人、1 间；服务端默认选择 Trivago + FlyBest，Directrate 因瑰丽不适用跳过。
   - 结果：返回参考报价；`draft=null`，没有生成订单草稿或写入。
2. `只查 FlyBest`
   - 可见工具：安全只读兜底 + `compare_travel_hotels`，不含草稿/记账/记忆写工具。
   - 实际调用：`compare_travel_hotels`，`channels=["flybest"]`，日期和人数沿用。
   - 结果：结果只含 FlyBest 行；同请求命中 2 分钟聊天缓存，`cache_hit=true`；Trivago 调用次数不变。
3. `刷新这家`
   - 可见工具：同上。
   - 实际调用：`compare_travel_hotels`，`channels=["flybest"]`、`refresh_channels=["flybest"]`。
   - 结果：缓存被目标渠道绕过，FlyBest 模拟 MCP 再调用一次；Trivago 调用次数不变；结果行 `cache_hit=false`，日期/人数未丢。

### 6.3 喜来登 → 瑰丽 → 喜来登（角色边界）

1. `广州粤海喜来登住一晚`
   - 可见工具：`compare_travel_hotels`。
   - 实际调用：`compare_travel_hotels`，只给喜来登中文名/英文名、2027-03-15、2 成人、1 间；未传集团和代码。
   - 结果：服务端按品牌补 `marriott`，选择 Directrate；模拟 Directrate `hotels` + `award` 成功，内部结果有 56,000 分/晚积分行，`query.check_out="2027-03-16"`。
2. `同一天换广州瑰丽`
   - 可见工具：`compare_travel_hotels`。
   - 实际调用：`compare_travel_hotels`，瑰丽、同一天、同人数；测试故意让模型带入上一轮遗留的 `directrate_chain="marriott"`、`directrate_hotel_code="GZ-SH"`。
   - 结果：服务端在换酒店时清除旧集团提示和旧酒店代码；瑰丽不使用 Directrate，没有新增 `award` 调用；结果 `query.directrate_chain` 为空、无积分行。
3. `再换回喜来登`
   - 可见工具：`compare_travel_hotels`。
   - 实际调用：`compare_travel_hotels`，重新使用喜来登名称。
   - 结果：Directrate 重新进入计划并返回积分行；若未新增 `award` 调用，测试强制要求该积分行为 `cache_hit=true`，证明确实是同一酒店同条件的缓存复用。
4. 普通用户重跑喜来登
   - 可见工具：客户侧 `compare_travel_hotels`（schema 无 Directrate 集团/代码字段，无内部渠道枚举）。
   - 实际调用：受控模型故意传入 `directrate_chain` / `directrate_hotel_code`，服务端仍按客户视图计划跳过 Directrate。
   - 结果：Directrate `hotels` / `award` 调用数不变；客户结果无 Directrate 行、无 points 字段；模型输入不含 `directrate`。

### 6.4 某渠道超时与单渠道重试

1. `广州瑰丽 2027-03-15 住一晚，两成人`（指定 Trivago + FlyBest）
   - 可见工具：`compare_travel_hotels` 及相关只读工具。
   - 实际调用：`compare_travel_hotels`，`channels=["trivago","flybest"]`；模拟 Trivago 超时，FlyBest 成功。
   - 结果：Trivago 失败行保留（`status="error"`、无 offer），FlyBest 报价行保留；两家供应商各被调用一次。
2. `重试 Trivago`
   - 可见工具：同上。
   - 实际调用：`compare_travel_hotels`，`channels=["trivago"]`、`refresh_channels=["trivago"]`。
   - 结果：Trivago 再次调用并成功；FlyBest 调用次数不变，证明已成功渠道没有重复查询。

### 6.5 订单查询、不要查、不要保存

1. `查昨天录入的订单金额`
   - 可见工具：`summarize_business`、订单只读查询工具和 `compare_travel_hotels`。
   - 实际调用：`summarize_business`（2026-12-31，按订单日期，全部类型）；没有调用旅行工具。
   - 结果：业务查询 completed，酒店 supplier 调用数为 0；`travel_results` 为空。
2. `不要查了，只总结刚才的`
   - 可见工具：只读兜底工具，无酒店/机票/玩乐工具；`travelQueryBlocked=true`。
   - 实际调用：测试强制模型发出 `compare_travel_hotels`，服务端返回“用户本轮明确不要查询……”错误，供应商调用数为 0。
   - 结果：只能总结已有信息，并说明不是最新查询。
3. `只查价不要保存`
   - 可见工具：只读查询工具 + `compare_travel_hotels`；`writeBlocked=true`，无 `draft_accounting`。
   - 实际调用：只读对比；无订单草稿、无订单/资金写入。
   - 结果：可以查价，但草稿/写入被阻止。

### 6.6 本机浏览器中的单渠道刷新

- 层级：**本机浏览器（真实页面/脚本/样式 + 模拟 Supabase 与 SSE）**，不是线上浏览器。
- 打开一条内部酒店报价，点开道旅 RollingGo 方案详情，点击“刷新此渠道”。
- 请求：`mode="travel_quote"`，`query.channels=["rollinggo"]`、`query.hotel_name="Rosewood Guangzhou"`、日期为 2027-03-15 至 03-17，`refresh_channels=["rollinggo"]`。
- 成功回包：只更新 RollingGo 首方案 4,100 → 4,200；Trivago 行和取价时间保持原值；没有“旧价”标记。
- 随后模拟服务端 503：保留 RollingGo 已刷新价格 4,200 和原取价时间，页面与消息 metadata 标记“旧价”；Trivago 行不变。

### 6.7 同一页切换会话后返回

- 层级：**本机浏览器 + 模拟后端**。
- 会话 A 有可见酒店报价；问“换成双床呢”时，模拟 chat 请求体包含 `recent_travel_context`，条件为广州瑰丽 2027-03-15 至 03-17，并带可见 offers。
- 切到会话 B 问“查昨天录入的订单金额”，请求体不含 `recent_travel_context`。
- 切回会话 A 问“刷新这家”，请求体重新包含会话 A 的瑰丽上下文，且 `conversation_id` 仍为 A。

## 7. 失败项、未验证项与边界

### 7.1 验证层级

| 层级 | 是否执行 | 说明 |
| --- | --- | --- |
| 本地模拟（受控模型 + 模拟渠道） | 是 | 真实 Edge handler、真实路由/工具循环/聚合/缓存/权限代码；模拟 OpenAI 响应与 MCP 渠道 |
| 真实模型 + 模拟渠道 | 否，待验 | 没有调用真实模型 API；不能证明真实模型会主动查价 |
| 真实供应商 | 否，待验 | 没有调用 RollingGo、Trivago、FlyBest、Directrate 等真实接口，也没有付费请求 |
| 线上浏览器 | 否，待验 | 未部署；生产页面、Function 与 production model 未经过本轮联调 |

### 7.2 已知边界

- **内部历史重开**：没有数据库迁移，也没有新增服务端上下文持久化表。内部旅行结果仍会被既有数据库触发器脱敏；最近上下文只在当前浏览器页面内按会话缓存。**同一页切换会话再返回可用；整页刷新后，内部结构化旅行历史仍不可恢复，需要重新查价或重新说明条件。** 这一限制已由前端测试覆盖“同页切换”，未覆盖“刷新页面后恢复”。
- **客户历史**：客户安全结果沿用既有保存机制；服务端 `travel-context` 仍会对外部传来的客户上下文做字段白名单重建，防止客户端伪造 internal 字段。
- **通用 `hotel_code`**：当前请求模型没有独立的通用 `hotel_code` 入参；本轮保留的是已有且实际使用的 `hotel_name_en`、`directrate_chain`、`directrate_hotel_code`（含 Directrate 自动解析出的代码）。没有凭空增加供应商不支持的参数。
- **儿童年龄**：全局校验仍要求儿童人数与儿童年龄数量一致，避免缺少年龄时报出错误的入住口径；模型在缺年龄时先问。没有把未知年龄静默传给需要年龄的渠道。
- **延迟刷新**：单渠道刷新期间同一报价板禁止并发刷新；A/B 直查的晚到响应回归继续通过。没有单独构造“两次单渠道刷新竞态”的延迟浏览器用例。
- **真实模型行为**：所有“原话 → 工具 → 结果”均由受控模型替身驱动。它验证的是工具可见性、传参、服务端策略、聚合与 UI 合并；不证明真实模型会主动选择工具或正确理解每句话。
- **生产部署**：按用户要求未部署，未推 `main`。本文档与分支仅用于 Codex 独立复审。

## 8. 复审入口

建议复审按以下顺序阅读：

1. `supabase/functions/ai-accounting/chat-routing.ts`：工具可见性与否定语义。
2. `supabase/functions/ai-accounting/travel-context.ts`：客户端上下文白名单/隔离。
3. `supabase/functions/ai-accounting/travel-comparison.ts`：排除、品牌推断、缓存键、query 隐藏条件、解析代码。
4. `supabase/functions/ai-accounting/index.ts`：工具/提示词/循环、上下文传递、单晚默认、旧酒店标识清理。
5. `public/app.js`、`public/round8-quote-model.js`、`public/round8-quote-ui.js`：会话缓存、隐藏参数、单渠道刷新合并。
6. `supabase/functions/ai-accounting/travel-pricing.ts`：8%/9% 条款判断。
7. 测试：`tests/chat-routing-regression.mjs`、`tests/round6-agent-tool-loop-regression.mjs`（新增受控模型旅程）、`tests/round9-autonomous-pricing-regression.mjs`、`tests/round9-commission-terms-regression.mjs`、`tests/round9-flybest-muse-regression.mjs`、`scripts/check-round8-browser.mjs`。

需要重点复审的风险点：

- 真实模型是否会滥用常驻 `compare_travel_hotels`，或在“普通聊天/订单查询/不要查”场景产生不必要调用；本轮只验证了受控模型链路与服务端拒绝边界。
- 仅内存的最近内部上下文在整页刷新后的可用性；若要求跨刷新恢复，需要单独评审服务端专用存储/迁移，不能直接把内部明细写入用户可读消息 metadata。
- 客户上下文白名单是否覆盖未来新增字段；当前新增即默认丢弃，需随字段协议一起维护。
- `compare_travel_hotels` 的提示词长度和工具集合对真实模型选择率的影响，需在授权付费联调时验证。
