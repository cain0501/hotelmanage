# 第八轮 AI 酒店查价 UI 交接单

更新时间：2026-12-31（Asia/Shanghai）

> 集成后补充：本单记录 `round8-ui@418dabb` 的原始 UI 交付。与 `round8-pricing` 合并后的 `round8-integration` 已按负责人授权合入 `main` 并推送前端网站；协议适配（客户 `match_summary`/`on_request`/供应商截断提示）和全套联合验证见[集成交接](round8-integration-handoff.md)。本单内部关于“后端未修改/协议尚未上线”的描述指 UI 分支本身；2027-01-01 生产 `ai-accounting` v60 与迁移已部署（详见集成交接第 8 节）。
>
> **2027-01-01 最新状态**：本单描述的卡片视图已被按渠道价格表替换（提交 `d11494c`）。新实现、房型翻页、行内详情、积分测算和迁移后的回归见[价格表 UI 交接](round8-price-table-ui-handoff.md)；本单保留为原始 UI 交付历史。

- 工作目录：`E:\hotelmanage-ui`
- 分支：`round8-ui`（只提交并推送此分支，未合并 `main`，未部署）
- 起点提交：`5782945076bfc7556be1e9e5793912ba916114d6`
- 实现提交：`de174c7726169c5737adf1cf463ceab3b7089583`（Round 8 AI hotel quote board and direct quote flow）
- 本交接单：随 `round8-ui` 分支的下一个文档提交入库
- 样例版本：直接使用 `tests/fixtures/round8/` 的八份协议样例，未修改、未复制进 `public/`；协议文档为 `docs/round8-data-protocol.md`（2026-12-31）。

## 1. 交付范围

本次只改前端、前端测试、验收文档和脱敏截图。没有修改 `supabase/functions/`、迁移、后端样例、渠道调度、财务公式、权限或生产配置；没有合并 `main`，没有部署。`travel-channels.js/css` 也没有修改，旧渲染器继续作为回退。

| 文件 | 作用 |
|---|---|
| `public/round8-quote-model.js` | 纯数据模型：结果识别、酒店/房型身份、客户裁剪、报价分组/筛选、严格组最低标记、客户报价引用校验、图片 URL 白名单、自然语言条件提示 |
| `public/round8-quote-stream.js` | 纯流模块：SSE 解析、跨块 UTF-8/CRLF/心跳、请求与会话隔离、`seq` 去重、audience/permission 校验、A/B 并行运行状态、断线保留 |
| `public/round8-quote-ui.js` | 唯一查价渲染入口、事件委托、筛选/单位切换/选择、积分、权益与佣金、参考组、客户报价复用、直接询价表单、SSE 订阅、会话/权限/登出 hooks |
| `public/round8-quote-ui.css` | 查价组件专用样式；米白纸面、深绿文字、香槟金点缀；按容器宽度 920/720 响应；仅限 `.r8-*` 和必要容器规则 |
| `public/index.html` | 新样式/脚本、直接询价表单、入口按钮；`app.js` 版本升至 `20261231-140`，新资源同为 `20261231-140` |
| `public/app.js` | 传给新渲染器消息上下文；直接询价消息不重复显示正文/不显示复制；滚动改为用户位于底部才跟随 |
| `tests/round8-quote-modules.test.mjs` | 模型与流模块测试（分类、隔离、报价绑定、筛选/积分、SSE 分块与运行状态机） |
| `scripts/check-round8-browser.mjs` | 真实浏览器回归：真实 `index.html`、`app.js`、全部样式；测试桩仅替换 Supabase、`ai-accounting` fetch 流和时钟 |
| 既有测试 | 6 个版本断言文件只把 `app.js` 版本从 `20261231-139` 更新到 `20261231-140`，没有减弱安全断言 |
| `output/round8-ui/` | 20 张精选脱敏截图和 `round8-browser-results.json` |

### 关键行为

- **双入口、一套组件**：自然语言路径接到 `hotel_channel_comparison` 后新建组件渲染；对话内直接询价 `POST /functions/v1/ai-accounting`，`mode: "travel_quote"`，读取 `text/event-stream`。完成后保存为同一条消息卡片，不经过模型、不追加模型文本。
- **流与隔离**：首块即可建立消息；`offer_id` 维持选择/详情/焦点；按请求、会话、权限、`seq` 拒绝错会话、旧请求、重复事件、越权和错 audience 事件；切换会话中止旧请求并清旧卡；登出/切账号清 DOM、选中项并关报价窗；撤权清内部卡、选中项和已开的 `travelQuoteDialog`。
- **首条暂选 → 最终确认**：实时卡从“正在建立查询”到最终保存使用同一 `request + index` scope；首条到达后即可选择，暂存待确认；最终 `query_completed` 到达后按 `offer_id` 与行签名核对，确认后才写入服务端 `customer_quotes` 引用，并在最终卡替换时恢复焦点；核对失败会提示重新确认。
- **响应式与图片**：容器宽度 920px 以下收次要信息，720px 以下方案卡化；页面无横向溢出；酒店图只接受当前 CSP 允许的 `image-cdn.rollinggo.cn` / `image-cdn.rollinggo.ai`，失败保留占位；不逐单请求 MCP。
- **价格与责任边界**：筛选和每晚/全程切换仅在本地；最低价只取严格 `comparable_groups` 标记；参考组始终显示“参考比较 / 非严格最低价”；积分不进入现金行和现金最低价；客户报价只复用服务端 `customer_quotes`（`price_locked` 且酒店/房型/日期/间数/晚数/币种一致），缺失或不匹配给出原因，不拿原价拼接。
- **内部收益**：权益价/佣金行在折叠状态即可看到类型与金额（如“预计佣金 ¥312”），展开看税前依据；佣金只采用后端字段，FlyBest 口径由后端下发（2027-01-01 更新：担保/未全款 8%，原文明确全款/预订时付清 9%），缺少基数显示“待核”，显式 0 保留 ¥0；没有通用权益清单。
- **回退**：`renderAssistantTravelResults` 只接管 `isRound8Result` 的结果，其余结果仍交给旧渲染器；直接询价接口返回 404/405 或表示不支持 mode 的 400 时，回退到现有 AI 对话路径；超时/断线标记“结果不完整”并保留已返回行，不自动重试。

## 2. 实际运行命令与结果

环境：Windows、Node `v24.22.3`、Microsoft Edge（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`），`playwright-core 1.66.1`、`@electric-sql/pglite 0.6.4`、`typescript 5.9.3`。当前环境未安装 `npm`/`pnpm`，因此没有字面执行 `npm test`，而是用等价的 Node 命令；依赖复用本地已安装版本，未提交 `node_modules`。

```powershell
$node = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
Set-Location E:\hotelmanage-ui

# 新增纯模块测试
& $node --experimental-strip-types --test tests\round8-quote-modules.test.mjs

# 完整 Node 测试（tests\*.mjs 展开为 65 个文件）
$files = (Get-ChildItem tests -Filter '*.mjs' | Sort-Object Name | ForEach-Object { $_.FullName })
& $node --experimental-strip-types --test @files

# 既有第七轮浏览器回归
& $node scripts\check-round7-browser.mjs

# 新增第八轮浏览器回归
& $node scripts\check-round8-browser.mjs

# 语法检查
& $node --check public\round8-quote-model.js
& $node --check public\round8-quote-stream.js
& $node --check public\round8-quote-ui.js
& $node --check public\app.js
```

最终结果：

| 检查 | 结果 |
|---|---|
| `tests/round8-quote-modules.test.mjs` | 通过 |
| 完整 Node 测试 | **65 / 65 通过**，0 失败，0 跳过 |
| `scripts/check-round7-browser.mjs` | 通过（管理员渠道、Secret 对话框、授权交接、响应式和旧比较卡） |
| `scripts/check-round8-browser.mjs` | **通过**，9 组场景全部断言成功 |
| 语法检查 | 通过 |

第八轮浏览器回归覆盖的场景（均为真实前端 + 本地测试桩）：

1. 1440×1000 内部完整会话：单酒店、筛选与空筛选、每晚/全程切换、选中、筛选隐藏已选项保留、权益与佣金展开、参考组、客户报价预览（`travelQuoteDialog`）、滚动保持、撤权清空、登出清 DOM。
2. 客户隔离与旧历史：普通用户客户版无内部字段/佣金/积分/真实渠道 ID；旧 `hotel_channel_comparison` 仍由旧渲染器显示。
3. 820×1100 平板：多房含 2 位儿童（8、10 岁）、长双语酒店名和房型、缺图/坏图回退、内部跳过渠道原因展开。
4. 390×844 手机：单酒店首屏、积分独立面板（53,500 分、每晚 26,750、每万分 ¥332 / 基准 ¥400、估值结论）、筛选双早 + 全程、选中方案与摘要、触控高度、无页面级横向滚动。
5. 360×800 直接询价表单与流：必填校验、连续提交防重复、CRLF/心跳/UTF-8 跨块、错误请求/错会话/重复 `seq` 拒绝、首条可交互、最终两条保留一条失败说明、真实超时后标记不完整并保留首条、不自动重试。
6. 八份客户样例全部回放：四张客户卡，无积分痕迹、无内部字段、不显示内部跳过渠道。
7. 同名多酒店：候选摘要（两家同名、不跨酒店比较）、未选不展开、稳定标识切换、重渲染保留选择。
8. 合成边界：严格组与参考组、含税无税前、显式佣金 0、沙盒不可报价、五种失败状态与空态、单渠道单方案、无权益清单、关键词未匹配“以下是其他房型”回退。
9. 并发与回退：A/B 并行、B 先完成、A 迟到只更新 A；切换会话中止旧请求并清卡；`travel_quote` 404 回退到现有 AI 对话、用户消息不重复；503 服务错误显示错误回复、不重试。

筛选/单位切换、已保存卡渲染和客户视图的网络计数均为 0；直接询价双击只发 1 次 `travel_quote`；超时和服务错误都不自动发起第二笔。完整机器可读结果见 `output/round8-ui/round8-browser-results.json`。

## 3. 事件到达和界面可交互时间

测试在 `page` 内用 `performance.now()` 记录“测试桩向 `fetch` 流写入事件”的时刻和“DOM 首次出现可选择方案 / 保存后的最终卡”的时刻；网络等待是测试脚本通过真实浏览器 `fetch` → `ReadableStream` → `TextDecoder` 链路模拟的，不是真实供应商时延。测量包含 Playwright 轮询和进程通信，属于本地合成网络下的上界样本，**不代表真实供应商性能**。

时钟固定为 `2026-12-31T15:20:00Z`（北京时间 23:20），避免样例中的 2027 报价日期随机器日期漂移。

| 测量 | 结果 |
|---|---|
| 360px 场景：模拟 fetch 开始 → 首条 `channel_result` 到达 | 442.6 ms（其中包含测试主动等待、错误事件和首条结果模拟的脚本时长） |
| **首条结果到达 → 该行可选择（界面可交互）** | **19.3 ms** |
| **最终事件到达 → 保存后的最终卡可见** | **21.3 ms** |
| 超时中止 | 配置 900 ms，实测 abort 899.7 ms；保留首条报价并显示“结果不完整”，未重试 |

测试实际跑通了“第一条先到 → 暂选方案 → 其余渠道返回 → 最终卡确认选择并恢复焦点 → 打开客户报价预览”，并用分阶段截图 12 / 12b / 13 / 13b 留证；未录制视频。若验收需要录屏，可在同一测试上补录，不影响当前代码。

## 4. 截图索引

全部使用合成样例，保存在 `output/round8-ui/`。角色中“内部”指有 `travel.raw_price` 的账号，“客户”指无内部价权限的普通用户；所有人物、酒店、价格均为合成。

| 文件 | 视口 | 角色 | 场景 |
|---|---|---|---|
| `01-desktop-internal-top.png` | 1440×1000 | 内部 | 广州瑰丽单酒店完整会话顶部 |
| `02-desktop-internal-selected.png` | 1440×1000 | 内部 | 选中首方案、绿色勾选与已选摘要 |
| `03-desktop-benefits-expanded.png` | 1440×1000 | 内部 | 权益及费用展开：折叠行可见“预计佣金 ¥312”，展开显示税前依据与已返回权益 |
| `04-desktop-customer-quote-preview.png` | 1440×1000 | 内部 | 复用 `travelQuoteDialog` 的客户报价预览，对客总价 ¥4,387，价格字段锁定 |
| `05-desktop-customer-view.png` | 1440×1000 | 客户 | 客户版单酒店卡：无内部字段、无选择/报价动作 |
| `06-tablet-multiroom-long-name.png` | 820×1100 | 内部 | 多房含 2 位儿童、长双语酒店名、坏图回退占位 |
| `07-tablet-multiroom-offers.png` | 820×1100 | 内部 | 同一多房场景的方案卡：长房型、双卧床型、筛选与选择 |
| `08-mobile-points-top.png` | 390×844 | 内部 | 积分酒店单酒店首屏 |
| `09-mobile-points-panel.png` | 390×844 | 内部 | 积分独立面板：全程/每晚积分、现金补款、每万分价值与基准 |
| `09b-mobile-points-verdict.png` | 390×844 | 内部 | 积分估值结论、口径说明与参考组入口 |
| `10-mobile-filter-stay.png` | 390×844 | 内部 | 双早筛选 + 全程切换均为本地状态 |
| `10b-mobile-stay-price.png` | 390×844 | 内部 | 全程为主价，保留“估算”和每间每晚副价 |
| `11-mobile-selected.png` | 390×844 | 内部 | 已选摘要、对客价与“预览客户报价” |
| `11b-mobile-selected-offer.png` | 390×844 | 内部 | 选中方案卡：勾选符、边框、按钮共同表示 |
| `12-mobile360-first-result.png` | 360×800 | 内部 | 流式首条结果先到的可读/可选状态 |
| `12b-mobile360-first-selected.png` | 360×800 | 内部 | 首条到达即暂选：显示等待完整报价核对，不提前生成客户报价 |
| `13-mobile360-final-result.png` | 360×800 | 内部 | 最终结果：成功渠道保留、失败渠道不覆盖其他行 |
| `13b-mobile360-customer-preview.png` | 360×800 | 内部 | 最终快照确认首条暂选后，直接复用既有客户报价预览 |
| `14-mobile360-timeout-incomplete.png` | 360×800 | 内部 | 超时/断线：保留首条，标记结果不完整并要求重查 |
| `15-desktop-multi-hotel-candidate.png` | 1440×1000 | 内部 | 同名多酒店候选，先选酒店再展开对应报价，不跨酒店比较 |

说明：测试环境拦截了 Google Fonts，截图使用本机回退字体；生产页面仍按原配置加载字体。正式发布前请由 Codex 在实际字体与真实图片下做最终视觉复审。

## 5. 未接齐字段与真实联调待办

1. **真实 `travel_quote` mode 尚未完成真实供应商联调**：前端已按协议实现 `POST /functions/v1/ai-accounting` + SSE；生产 `ai-accounting` v60 已部署，仍需要用真实账号复核真实 JWT/CORS、流式响应和真实渠道调度。后端不可用或返回不支持时会自动回退现有对话查价；本轮所有流测试仍是本地测试桩，不能写成“真实供应商通过”。
2. **酒店封面字段**：协议样例未携带封面。UI 兼容 `hotel_image_url`、`hotel_cover_url`、`image_url`、`hotel.image_url/cover_url`、`hotel_profile.image_url/cover_url/manual_cover`、`planning.hotel.image_url/cover_url/manual_cover`，并只接受当前 CSP 白名单 `image-cdn.rollinggo.cn` / `image-cdn.rollinggo.ai`。后端若使用其他字段或其他授权图片域名，需要先确认 CSP 和图片授权，再同步适配；否则会按设计回退占位。未实测真实 CDN 图片加载，只实测了占位、404 坏图和加载失败回退。
3. **严格组与参考组**：八份样例的 `comparable_groups` 均为空，参考组存在；严格组逻辑已用合成数据测试。后端需保证严格组只在所有关键条件完全一致时产生，并正确处理 `lowest_total_price` / `lowest_price_per_night`；字段或口径变化需同步调整模型。
4. **`planning.skipped`**：内部视图会显示跳过的渠道及后端原因；客户结果没有 `planning`，因此不显示。需要后端继续保证客户结果永不携带 `planning`、`channel_id`、`price_basis` 内部口径或佣金字段。
5. **客户报价引用**：当前校验依赖 `customer_quotes[].offer_id` 与 `price_locked`、`customer_total_price`、酒店/房型/日期/间数/晚数/币种一致；报价有效期、24 小时查价时间等仍由既有 `startTravelQuote`/`currentTravelQuoteView` 在预览时校验。若后端字段改名，会出现“缺少服务端客户报价”或“不一致”的明确禁用原因，不会用原价拼接。
6. **摘要型响应**：仅在 `price_kind: "reference_text"` 的行内支持“见摘要”展示，没有新增独立摘要响应 kind；如果后端后续定义新的摘要结果结构，需要再加适配。没有虚构价格行。
7. **真实图片/字体/视觉**：测试环境无 Google Fonts、无真实图片。截图用于结构和交互证据，最终发布前需 Codex 视觉复审。
8. **旧功能回归边界**：完整 Node 测试和第七轮浏览器回归通过；本轮浏览器额外确认了 AI 输入区/附件按钮存在、普通对话回退可用、旧历史卡仍走旧渲染器，但没有在本脚本中重测 AI 录单全流程、PDF 附件上传、草稿确认、机票和活动卡片。Codex 集成阶段请继续保留既有 `npm test` / `test:browser` 回归。
9. **复制/导出**：客户报价预览复用既有 `travelQuoteDialog`（复制客户文案、保存客户版图片、导出客户版文件、转订单草稿按钮均未改动）；本轮回归验证了预览内容与禁用状态，没有重新做剪贴板/导出文件的端到端断言。筛选前后网络计数已核对为 0。
10. **环境依赖**：本机没有 npm/pnpm，未字面执行 `npm test`；已用等价 Node 命令完成 65 个 Node 测试、第七轮和第八轮浏览器回归。测试依赖未提交。

## 6. 回退办法

- 本改动是纯前端、单实现提交。最干净的回退是在 `round8-ui` 上执行 `git revert de174c7726169c5737adf1cf463ceab3b7089583`（再回退随后的文档提交），或由集成负责人在合并提交上反向回退。不要只删新 JS/CSS 而保留 `index.html` 对它们的引用。
- 后端未修改，不需要数据迁移或函数回滚。若后端 `travel_quote` 尚未部署/临时关闭，前端对 404/405/不支持 mode 的 400 会自动回退到现有 AI 对话查价；服务错误则显示错误回复，不写入订单或资金。
- 旧的历史卡、旧对比卡（`travel-channels.js`）保持原路径，回退后继续可用。

## 7. 总方案 A01–A12 状态

“UI”列是本分支实际验证结果；“后端/真实联调”列说明发布前仍需确认的部分。测试桩回放不等同真实供应商通过。

| 编号 | UI 结论 | 后端/真实联调 | 证据与备注 |
|---|---|---|---|
| A01 | **UI 已通过** | 样例合同通过；真实渠道待后端 | 广州瑰丽单酒店内部/客户 fixture 均回放；单酒店占满宽度、无空积分模块、无多余空白；内部与客户字段隔离已断言。真实各渠道调用次数由后端样例的 `mock_calls` 与合同测试证明，UI 不发起额外调用。 |
| A02 | **UI 已通过** | 资格/跳过策略待后端真实联调 | 积分酒店 fixture：内部独立积分面板、现金与积分分离、现金最低价不受积分影响；客户版无积分痕迹。积分资格由后端决定；UI 不凭酒店名称猜集团或补查。 |
| A03 | **UI 部分通过；MASON 数据未验证** | 待后端样例 | 关键词未匹配提示已实现并合成测试（“以下是其他房型，不能视为指定房型报价”）；双卧/双床/大床作为独立床型类和字段显示。MASON PATTAYA 8 条低价干扰、两款双卧别墅样例未提供，未验证。 |
| A04 | **UI 逻辑已实现；样例未覆盖** | 待后端样例 | 床型类、早餐 0/1/2/4 与未知 null 的展示/筛选已实现，未知不作为 0；`two_bedroom`/`twin`/`king`/`double`/`single` 分开。缺“2 单人床/1 特大床/4 早餐”专用 fixture 的端到端验证。 |
| A05 | **UI 已通过** | 跳过/资格原因由后端提供；真实联调待办 | 多房 2 间、2 晚、儿童 8/10 岁 fixture 回放；内部可展开跳过原因（FlyBest 不支持儿童/多间房等）；不缩小人数、不把单间价当全程价、无严格组时不发最低徽章。客户版不显示内部跳过原因。 |
| A06 | **UI 已通过** | 对客加价/渠道白名单/真实供应商隔离待后端 | 管理员内部版/普通用户客户版/客户报价预览/撤权后清空均已测试；客户 DOM/文本无佣金、内部 ID、积分、真实品牌字段；撤权清卡、清选中并关报价窗；登出清 DOM。真实渠道计价和客户裁剪仍以服务端返回为准。 |
| A07 | **UI 已通过（合成边界）** | 2027-01-01 已接入真实 FlyBest 逐条文本方案 | 权益价折叠行显示“预计佣金 ¥312”或待核，展开显示税前依据；税前缺失显示待核，不用含税总价直接乘；显式佣金 0 显示 ¥0；2027-01-01 更新：后端可下发 9% 全款预设，UI 按后端字段显示；无通用权益清单；背景平台不出现在任何产品界面。 |
| A08 | **UI 通过（fixture + 合成）；问道摘要/异常公开价未验证** | 待后端样例 | 沙盒标记“沙盒价 · 不可报价”，选择被拒并解释原因；参考组非严格最低价、不进入最低价；积分缺现金对照不强行比较；无现金对照时结论为“无法判断/缺少可比现金”。问道摘要型响应、公开价异常暂无专用样例。 |
| A09 | **UI 已通过** | 后端真实耗时/调度待联调 | 360px 流式回放：首条约 19.3 ms 后可选，最终卡约 21.3 ms 后可见；首条到达即选择，最终快照到达后按 offer_id/签名确认、保留选择并把焦点恢复到方案按钮，随后打开客户报价预览；最终两家保留、失败仅影响自身；超时保留首条、标记不完整、不重试；时间记录见上。所有时间差在测试桩模拟，不代表供应商时延。 |
| A10 | **UI 通过（重复/错请求/切会话/撤权）** | 主动刷新缓存策略待真实联调 | 重复 seq、错 request_id、错 conversation_id、audience 不符、越权均拒绝；连续提交只发 1 次；A/B 并行且 A 迟到不污染 B（更新 A 卡或丢弃）；切换会话中止旧请求；撤权清内部旧结果；超时不自动重试。未覆盖主动刷新缓存命中的真实后端路径和缓存命中绩效。 |
| A11 | **UI 已通过（响应式/预览）；复制按钮未在本轮重测** | 真实图片/字体由发布环境验证 | 1440/820/390/360 截图齐全，无页面级横向滚动；单家、同名多家、缺图/坏图、长名、空结果/失败、超时、折叠、选中摘要和客户预览均有 DOM 断言或截图；客户报价复制/导出按钮沿用既有组件，本轮未做剪贴板断言。 |
| A12 | **既有回归通过；本轮未重跑全部旧 UI 流程** | 真实后端联合回归待 Codex | 完整 Node 65/65 通过；第七轮浏览器回归通过；旧历史比较卡确认仍走旧渲染器；直接询价不支持时回退现有对话路径且不重复用户消息。AI 录单/附件/草稿确认/机票/活动由既有测试覆盖，但本轮新增脚本未逐项重测；未修改其业务代码。 |

## 8. 交接下一步

请 Codex 做最终视觉复审和发布前联调，重点检查：真实字体/图片下的 1440 与 390 首屏、`travel_quote` 上线后的真实 SSE/CORS/JWT、真实 `planning.skipped`/`reference_groups`/`customer_quotes` 字段、严格组最低价口径，以及既有 AI 录单/附件/草稿流程在集成后的浏览器回归。本分支不应自行合并 `main` 或部署生产。
