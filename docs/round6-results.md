# 奢隐第六轮交付记录

- 开工分支：`round6-execution`
- 开工提交：`792b547`（与 `origin/main` 同点，含第五轮修复与既有报表、房型图片改动）
- 证据目录：`E:\hotelmanage-round6-evidence-20261230-2346`
- 说明：以下均为本地开发环境、脱敏夹具与模拟后端结果；没有推送、部署、付费调用或生产库变更。

## 阶段 1｜数据正确性、会话并发、封面恢复与首屏

- 起止范围：`792b547` → 阶段 1 提交（本文件所在提交；后续阶段独立提交）
- 改动文件：`supabase/functions/ai-accounting/chat-routing.ts`、`supabase/functions/ai-accounting/index.ts`、`public/app.js`、`public/journal.js`、`public/hotels.js`、`public/index.html`、`public/journal.css`、`public/ai-workbench.css`、`scripts/check-round2-browser.mjs`，以及 `tests/chat-routing-regression.mjs`、`tests/material-draft-regression.mjs`、`tests/round6-concurrency-cover-regression.mjs`、`scripts/check-round6-stage1.mjs`。

### 1A 直接粘贴订单生成草稿｜通过

- 问题复现：完整单据里的 `GMV / 售价`、`取消政策：不可取消`、`开票状态：未开票` 被当成用户指令，原样粘贴只命中业务查询，未暴露 `draft_accounting`；「预订草稿」快捷语也没有明确新增动作。
- 修复：在路由前区分「字段键值行」与自由指令文本；字段值只作为数据，不再决定查询/修改/知识意图。快捷入口发送“新增订单”。原样、去掉 GMV、加“新增订单”、点击快捷语四种输入均路由到 `accounting` 并只暴露 `get_order_detail` 与 `draft_accounting`；整张单据配合「上月 GMV 多少」「查重复」「只核对利润」保持查询路由且不暴露写工具。已有草稿时，粘贴一张新单只给 `get_active_draft` 并询问“补充当前草稿还是新建另一单”；「成本改成 23000」仍走 `draft_edit`。
- 解析：支持 `2027年1月4日` 中文日期、离店日期、间数、客户已收、供应商已付、结算模式；按入离日期补晚数；`入住人：甲、乙、丙` 保留完整多值。明确填写的「客户已收金额」保留金额但不臆造收款状态；无状态字段时收款状态仍为 `unknown`。GMV 采用单据给出的订单合计，不乘间夜数。正文仅包含“数量 × 单晚售价”口径且未给合计时仍沿用原规范化逻辑；金额冲突不会自动选择。
- 回归：`tests/chat-routing-regression.mjs` 新增整单、去 GMV、显式新增、快捷语、三种查询、有草稿歧义/明确新建/成本修改与提示词路由断言；`tests/material-draft-regression.mjs` 新增粘贴单字段解析断言。`tests/chat-prompt-regression.mjs` 通过。
- 限制说明：本轮未接入真实模型做端到端生成；工具选择、提示词、参数规范化与草稿表单联动的确定性回归通过，真实模型调用需部署后另行验收。

### 1B 会话切换与并发｜通过（浏览器行为）

- 修复：按账号+会话建立有上限的内存会话快照（12 个会话）与未发送草稿（文本+最近 8 个附件）；切换时立即更新选中项与标题、清除上一会话可操作内容，命中缓存先显示消息再后台刷新，未命中显示骨架。首个请求读取 30 条，支持“加载更早消息”按 `created_at` 游标分页、按 id 去重并保持滚动锚点。读取、发送、自动标题、消息保存均绑定发起账号、会话与请求版本；发送按钮/过程指示只在目标会话仍为当前时更新。
- 浏览器断言（`scripts/check-round6-stage1.mjs`）：A→B→C 选中与标题立即变化、未命中骨架、C 先返回后 B 最后返回不污染 C 且缓存归 B；A→B→A 草稿与附件恢复、中间请求晚到不覆盖 A；缓存命中先显示正确消息；发送中切换后按钮与过程状态复位、迟到回答只写入 B 的数据；自动标题只改发起的 B、不改当前 A 标题；更早消息分页去重与顺序；换号后旧账号不会插入，清空会话域状态会清空缓存/草稿/消息/会话列表。
- 兼容性：继续使用原有 `assistant_*` 表，无新增 SQL。历史消息读取从最多 100 条改为先读 30 条再按需向上加载；已加载内容不再被前端强制截断为 12 条。服务端未部署时前端仍按原接口工作。

### 1C 酒店封面重新进入后恢复｜通过（浏览器行为）

- 修复：供应商封面只在内存缓存 30 分钟，记录来源与更新时间；首屏/日历渲染后只对“可见、已关联确认酒店 ID、缺图、非有效手动图”的行补图，按 `provider_id` 去重、60 秒失败退避、经由现有串行队列限并发；只接受与当前 `provider_id` 精确匹配的候选，单条错配候选不会覆盖。手动有效授权封面优先并跳过供应商刷新。
- 浏览器断言：同酒店十单只请求一次；上海/杭州同名酒店分别保留自己的 ID 与封面且不串图；手动图优先且不发起供应商请求、重置后仍在；缓存命中不重复请求；31 分钟后过期可重查；403 与超时回退占位且 60 秒内不重试，退避后可重试；单条错配 ID 不使用；重置后重新加载再对十单只请求一次；工作台与酒店资料库都显示刷新后的封面。
- 限制说明：不持久化供应商图片 URL 或图片文件；重新打开页面后每家有确认 ID 且可见缺图的酒店会做一次不逐单的查询。资料库与工作台仅在本次会话内存中同步，跨设备不同步。

### 1D 工作台首屏｜通过（浏览器行为，性能基准见阶段 5）

- 修复：身份、账号状态与权限检查完成并进入工作台后，先显示框架并读取“近七天酒店入住”的有界预览（账号+类型+日期过滤，limit 24）；预览单独保存，不写入 `orders`，不能打开详情、保存、查重、计算资金或导出。经营汇总和待办显示“加载中”，不显示零；完整分页快照提交后清除预览并由全量数据替换。预览失败显示局部失败与重新加载，不影响完整加载。未授权时不发预览查询；旧会话纪元与上一账号的预览不渲染。
- 浏览器断言：使用真实模拟后端行，确认预览读取成功且 `orders` 引用内容未变；预览卡片无详情入口且 `pointer-events:none`；指标显示加载中；失败有错误与重试；旧版本延迟响应不写入；其他账号的预览不渲染；无权限时预览保持为空。既有 1201 单分页、实时合并、跨日刷新、账号隔离回归继续通过。
- 未纳入：本轮没有新增轻量聚合接口，完整经营汇总仍等待既有全量分页；首屏预览仅显示近期入住与待办先览，不提供全量数字。跨日切换期间如果预览与完整加载交错，由会话纪元与 `cloudReady` 守卫；完整基准见阶段 5。

### 阶段 1 验证记录

| 验证 | 结果 | 证据 |
|---|---|---|
| `node --experimental-strip-types --test tests/*.mjs` | 通过，43/43，exit 0 | `E:\hotelmanage-round6-evidence-20261230-2346\stage1-unit-final.log` |
| `node scripts/check-round2-browser.mjs` | 通过，exit 0（含既有回归与新增 R6 1B/1C/1D 浏览器断言） | `stage1-browser-attempt5.log` |
| `node --check public/app.js public/journal.js public/hotels.js` | 通过 | 本地命令输出 |
| `git diff --check` | 通过，exit 0 | 本地命令输出 |
| 基线 | 42/42 单测通过，旧浏览器回归通过 | `baseline-unit.log`、`baseline-browser.log` |
| 性能对照 | 未测（留到阶段 5 统一基准） | — |

- 失败迭代证据保留在证据目录：`stage1-browser-attempt1.log` 至 `attempt4.log` 记录的是测试夹具/测试步骤修正（首次遗漏页面导航、标题断言未先进入 AI 页、草稿测试顺序、分页夹具顺序），最终 `attempt5.log` 通过。
- 回退：阶段 1 为独立提交，可用 `git revert` 回退；前端静态资源版本已提升（app `20261230-123`、journal/hotels `122`、journal.css `124`、ai-workbench.css `20261230-118`）。AI 路由与提示词属于 Supabase Edge Function 改动，尚未部署，需单独确认部署；前端不依赖新服务端字段，旧 Edge Function 下退化为原行为。

## 阶段 2｜AI 对话与结果展示

- 起止范围：`b1eb42d` → 阶段 2 提交（本文件所在提交；阶段 1 已有提交不重写）
- 改动文件：`public/app.js`、`public/ai-workbench.css`、`public/index.html`、`public/shared/assistant-markdown.js`（新增安全 Markdown/表格模块）、`scripts/check-round2-browser.mjs`、`scripts/check-round6-stage2.mjs`、`scripts/check-round6-stage2-visual.mjs`、`tests/round6-assistant-markdown-regression.mjs`、`tests/ai-ui-regression.mjs`，以及版本断言测试。

### 会话栏｜通过

- 会话栏新增搜索框，按账号/会话范围搜索标题、摘要和 ID；列表按北京时间分为今天、昨天和更早日期组，选中项继续高亮，新建入口保留。
- 重名标题会追加一行上下文（更新时间 + 摘要，或会话 ID），完整标题写入 `title` 属性；截断后可用悬停/辅助技术查看完整标题。手机端保留搜索和分组。
- 浏览器断言：重复标题生成两条不同上下文、搜索「杭州」只剩一条匹配、空搜索提示正确、完整标题属性存在。

### 对话区与输入｜通过

- 短会话改为从顶部自然排布，不再用 `margin-top:auto` 推向底部；会话容器增加底部内边距与滚动锚点，最后一条消息不会被输入区遮挡。
- 输入框随内容自适应高度（上限为视口约 35%），支持 Shift+Enter 换行；`compositionstart/end` 与 `isComposing` 双重守卫中文输入法选字，组合输入中的 Enter 不发送。附件可按条移除，输入草稿、附件与滚动位置继续按会话隔离。
- 浏览器断言：长文本使输入框增高；组合输入 Enter 两次都不发送，Shift+Enter 不发送，普通 Enter 只发送一次；移除一个附件后只剩另一个。

### 任务区｜部分通过

- 桌面任务区沿用右侧栏，手机改为贴底抽屉（`position:fixed; left/right/bottom:0`，完成进入动画后验证贴底）；有订单草稿时才打开，清空草稿后隐藏。订单草稿继续只生成可核对字段，不自动保存。
- 浏览器断言：390px 下任务抽屉贴底且显示草稿；1366px 下任务区为右侧非 fixed 布局；无任务时隐藏。
- 未完成项：批量修改待确认与记忆草稿仍沿用对话下方原有面板，没有全部迁移到右栏/底部抽屉。它们继续执行原有“确认后由服务端校验”流程，未改变写入能力。

### 消息排版、表格与复制导出｜通过（含安全边界）

- 新模块 `public/shared/assistant-markdown.js` 不使用模型 HTML：先转义再渲染标题、列表、引用、代码块、链接和表格；链接只接受无凭据的 http(s)，拒绝 `javascript:`、`data:`、控制字符，图片 Markdown 不自动嵌入以阻止跟踪。长回复（超过 1200 字）默认展开并支持折叠，每条消息提供复制；代码块可复制。
- Markdown 表格与结构化查询结果都使用同一安全表格组件：金额列右对齐，缺失值显示「—」，结构化订单查询增加本表合计行；宽表只在组件内部横向滚动，页面不横向溢出。
- 表格提供复制和（按 `orders.view` 权限的）CSV 导出。复制/导出时对以 `= + - @`、Tab、CR 开头的单元格加前导单引号，防止表格公式注入；导出文件名不含客资。无 `orders.view` 权限时不渲染导出按钮。
- 单元测试：恶意 HTML、危险链接、引号注入、转义竖线、对齐、缺失值、合计、宽表容器、公式前缀均通过。
- 浏览器断言：恶意 `<img>/<script>` 不进入 DOM、危险链接不可点击、Markdown 与结构化查询都呈现表格、合计行存在、复制内容正确、CSV 中 `=1+1` 转为 `'=1+1`、无权限时没有导出按钮。

### 酒店、房价与状态｜部分通过

- 酒店结果继续复用现有安全卡片：单家桌面横向图文铺满消息宽度，两家等宽，三家以上按 3 列（平板 2 列）自适应；手机单列上下排。修复了此前所有首张卡片都被拉宽的问题。测试酒店含长中英文名、标签折叠、无图占位候选，卡片图片加载失败会移除图片并保留占位。
- 房价结果继续使用现有房型卡片：区分酒店起价与指定房型，展示参考均价/晚、餐型、退改、床型与面积，缩略图固定 104×78（手机 74×66），历史消息走同一渲染器。生成视觉夹具覆盖 2 个房型方案。
- 状态：服务端 `running/done/failed/cancelled` 过程继续默认收起；新增当前会话的停止与重试按钮，停止会中止请求、显示「已停止」并保留重试，重试只发一次新请求且不重发用户消息；返回仍在进行的原会话会恢复其进度轮询。浏览器断言覆盖停止中止、重试成功、按钮显隐和消息写入同一会话。
- 部分完成/未单独验证：查询中、部分来源失败、无库存、连接失败、无权限和已停止有相应过程/空结果/警告/错误提示路径，但本轮没有为「无权限→提示」单独建立服务端 403 浏览器夹具；无库存主要沿用空结果文案。取消订单结果的固定 238px 横滑布局未单独实现。以上不写成全部通过。

### 阶段 2 验证记录

| 验证 | 结果 | 证据 |
|---|---|---|
| `node --experimental-strip-types --test tests/*.mjs` | 通过，44/44，exit 0 | `E:\hotelmanage-round6-evidence-20261230-2346\stage2-unit-final.log` |
| `node scripts/check-round2-browser.mjs`（含行为与视觉场景） | 通过，exit 0 | `stage2-browser-final8.log` |
| 截图 | 9 个合成状态 × 390/1366 = 18 张 PNG；全部状态另在 768/1920 检查无页面横向溢出 | `stage2-screens\`（short、long-document、single-hotel、two-hotels、multi-hotels、rates、wide-table、draft-confirm、error） |
| `git diff --check` | 通过，exit 0 | 本地命令输出 |
| 性能对照 | 未测（阶段 5 统一基准） | — |

- 截图与夹具均为合成酒店、合成客户、合成日期，不含真实客资、令牌或带签名图片地址；住宿图片使用占位首字（未接入真实图片）。
- 视觉验证脚本：`ROUND6_CAPTURE=1` 且设置 `ROUND6_CAPTURE_DIR` 时输出 PNG；不设置时仍执行 390/768/1366/1920 的溢出断言。复跑命令：`node scripts/check-round2-browser.mjs`（截图参数见上）。
- 回退：阶段 2 为独立提交，可用 `git revert` 回退；前端缓存版本提升至 app `20261230-127`、ai-workbench.css `20261230-121`、assistant-markdown.js `20261230-125`、journal/hotels `122`、journal.css `124`。未新增 SQL，不需要服务端迁移。

## 阶段 3｜网站多渠道查价

- 起止范围：`01a7bfa` → 阶段 3 提交（本文件所在提交）
- 改动文件：`supabase/functions/ai-accounting/travel-channels.ts`（新增渠道状态与授权披露）、`supabase/functions/ai-accounting/index.ts`、`public/app.js`、`public/journal.css`、`public/index.html`、`scripts/check-round2-browser.mjs`、`scripts/check-round6-stage3.mjs`、`scripts/check-round6-stage2-visual.mjs`、`tests/round6-travel-channels-regression.mjs`、`tests/round6-travel-comparison-regression.mjs`，以及版本断言测试。

### 渠道核验状态

| 渠道 | 本轮状态 | 依据 |
|---|---|---|
| 奢隐主渠道（RollingGo 只读适配器） | 已实现、既有生产联调记录；本轮本地未重新连接 | 仓库已有 `rollinggo-provider.ts`、`travel-provider.ts` 和只读工具；已有文档记录生产只读酒店搜索/资料/房型/标签已联调。当前任务未部署、未使用生产密钥重新调用；本地测试使用模拟与契约夹具。 |
| Trivago、Skiplagged | 仅实现状态与关闭开关，未实现适配器 | 仓库没有服务端适配器；未确认官方服务端接口/授权，前端不直接抓网页。 |
| MyTour、Flybest | 缺授权 | 需要本人授权账号与 Sabre/权益条款，保持关闭。 |
| LiteAPI、Directrate | 缺授权 | 缺少服务端密钥、沙盒/积分额度确认，未调用。 |
| 携程问道 | 缺授权 | 需要独立 HTTPS 适配与服务端授权，保持关闭。 |
| Trip Deals | 不可用 | 尚未确认有效服务端工具。 |
| Kiwi、Viator | 缺授权且范围受限 | 分别只用于明确机票、活动需求，不加入普通酒店询价。 |

- 新增服务端 `travelChannelStatuses()`，把「已配置 / 已关闭 / 缺授权 / 未实现 / 不可用」和所需条件/原因写入旅行结果。即使有人设置渠道环境开关，但没有服务端适配器，也继续按关闭处理，绝不返回样例价格。只有主渠道实际配置并拿到真实结果时才标为 `available`；未知佣金规则始终为空，不填零。
- 搜索/房型结果新增 `channel_id`、`channel_label`、`channels`；房型结果新增 `rooms` 与 `nights`，用于准确计算全程预估，不再把酒店最低价当作指定房型同条件价。

### 前台统一结果与内部比较表｜部分通过

- 房型卡片下方新增「渠道比较（内部）」：列为渠道、方案、餐食/权益、均价/晚、全程预估（晚数×间数）、取消规则、预计佣金、查询时间、是否需人工确认/非锁定结论。金额右对齐，未知佣金显示「未知（未配置规则）」，缺少价格的利率显示「—」而不是 ¥0。
- 表格下方另列其它渠道状态及原因（缺授权/未实现/不可用），默认展开，解释为什么没有对照价格；同时明确提示当前只有主渠道报价，不能宣称全网最低或节省金额。
- 表格复用安全表格组件，支持复制/按权限导出；宽表只在组件内部滚动。比较表禁止对未知渠道自动填入价格。
- 操作：支持「重新查价」按钮（启用模型时发送一条明确重查请求；未启用模型时给错误提示且不发送）与「加入比较」（本地会话内切换 aria-pressed，后续可被客户报价使用）。
- 未完成：生成客户报价、客户版白名单导出、转录单草稿属于阶段 4，当前只预留了选择状态与内部表格数据，不在本阶段写成已实现。没有真实接入任何新增外部渠道，因此没有真实跨渠道价格或差额数据可报告。

### 阶段 3 验证记录

| 验证 | 结果 | 证据 |
|---|---|---|
| `node --experimental-strip-types --test tests/*.mjs` | 通过，46/46，exit 0 | `E:\hotelmanage-round6-evidence-20261230-2346\stage3-unit-final.log` |
| `node scripts/check-round2-browser.mjs`（含 R6 3 浏览器断言与 4 视口夹具） | 通过，exit 0 | `stage3-browser-attempt3.log`（及 `stage3-browser-attempt1/2.log` 失败迭代记录） |
| 截图 | `stage3-screens\rates-390.png`、`rates-1366.png`；同一运行还输出 9 个状态在 390/1366 的截图并在 768/1920 检查无页面横向溢出 | `stage3-screens\` |
| `git diff --check` | 通过，exit 0 | 本地输出 |
| 真实外部渠道调用 | 阻塞/未验证：无新渠道密钥或授权，未部署、未付费；本轮没有把本地模拟当真实接通 | — |
| 性能对照 | 未测（阶段 5） | — |

- 测试覆盖：渠道清单唯一、未授权/未实现渠道保持 disabled、缺 key 不显示 available、未知佣金为空、全程预估算式、缺价格不显示 ¥0、内部表行数、其它渠道状态可见、重新查价在模型关闭时不发送/开启时只发一次、加入/移除比较、无上游品牌暴露。
- 回退：阶段 3 为独立提交，可用 `git revert` 回退；前端版本提升至 app `20261230-130`、journal.css `125`。服务端 Edge Function 尚未部署，需另行确认部署；未新增 SQL 或数据库表。

## 阶段 4｜业务联动与客户报价

- 起止范围：`9c3ec1f` → 阶段 4 提交（本文件所在提交）
- 改动文件：`public/app.js`、`public/index.html`、`public/ai-workbench.css`、`supabase/functions/ai-accounting/index.ts`、`scripts/check-round2-browser.mjs`、`scripts/check-round6-stage4.mjs`、`tests/round6-business-context-regression.mjs`，以及版本断言测试。

### 可见、可取消的业务上下文｜通过（前端与提示词约束）

- 新增上下文标签区：显示当前页面、选中订单（编号/版本）、日期/报表期间、订单/流水/酒店等筛选摘要和当前页可见订单数量；可一键「移除上下文」，移除后请求不携带 `business_context`，并显示已关闭状态。
- 上下文只即时从当前页面状态计算，不写入会话历史；从订单详情进入 AI 会保留该次显式选中的订单，离开 AI/业务页或切换会话会清除选中订单，避免把旧对象带入新页面/新会话。报表、流水、日历、酒店筛选分别按当前控件读取。
- 服务端把 `business_context` 单独放入提示词，并明确其只是页面/日期/筛选/选中对象提示，不是业务事实；要求模型用有权限的只读工具重新核对归属、版本、日期与金额，不得用于改单或生成流水。真正的归属/权限仍由现有 RLS、工具查询与权限校验承担；本轮没有新增独立上下文版本令牌的服务端校验接口，属于限制。
- 浏览器断言：订单中心搜索/筛选/选中订单标签显示、移除/恢复上下文、进入 AI 保留明确选中订单、切到报表后清除旧订单、报表期间、流水筛选、日历选中日期、酒店搜索均进入上下文；服务端源码回归断言确认提示词包含不可作为事实的规则。
- 六个业务场景的联动：订单详情利润、筛选结果查重、报表环比、资料库查房价、流水核对收款、日历整理明日入住，均已有对应的只读工具/筛选上下文与既有下钻入口（订单详情、报表下钻、流水关联订单等）。本轮未接入真实模型做六场景端到端回答验证；能确认的是上下文生成、工具路由/权限契约和既有下钻回归通过，不能写成线上模型已验证。

### 查价 → 方案 → 客户报价 → 订单草稿｜部分通过

- 内部比较表点击「加入比较」会保存所选方案的内部快照（酒店、房型、入离日期、间数/晚数、餐食、取消规则、内部均价、渠道与查询时间）；「生成客户报价」要求至少选中一个方案，并打开客户报价对话框。
- 报价对话框独立填写「对客总价、币种、有效期至、对客说明」；预览由独立白名单视图生成，只呈现酒店名、房型、入住/离店、间数晚数、餐食、取消政策、对客总价、有效期、对客说明和报价日期。内部成本、供应商、佣金、利润、渠道、平均价、内部 rate/channel/hotel ID 不进入客户预览、复制文案、图片绘制文本或导出文本。
- 导出：客户文案复制、PNG 客户版图片（canvas 仅绘制白名单字段，通用文件名）、UTF-8 文本文件导出均可用；文件名仅含报价日期，不含客资或内部编号。有效期已过时复制/图片/文件/草稿均返回「报价有效期已过，请重新查价并更新有效期」；需人工确认的房型不能直接转录为已确认订单草稿。
- 订单草稿：用对客总价作 `gmv`，用内部均价×晚数×间数作为内部 `cost`，酒店/房型/日期/间数/晚数/餐食/取消规则填入内部 `intent=order` 草稿；草稿 `id=null`、不调用保存接口、不出现 `data-saving=true`，仍走现有“填入表单→人工核对→手动保存”路径。网站内部录单与供应商下单/支付/发信息没有打通，也没有自动向外部预订。
- 浏览器断言：方案选择快照、弹窗打开、默认未来有效期、预览/复制/文本/图片绘制白名单、PNG/文本文件名、草稿金额与成本分离、过期拦截且不替换既有草稿、需人工确认拦截。报价对话框截图覆盖 390/1366。
- 未完成：没有用真实模型和真实订单完成「报价 → 填表 → 最终人工保存 → 刷新回读」的单条联合浏览器验收；现有既有保存回归只覆盖普通订单保存。报价前对供应商库存/价格的重新锁价依赖现有只读查询能力，本轮只验证了重新查价入口和有效期拦截，锁价/预订仍未获授权。

### 阶段 4 验证记录

| 验证 | 结果 | 证据 |
|---|---|---|
| `node --experimental-strip-types --test tests/*.mjs` | 通过，47/47，exit 0 | `E:\hotelmanage-round6-evidence-20261230-2346\stage4-unit-final.log` |
| `node scripts/check-round2-browser.mjs`（含 R6 4 上下文/报价/草稿/视觉） | 通过，exit 0 | `stage4-browser-final.log` |
| 截图 | `stage4-screens\customer-quote-390.png`、`customer-quote-1366.png`；同次运行还输出 9 个状态在 390/1366 的截图及 768/1920 溢出断言 | `stage4-screens\` |
| `git diff --check` | 通过，exit 0 | 本地输出 |
| 真实模型/真实渠道端到端 | 未测/阻塞：未配置模型调用与新增渠道授权，未部署；不把本地 mock 写成线上 | — |
| 性能对照 | 未测（阶段 5） | — |

- 回退：阶段 4 为独立提交；可用 `git revert` 回退。前端版本提升至 app `20261230-131`、ai-workbench.css `20261230-122`；服务端提示词/上下文改动属于 Edge Function，尚未部署。未新增 SQL。

## 阶段 5｜性能验收与交付

- 起止范围：`6af2e5f` → 阶段 5 提交（本文件所在提交）
- 改动文件：`public/app.js`（仅增加无敏感信息的 `performance.mark` 分段标记，不改变业务逻辑）、`public/index.html`（最终版本 20261230-132）、`scripts/benchmark-round6.mjs`（新增）、`package.json`（新增 `bench:round6`）、版本断言测试。没有新增 SQL、迁移、RLS 或生产配置。

### 基准方法与样本

- 机器/浏览器：同一台 Windows 开发机，固定 Edge headless（`chromium.launch`），桌面 1366×900、手机 390×844。
- 方法：沿用第五轮“真实点击/操作事件开始、目标可见并经过两次 `requestAnimationFrame` 结束”的测量方式；修正假北京时钟。新增脚本在页面初始化前注入确定性的内存 Supabase 替身，服务端表数据不经过外网，记录每个表/查询的调用次数；因此结果是本地前端/渲染耗时，**不是生产网络耗时**。
- 数据：每组先按相同 fixture 生成；空库 0 单、小数据 20 单、大数据 1201 单；会话为 4 条短会话、150 条长会话和带待确认订单草稿的会话。假时钟固定为北京时间 2026-12-31 23:59。
- 每个首屏组 20 个样本，每组首样本为全新页面导航（冷启动样本保留），其余为同配置重新导航；会话组 2 次不记录预热后 20 个样本。每份原始样本、请求计数全量写入 JSON。P95 使用 nearest-rank（20 样本排序后第 19 个）。
- 原始结果：`E:\hotelmanage-round6-evidence-20261230-2346\benchmark-round6-raw.json`；人类可读输出：`final-pnpm-bench-round6.log`。脚本复跑：`pnpm run bench:round6`（或 `node scripts/benchmark-round6.mjs`）；可用 `ROUND6_BENCH_SAMPLES`、`ROUND6_BENCH_DIR` 控制样本数和证据目录。

### 首屏分段结果（中位 / P95，ms；n=20）

| 配置 | 身份权限就绪 | 首屏真实近单数据 | 全量汇总就绪 | 全量校验/初始化完成 | 首样本请求次数 |
|---|---:|---:|---:|---:|---:|
| 桌面空库 | 50.9 / 63.9 | 51.3 / 64.4 | 51.3 / 64.5 | 54.4 / 67.4 | 22 |
| 桌面 20 单 | 50.2 / 62.9 | 50.9 / 63.5 | 50.9 / 63.6 | 56.8 / 69.4 | 24 |
| 桌面 1201 单 | 58.1 / 77.7 | 59.3 / 78.9 | 60.6 / 80.5 | 172.5 / 194.5 | 26 |
| 桌面 1201 单 + 80ms/查询慢网 | 58.2 / 73.2 | 144.9 / 162.9 | 647.9 / 662.9 | 762.5 / 779.8 | 26 |
| 手机空库 | 49.6 / 62.4 | 50.0 / 62.8 | 50.1 / 62.8 | 53.5 / 66.5 | 22 |
| 手机 20 单 | 49.4 / 57.3 | 50.0 / 57.9 | 50.0 / 57.9 | 55.7 / 63.5 | 24 |
| 手机 1201 单 | 56.9 / 64.7 | 58.1 / 65.9 | 59.6 / 67.2 | 173.0 / 199.5 | 26 |
| 手机 1201 单 + 80ms/查询慢网 | 57.3 / 63.6 | 147.2 / 155.8 | 650.3 / 661.0 | 764.4 / 779.5 | 26 |

- 说明：身份权限就绪包含页面脚本引导、auth/session 与 profiles/权限读取；「首屏真实近单数据」是隔离预览查询完成并渲染；「全量汇总就绪」是完整分页快照提交并渲染；「全量校验/初始化完成」包含酒店资料、质量待办、实时订阅、AI 设置与 AI 工作区初始化。空库/20 单时预览查询与完整查询样本接近，1201 单时全量校验阶段显著拉开；慢网下首屏预览先到、完整汇总等待分页查询，符合“先显示真实近单、汇总加载中”的设计。
- 对照组限制：第五轮没有本轮 `r6:` 分段标记，不能用同一脚本还原改前 AI 首屏/会话的完全相同指标；因此上表是本轮实现后的基线实测，不宣称相较改前的百分比提升。既有报表 `bench:dashboard` 与第五轮同参数记录为：旧回调中位 66.8ms（第五轮最终 73.8ms）、新回调 46.9ms（44.2ms）、单次 33.3ms（34.6ms）、订单→工作台 39.4ms（41.4ms），运行波动范围内，无本报告可确认的显著退化，详见第五轮报告与本轮日志。

### 会话切换结果（中位 / P95，ms；n=20）

| 配置 | 选中态绘制 | 目标消息可见 | 草稿可操作 | 每次切换的网络查询 |
|---|---:|---:|---:|---|
| 桌面短会话（缓存命中） | 25.5 / 26.8 | 25.8 / 26.8 | — | assistant_messages/context/pending/order_intake_drafts 各 1 次 |
| 桌面长会话 150 条（缓存命中） | 29.3 / 30.2 | 29.5 / 30.3 | — | 同上 4 次 |
| 桌面长会话 + 150ms 慢网（缓存命中） | 25.1 / 31.0 | 25.1 / 31.1 | — | 同上 4 次 |
| 桌面未缓存 + 150ms 慢网 | 22.7 / 30.5 | 161.8 / 169.5 | 161.8 / 169.5 | 同上 4 次 |
| 手机短会话（缓存命中） | 24.9 / 26.5 | 25.3 / 27.0 | — | 同上 4 次 |
| 手机长会话 150 条（缓存命中） | 28.7 / 29.6 | 29.1 / 29.9 | — | 同上 4 次 |
| 手机长会话 + 150ms 慢网（缓存命中） | 23.8 / 31.8 | 24.0 / 31.9 | — | 同上 4 次 |
| 手机未缓存 + 150ms 慢网 | 25.6 / 32.2 | 163.2 / 170.1 | 163.2 / 170.1 | 同上 4 次 |

- 目标检查：所有缓存命中组选中态 P95 均 ≤50ms、消息可见 P95 均 ≤100ms；本轮 20 样本结果通过。
- 未缓存组分别记录首次反馈（选中/骨架）、消息可读、草稿可操作；150ms 模拟网络延迟下三者中位约 23–26ms、162–171ms、162–171ms，未出现串会话。缓存命中不会减少后台复核查询（仍为 4 个表查询），但会先显示正确消息再后台校验。
- 请求次数：首屏首样本 22/24/26 次，主要增量来自 orders 完整分页的双读校验与 1201 单多页；会话每次切换固定 4 次（消息、上下文、待确认、订单草稿），预览查询与完整 orders 读取分离，详见原始 JSON。这里没有线上网络基数，不能把本地数字当作线上延迟承诺。

### 最终命令验收

| 验证 | 结果 | 证据 |
|---|---|---|
| `pnpm test`（等价运行 `npm test` 的 `node --experimental-strip-types --test tests/*.mjs`） | 通过，47/47，exit 0 | `final-pnpm-test.log` |
| `pnpm run test:browser` | 通过，exit 0；包含既有浏览器回归、R4/R5、R6 1B/1C/1D/2/3/4 及视觉场景 | `final-pnpm-test-browser.log` |
| `pnpm run test:sql` | 通过，exit 0 | `final-pnpm-test-sql.log` |
| `pnpm run test:round2` | 通过，exit 0 | `final-pnpm-test-round2.log` |
| `pnpm run test:round3` | 通过，exit 0 | `final-pnpm-test-round3.log` |
| `pnpm run bench:dashboard` | 通过，exit 0；旧回调中位 66.8ms、新回调 46.9ms、单次 33.3ms、订单→工作台 39.4ms | `final-pnpm-bench-dashboard.log` |
| `pnpm run bench:round6` | 通过，exit 0；8 个首屏组 + 8 个会话组，每组 20 样本，缓存在线目标满足 | `final-pnpm-bench-round6.log`、`benchmark-round6-raw.json` |
| `git diff --check` | 通过，exit 0 | 最终本地输出 |
| 截图 | 阶段 2/3/4 各自证据目录；最终共 18 + 18 + 20 张脱敏 PNG（含 390/1366 客户报价） | `stage2-screens\`、`stage3-screens\`、`stage4-screens\` |

- 环境说明：本机 PATH 没有 `npm` 可执行文件；使用同一 Node 运行时调用 bundled `pnpm.mjs` 执行 package.json 中对应脚本，并将 bundled Node 目录加入命令 PATH。命令结果与直接 `node scripts/...` 等价；没有安装新依赖、没有访问生产。
- 未测/阻塞：真实线上网络、真实模型、真实新增渠道、生产部署与付费调用均未执行；上述本地通过不等于线上已生效。基准使用内存 Supabase 替身，不能确认生产网络/数据库延迟。
- 待部署项：`supabase/functions/ai-accounting/chat-routing.ts`、`index.ts`、`travel-channels.ts`、`travel-provider.ts` 及旅行结果字段等服务端改动尚未推送/部署；本轮没有 SQL 迁移可部署，也没有新生产库表。前端静态资源已在分支提交，版本最终为 `20261230-132`（app），需要发布到预览/正式前另行确认。
- 最终交付范围：`792b547..阶段 5 提交`，包含阶段 1 `b1eb42d`、阶段 2 `01a7bfa`、阶段 3 `9c3ec1f`、阶段 4 `6af2e5f` 和阶段 5 提交；未 push、未部署、未操作生产、未清理未跟踪文件、未改 `ui-lab/`。

## 第六轮复审返工（R6-01 至 R6-07）

- 复审依据：`origin/main` 的 `953096b docs: 第六轮独立复审和七项返工验收`，即 `docs/round6-review.md`；本地 UTF-16 副本 `E:\hotelmanage-round6-evidence-20261230-2346\round6-review-origin-main.txt`。复审原结论为“暂不通过”，本分支按 R6-01 至 R6-07 逐项返工。
- 起止范围：`1cb57ff`（阶段 5）→ 本轮返工交付。全部代码与测试在实现提交 `b6175ed` 中；其后的提交仅补充本交付记录，最终 HEAD 以交付回复和 `git log` 为准。后续复审若继续返工，应在本节追加新提交，不覆盖以下证据。
- 返工分支：`round6-execution`。未 push、未部署、未调用真实模型或新增付费渠道、未操作生产库。
- 返工后的前端缓存版本：`app.js?v=20261230-133`、`hotels.js?v=123`、`ai-workbench.css?v=20261230-123`。`journal.js` 本轮未改，保持 `122`。
- 修改文件：`public/app.js`、`public/hotels.js`、`public/index.html`、`public/ai-workbench.css`、`scripts/check-round2-browser.mjs`、`scripts/check-round6-stage1.mjs`、`scripts/check-round6-stage4.mjs`、`scripts/check-round6-rework-critical.mjs`（新增）、`supabase/functions/ai-accounting/chat-routing.ts`、`travel-channels.ts`、`travel-provider.ts`、`rollinggo-provider.ts`、`index.ts`、`business-context.ts`（新增）、`tests/chat-routing-regression.mjs`、`tests/round6-concurrency-cover-regression.mjs`、`tests/round6-travel-channels-regression.mjs`、`tests/round6-travel-comparison-regression.mjs`、`tests/round6-business-context-regression.mjs`、`tests/round6-business-context-server-regression.mjs`（新增），以及同步缓存版本断言的 5 个既有测试。

### R6-01 清空会话并发｜通过（浏览器行为）

- 原问题：清空 A 时先删除 A 的消息，等待返回后才重新读取全局当前会话；期间切到 B 会清空 B 的消息并放弃 B 的草稿，且无法区分账号、登录纪元和具体操作。
- 修复：开始时固定用户、`sessionEpoch`、会话和操作版本；对原目标的消息、上下文、摘要执行删除，所有写请求均携带捕获的账号与会话；只更新仍属于该账号/纪元/会话且操作版本有效的界面。清空 A 后切到 B 不再清空 B 的消息、缓存或操作 B 的草稿，A→B→A 返回 A 时显示已清空结果。清空正在生成的会话会中止请求并阻止迟到回答写回；删除部分失败或草稿放弃失败时显示失败/部分失败，成功后才清空对应缓存与草稿并恢复发送按钮。在途读取和生成在写缓存前检查数据版本，清空前发出的读取不能回填旧内容。
- 新增验收：延迟写 A→B、A→B→A、清空时仍在生成（含 `AbortSignal` 已中止）、部分删除失败、草稿放弃失败、成功后按钮/状态恢复、换号后旧清空不更新新账号界面，并核对每条写请求的用户与会话、缓存及草稿归属。
- 失败证据：`rework-critical-fail2.log` 显示 `R6-01: clearing A must not clear B messages`（修复前）；修复后该断言通过。通过证据：`rework-critical-attempt13.log`、`rework-all-attempt1.log`、`rework-all-final2.log`、`rework-all-final3.log`。

### R6-02 报价币种｜通过（报价、草稿与展示边界）

- 原问题：USD 200 对客价、CNY 1200 渠道成本可直接生成 `gmv=200、cost=1200` 的草稿，没有币种或换算依据；日元与人民币还共用 `¥` 符号。
- 修复：当前单币种账本只接受 CNY；非 CNY 即使对客与成本同为外币，也在生成草稿前阻止并说明需要汇率换算/再次确认，不自动回落人民币。报价视图与表单明确校验币种，空币种显示“币种待确认”。`JPY` 使用 `JP¥`，USD 等使用独立符号。对客外币的预览、复制、文本导出和图片仍保留原币种金额，且不暴露成本、佣金、供应商或内部方案字段。纯 CNY 草稿的 `gmv` 取对客总价，`cost` 取内部均价×晚数×间数并保留两位舍入；报价转单只生成未保存草稿，保存仍由既有订单表单发起。
- 新增验收：USD/CNY、JPY/CNY、USD/USD、JPY/JPY 均不得生成草稿；纯 CNY 多间多晚得到 `gmv=10000.1、cost=4800`；JPY、USD、CNY 与空币种符号不同；外币预览/纯文本/复制/文本导出/图片均保留 USD 且不含成本或内部字段，并验证阻止后草稿仍为空。未执行汇率换算，也未新增换汇功能。
- 失败证据：`rework-critical-fail4.log` 显示 `R6-02: USD customer quote against CNY channel cost must not create a draft`（修复前）；通过证据：`rework-all-final2.log`、`rework-all-final3.log`。纯 CNY 对客价/成本、未保存草稿和版本化展示另由 `rework-critical-attempt13.log` 与完整浏览器回归覆盖。

### R6-03 报价方案与会话隔离｜通过（浏览器行为）

- 原问题：比较项放在全局 Map 且只按方案 ID 保存，打开报价默认取第一项；历史入住/旧查价方案可通过自动延长的用户有效期重新成为可转单报价，并可替换已有内存草稿。
- 修复：比较键改为账号、会话、酒店、日期、晚数/间数、成人儿童及年龄、餐食、取消、房型条件、查价时间 scope 与方案 ID 的组合；多选时显示明确的方案选择界面，不默认取第一项；报价和比较状态带账号/会话，切换会话不引用其他会话的选择。报价视图分别校验方案归属、币种、用户填写的有效期、入住日不得早于今天，以及供应商 `retrieved_at` 不得超过 24 小时；修改有效期不能让旧查价重新有效。重新查价保留 `guests`、`children`、`child_ages`、`meal_type`、`cancelable`、`room_keyword`，以 presence 判断保留 `false/0`。已有草稿时先确认替换，拒绝则保留旧草稿；确认后替换。客户报价图片按像素宽度换行，不再截断 46 字，长取消/退款条款会完整绘制。
- 新增验收：两个会话、同计划跨日期保存为两个独立选择、多选后明确选择第二项、按会话隔离的选择不打开其他会话报价、历史入住日、旧供应商查价时间、从旧消息重新打开历史方案并填价后仍被拒绝且不生成/替换草稿、已有草稿确认与拒绝、重新查价保留成人 3/儿童 1/年龄 5/`NO_MEAL`/`NON_CANCELABLE`、长取消条款图片完整输出。既有阶段 4 回归继续覆盖 `is_on_request`（库存/价格待确认）不得转单、有效期与到期阻止。
- 失败/问题证据：复审单 `R6-03` 的独立复现；返工中相关失败迭代保留在 `rework-critical-attempt1.log` 至 `rework-critical-attempt4.log` 及夹具修正记录。通过证据：`rework-critical-attempt13.log`（多选第二项、已有草稿确认、长取消条款图片）、`rework-all-final2.log`、`rework-all-final3.log`（含旧消息重新打开）。`check-round6-stage4.mjs` 的既有报价有效期、需确认库存、复制/图片/文件导出断言继续通过。

### R6-04 自然语言查重｜通过（路由单测）

- 原问题：在 `travelEnabled=true` 时，英文“帮我查一下有没有重复”加整张订单只得到旅行工具，未执行订单查重；同义句、已有草稿和禁用旅行能力的路由也不稳定。
- 修复：新增自然语言查重识别（查重/查重复/查一下…重复/有没有…重复/是否…重复/订单…重复/重复订单/重复预订/重复录入/同一订单/撞单等），并让强查询判断覆盖查重。旅行请求与草稿修改判断改用去除字段表后的指令文本；已有草稿时执行查重不暴露更新/放弃草稿工具，避免把整张订单的酒店/日期误当旅行或编辑命令。
- 新增验收：6 组前后置同义句 × `travelEnabled` true/false × 有/无活跃草稿；必须进入业务查询并暴露 `find_duplicate_orders`，不创建草稿，不暴露草稿写入或旅行工具。`tests/chat-routing-regression.mjs` 通过。
- 问题证据：复审单 `R6-04` 的复现；通过证据：`rework-unit-final2.log`（以及最终单测日志）中的 `chat-routing-regression.mjs`。未用真实模型验证，验证的是确定性路由与工具集。

### R6-05 图片失败处理｜通过（浏览器行为）

- 原问题：图片事件报错只移除节点，失败 URL 仍在 30 分钟缓存里；`ensureCovers` 会跳过该 ID；手动图过期但损坏时也会阻断供应商图降级。
- 修复：新增按 URL 的 60 秒失败退避；图片报错只使当前 URL 失效，晚到的旧图错误不能删除更新的缓存；保留资料中的手动图设置，手动图损坏时允许供应商图临时兜底。供应商图损坏会删除对应缓存并进入有界退避，重新进入/重置后允许重新尝试；封面刷新经现有队列按确认 ID 去重。酒店资料库页面会触发相关订单封面同步。
- 新增验收：同酒店十单只请求一次；手动图正常优先且保留设置；手动图 403 时临时用供应商图；供应商 403 后立即不重试、退避后可重试；晚到旧错误不删新图；重置再进入后可恢复一次请求；资料库和首页同步。`tests/round6-concurrency-cover-regression.mjs` 同步更新结构断言。
- 问题证据：复审单 `R6-05`；通过证据：`rework-all-final2.log`、`rework-all-final3.log` 的 `R6-05 rework` 与既有 R6 1C 浏览器检查。

### R6-06 多渠道与业务上下文｜部分通过，仍有阻塞

- 原问题：渠道表中除 RollingGo 外的来源一律关闭，先前只给状态名称，无法区分“缺接口/缺凭据/缺适配器/缺授权”；服务端仅把浏览器 `business_context` 放入模型输入并加提示词，没有归属、版本和权限复核。
- 已修复（服务端上下文）：新增 `business-context.ts` 的 `verifyBusinessContext`，按页面检查功能权限，限制原始对象大小与字段白名单，校验筛选条件类型；选中订单以 `id + user_id` 查询，要求版本与浏览器提示一致且订单号一致。归属不符、版本过期、权限不足、上下文取消/缺失、查询失败时返回 `accepted:false`，模型只收到 `verified_business_context`，并附“不得沿用旧对象”规则，不再接收原始浏览器对象作为事实。`index.ts` 已接入；订单/仪表盘/酒店/流水/日历等场景及权限拒绝、版本、归属、取消均有服务端单测。
- 已修复（状态披露）：渠道状态增加 `adapterImplemented`、`interfaceConfirmed`、`credentialsConfigured`、`blockers`，区分缺接口、缺凭据、缺授权与不可用；只有现有 RollingGo 只读参考价适配器为已实现；前端标题改为“渠道状态与参考价（内部）”，明确“其它渠道未接通，不构成多渠道比价”。
- 仍阻塞/未完成：没有第二个获授权的真实渠道，因此没有第二个真实价格来源，不能提供多渠道真实比价；Trivago/Skiplagged 缺已确认接口，MYTOUR 缺本人授权，LiteAPI/DirectRate 缺服务端凭据与适配器，均保持关闭。没有用样例价格填充，也没有把渠道状态表计作比价能力。**真实模型端到端、真实模型是否按六个业务场景选择工具并传递正确参数、真实旅行工具调用均未验证**；目前证据只到“服务端复核函数 + 路由/工具集 + 前端上下文与下钻单测/浏览器夹具”，不得据此宣称 R6-06 全部通过。没有新渠道可交付，也没有部署/授权动作。
- 问题证据：复审单 `R6-06`；通过证据（限已实现范围）：`tests/round6-business-context-server-regression.mjs`、`tests/round6-business-context-regression.mjs`、`tests/round6-travel-channels-regression.mjs` 与最终 48/48 单测。真实模型与第二渠道仍列为未测/阻塞。

### R6-07 会话缓存与分页｜通过（浏览器行为）

- 原问题：同会话的旧 A 响应在版本检查前写缓存，可能污染 A→B→A 的新快照；分页只按 `created_at` 排序并用严格小于，同一时间的跨页消息可能遗漏。
- 修复：首次读取按 `created_at` 与 `id` 双降序、`limit(30)`；加载更早消息使用同一稳定排序和 `range(offset, offset+29)`，按 ID 去重；读写每个会话的数据版本，旧 A 请求晚到不得写缓存。保留发送、生成、自动标题与真实数据切换的账号/纪元/会话守卫。
- 新增验收：31 条相同 `created_at` 消息按唯一 ID 翻页且集合完整；A→B→A 时旧 A 响应最后返回后再次切回 A 只看到新快照；既有阶段 1 的 A→B→C、迟到回答、草稿/附件恢复分页回归继续通过。
- 问题证据：复审单 `R6-07`；通过证据：`rework-all-final2.log`、`rework-all-final3.log` 的 `R6-07 rework` 与 R6 1B 浏览器检查。

### 返工最终验证

| 验证 | 结果 | 证据 |
|---|---|---|
| `node --experimental-strip-types --test tests/*.mjs` | 通过，48/48，零跳过，exit 0（含新增服务端上下文与六场景测试） | `rework-unit-final2.log` |
| `node scripts/check-round2-browser.mjs` | 通过，exit 0；包含全部既有 R6 1B/1C/1D/2/3/4 与 R6-01/02/03/05/07 返工浏览器断言 | `rework-all-final3.log` |
| `node --check public/app.js public/hotels.js scripts/check-round6-rework-critical.mjs` | 通过 | 本地命令输出 |
| `git diff --check` | 通过 | 最终本地命令输出 |
| SQL 复跑（`check-reconcile-sql.mjs`、`check-round2-sql.mjs`、`check-round3-audit-sql.mjs`） | 本轮无 SQL 变更；复跑结果见最终命令记录 | 本地命令输出 |

- 环境：本机 PATH 没有 `git` 与 `npm`；Git 使用 `C:\Users\Administrator\AppData\Local\Programs\MinGit\cmd\git.exe`，Node 使用 bundled runtime 直接运行测试脚本，未安装新依赖。浏览器为固定 Edge headless + 本地模拟多账号 Supabase + 假北京时间，不是生产网络或生产数据库。
- 本轮没有 SQL 迁移、没有费用支出、没有新增真实渠道、没有生产写入；所有新断言基于本地脱敏夹具。R6-06 的真实模型端到端/工具参数/第二渠道仍阻塞，需在具备真实模型和获授权渠道的环境单独验收；本分支不会把状态披露或静态单测当作多渠道比价或真实模型通过。
- 交付方式：保留在原 `round6-execution` 分支，交由 Codex 再次独立复审；不 push、不并入 preview/main、不部署。未跟踪的既有本地文件（含 `tmp/`、`ui-lab/`、预览目录等）未纳入本次提交。

## 第六轮返工复审 A～D（40df34e 之后）

- 复审依据：`origin/main` 的 `a5f91c9 docs: 记录第六轮返工复测与报价成本问题`，即 `docs/round6-recheck.md`；UTF-8 副本 `E:\hotelmanage-round6-evidence-20261230-2346\round6-recheck-origin-main.txt`。复审原结论为整轮暂不通过，报价转单仍有成本错误；A～D 为本节返工范围。
- 起止范围：`40df34e`（上一轮交付记录）→ 本轮返工。全部实现、测试和工具配置在提交 `ba7f371`（`fix: address round6 recheck items A to D`）中；其后仅补充本交付记录。分支仍为 `round6-execution`，未 push、未部署、未调用真实模型或新增付费渠道、未操作生产库。
- 本次前端缓存版本：`app.js?v=20261230-134`。本轮未改 `hotels.js`、`journal.js`、`ai-workbench.css`，分别保持 `v=123`、`v=122`、`v=20261230-123`。
- 修改文件：`public/app.js`、`public/index.html`、`scripts/check-round6-rework-critical.mjs`、`scripts/check-round6-stage4.mjs`、`supabase/functions/ai-accounting/chat-routing.ts`、`index.ts`、`rollinggo-provider.ts`、`travel-customer-pricing.ts`、`travel-provider.ts`、`tests/chat-routing-regression.mjs`、`tests/travel-customer-pricing-regression.mjs`、`tests/round6-agent-tool-loop-regression.mjs`（新增）、`tests/support/supabase-client-stub.mjs`（新增）、`tests/round6-concurrency-cover-regression.mjs` 及版本断言测试、`package.json`、`pnpm-lock.yaml`、`tsconfig.round6.json`（新增）。本轮无 SQL 迁移。

### A. 普通账号加价参考价不得成为渠道成本｜通过

- 改前失败：真实服务端变换链路用 `applyCustomerTravelRate` 将 CNY 1000 变为普通账号可见的 CNY 1070。在新增浏览器用例中，从服务端变换结果渲染真实比较按钮、进入报价、填入售价 1500 后，转单得到 `{gmv:1500, cost:1070}`，证明原实现把客户参考价错误当成渠道成本。失败日志：`recheck-A-fail-before-fix.log`，断言为 `A: the server-marked customer reference price must not become a draft cost`。
- 服务端契约：`travel-customer-pricing.ts` 新增 `travelRatePriceBasis`、`shapeTravelRateResult`；每个房型结果同时携带 `price_nature`（`channel_cost_reference` / `customer_reference`）和 `cost_basis_available`。前者只由服务端当前账号价格视图决定，后者在客户视图恒为 false；`average_price` 保持当前账号原始可见金额（普通账号仍为 1070，不反推供货价、不向无权账号传原价）。`index.ts` 的房型结果改用该序列化函数，工具价格说明明确要求 `customer_reference` 不得写入成本。
- 前端守卫：真实比较按钮保留服务端价格性质、成本依据可用性和库存/人工确认状态；转草稿前强制 `price_nature === 'channel_cost_reference'` 且 `cost_basis_available === true`。普通账号的 1070 参考价保留用于预览、复制、图片和导出，但转单显示“没有可核实的渠道成本，请由具备原价查看权限的人员核实成本后再建单”，不生成任何草稿，更不会进入保存 RPC。历史方案或缺少价格来源标记的旧消息一律 fail closed；权限变更后仍按消息生成时的视图与既有可见性规则处理，不用当前权限重新推导旧价格。
- 保留能力：有 `travel.raw_price` 权限的账号仍以渠道参考价作为可核验成本：1 间 1 晚 1000 生成 `cost=1000、gmv=1500` 的未保存草稿；2 间 3 晚生成 `cost=6000、gmv=9000`。创建草稿仍不自动保存。
- 回归：浏览器 A 用例由 Node 导入真实 `applyCustomerTravelRate` / `shapeTravelRateResult` 生成服务端结果，再通过真实比较按钮、打开报价、表单输入和 `createOrderDraftFromTravelQuote`，不是手工构造最终 plan；同时覆盖客户参考价、无来源标记历史方案、原价单间和多间多晚。`tests/travel-customer-pricing-regression.mjs` 直测价格性质与缺失字段。通过证据：`recheck-browser-final.log`（`A rework` 行）、`recheck-unit-final.log`。

### B. 方案生命周期与库存状态｜通过

- 清空 A 的选择：新增 `clearTravelQuoteStateForConversation(userId, conversationId)`，按账号+会话精确删除 `travelCompareSelection` 中 A 的条目；仅当当前报价属于 A 时清除报价并关闭弹窗。清空 A 的在途操作切到 B 并打开 B 报价后，旧清空完成只删除 A 条目，不清理 B 的条目、B 报价、B 消息/缓存或 B 的草稿；A→B→A 返回已清空 A 后，新渲染的同酒店结果按钮为未选择、旧 A 方案不以“已加入比较”状态重现，也不能生成旧方案报价。对应抽屉结构仍按账号/会话隔离。
- 库存与人工确认分开：服务端序列化保留 `is_on_request` 三态（true/false/null，缺失为 null，不再 `Boolean(...)` 成 false），并输出 `inventory_status`（当前无供应商库存字段时为 unknown）与 `inventory_remaining`（未知为 null，不填 0）。`travel-provider.ts` 提供明确库存字段契约；只有 `inventoryStatus === 'known'` 且剩余数为整数时才视为已知库存。
- 前端显示与阻止：比较表/选房卡片/方案选择器显示“库存未确认”“需人工确认状态未知”；客户报价预览、纯文本、复制、文本导出、图片均写入 `availability_note`。未知库存仍可查看和报价，但 `createOrderDraftFromTravelQuote` 在成本之后要求 `is_on_request === false`（明确非人工确认）且库存已知、剩余间数足够覆盖本单间数，否则不生成草稿。仅 `is_on_request=false` 不能代替库存确认。
- 回归：浏览器 B 组用延迟清空验证 A/B 选择分离、B 报价保留、A 旧方案不再出现；库存组验证预览、纯文本、复制、导出、图片均含“库存未确认”，并验证缺失 `is_on_request` 不被当作 false、两类未知状态均阻止草稿。`check-round6-stage4.mjs` 的原始通过路径改用显式渠道成本与明确库存夹具，继续覆盖原价报价转草稿。
- 现实限制：当前 RollingGo 房型响应不提供剩余库存数量，因此真实线上报价的库存仍为未知。按安全规则，普通账号不能自动转单；有原价权限也不能在当前真实数据下自动生成订单草稿，须先向供应商复核并获得明确库存数据。没有用 0、`false` 或虚构库存替代。只有后续真实适配器明确返回库存，或人工复核流程另行实现后，该自动转单路径才会重新可用；本轮没有伪造该能力。

### C. 查重询问不得生成新单｜通过（路由单测）

- 改前问题：复审单的「这笔是不是录过了」「帮忙核实下是否已经录入」只得到 `draft_accounting`／新增订单。后一句中的“录入”命中 `ACCOUNTING_STRONG`；即使强查询已成立，原实现仍无条件加入 `accounting`。
- 修复：扩充 `DUPLICATE_QUERY`，覆盖“这笔是不是录过了/帮忙核实下是否已经录入”等前后置询问句，并把 `accountingStrong` 在 `strongQuery` 成立时排除出本次写草稿路由。查重询问只保留业务查询工具，意图不清时可由模型追问，不默认新建。
- 回归：`tests/chat-routing-regression.mjs` 新增两组问句 × 前缀/后缀 × `travelEnabled` true/false × 有/无活跃草稿，共 16 种组合；每组必须有 `business_query` 与 `find_duplicate_orders`，不得有 `draft_accounting`、`draft_data_change`、草稿写入或旅行工具；显式“新建订单”仍只进入新增草稿并作为对照。所有用例不触发真实写入。
- 证据：复审单 `C` 的独立复现；通过证据为 `recheck-unit-final.log` 中 `chat-routing-regression.mjs` 通过。

### D. 业务联动、渠道边界与服务端类型｜本地可控模型通过；真实模型/第二渠道仍阻塞

- 真实 handler 回归：新增 `tests/round6-agent-tool-loop-regression.mjs`，在 Node 中通过模块 hook 运行真实 `supabase/functions/ai-accounting/index.ts` 的 Edge handler。只替换三个外部边界：`createClient` 为内存认证/只读 RPC 客户端、模型 HTTP 响应为确定性可控替身、RollingGo MCP HTTP 为固定房型夹具。路由、上下文权限/归属/版本校验、工具白名单、参数归一化、实际工具分发、RPC 调用、结果格式化、旅行价格变换、工具循环与工具结果回显均执行生产代码。
- 六场景实际结果（均为真实本地 handler 请求，非只测校验函数）：
  1. 订单详情利润：选中 `order-1`/v4 经校验后，模型选 `get_order_detail`，实参 `search_text=ORD-1` 到达 `ai_order_query(detail)`，结果含 `order-1/ORD-1/profit=500`，ID 可下钻。
  2. 筛选结果查重：已验证 `search=合成/type=hotel/status=confirmed` 上下文，模型选 `find_duplicate_orders`，实参到达 `ai_order_query(duplicates)`，返回确认号与明细两组疑似重复，订单为 `order-1`、`order-2`。
  3. 报表环比：模型在同一轮发出上月和本月两个 `summarize_business` 调用，两个 RPC 各自带明确日期范围；两笔真实结果都回传给模型，受控回答由结果计算为“上月 GMV 1000、本月 4000、环比 300.0%”，本月 `analysis` 保留 `topOrders`。
  4. 资料库查房价：酒店筛选上下文经校验，模型选 `get_travel_hotel_rates` 并传儿童年龄 `[5]`；实际 `RollingGo` 适配器发 `getHotelDetail`，MCP 实参见 `occupancyParam.childCount=1`、`childAges=[5]`，验证了儿童年龄类型修复与传参；普通账号结果均价 1070、`price_nature=customer_reference`、`cost_basis_available=false`、库存 unknown。
  5. 流水核对收款：已验证关键字/关联订单/日期上下文，模型选 `search_other_income`；实参到达 `ai_income_query`，结果保留 `inc-1/order-1/net=800` 的下钻关联。
  6. 日历整理明日入住：已验证 `selected_date=2027-01-02`，模型选 `summarize_business(service_date)` 且实参日期到达 RPC；返回两笔入住订单，`topOrders` 保留 `order-1`、`order-2` 供页面打开。
- 拒绝/过期上下文：同一真实 handler 再测选中订单版本过期（前端 v3、服务端 v4）与 `dashboard.view` 无权限两种请求。模型收到的 `verified_business_context` 均为 `accepted=false`（原因分别为版本不匹配、权限拒绝），上下文为空且系统规则明确不得沿用旧对象；两例均未执行任何数据 RPC、未调用工具、无数据级副作用。真实模型是否会遵守该规则仍未验证。
- 服务端类型与供应商传参：`rollinggo-provider.ts` 将嵌套对象由 `Rec` 中直接写入改为先构造 `occupancyParam: Rec`，再赋 `childAges`；同时收窄 `getHotelSearchTags` 的 unknown 响应，修复严格类型检查下的既有错误。新增 `tsconfig.round6.json` 和 `pnpm typecheck:server`（TypeScript 5.9.3 devDependency），对 `rollinggo-provider.ts` 及跟随导入模块执行 `strict + noEmit`，exit 0。Node 的 strip-types 不作为类型检查证据；类型检查单独记录于 `recheck-typecheck-provider-final.log`，MCP 儿童年龄参数另有上述 handler 运行时断言。
- 渠道边界：仍只有 RollingGo 只读参考价适配器有实现；没有第二个获授权的真实价格来源，其它渠道保持关闭且不构成多渠道比价。**真实模型端到端、真实模型工具选择/参数遵守情况、真实新增渠道调用仍未验收**；本轮通过的是可控模型替身的真实 handler 集成回归，不是把替身结果当作真实模型通过。真实客户单未用于回归。
- 证据：`recheck-agent-controlled-model.log`（六个场景与拒绝/过期上下文的完整通过行）、`recheck-unit-final.log`、`recheck-typecheck-provider-final.log`。

### 本轮最终验证

| 验证 | 结果 | 证据 |
|---|---|---|
| `node --experimental-strip-types --test tests/*.mjs` | 通过，49/49，零跳过，exit 0；含真实 handler 六场景回归 | `recheck-unit-final.log` |
| `node scripts/check-round2-browser.mjs` | 通过，exit 0；含既有 R6 与新增 A/B 浏览器组 | `recheck-browser-final.log` |
| `node node_modules/typescript/bin/tsc -p tsconfig.round6.json` | 通过，exit 0（strict/noEmit）；`pnpm typecheck:server` 等价 | `recheck-typecheck-provider-final.log`、`recheck-typecheck-provider-project.log` |
| `node --experimental-strip-types tests/round6-agent-tool-loop-regression.mjs` | 通过，六场景 + 过期/权限拒绝 | `recheck-agent-controlled-model.log` |
| SQL 复跑：`check-reconcile-sql.mjs`、`check-round2-sql.mjs`、`check-round3-audit-sql.mjs` | 全部通过，exit 0；本轮无 SQL 变更 | `recheck-check-reconcile-sql.log`、`recheck-check-round2-sql.log`、`recheck-check-round3-audit-sql.log` |
| `git diff --check` | 通过 | 最终本地输出 |
| 浏览器环境 | Edge headless + 模拟多账号 Supabase + 假北京时间；A/B 浏览器组为本地脱敏夹具 | `recheck-browser-final.log` |

- 本轮新增 TypeScript 仅作为本地类型检查 devDependency，没有生产依赖、付费调用或部署；安装和检查记录在证据目录 `typecheck-tools\`。
- 未完成/阻塞：真实模型端到端、第二真实授权渠道、真实库存数据。真实模型/渠道未接通时保持禁用；不把可控模型替身、渠道状态表或本地 SQL/浏览器结果写成真实线上通过。
- 交付：提交 `ba7f371` 后仅追加本记录，保留原分支，交 Codex 再次独立复审；未 push、未部署、未并入 preview/main。

## 第六轮第二次返工复审（recheck-2：第 2、3、4 节）

- 复审依据：`origin/main` 的 `5893037 docs: 记录第六轮第二次返工复审与独立反例`，即 `docs/round6-recheck-2.md`；副本 `E:\hotelmanage-round6-evidence-20261230-2346\round6-recheck-2-origin-main.txt`。复审原结论为暂不合并，要求优先处理第 2 节新增/查重路由互相影响、第 3 节拒绝对象仍被查询、第 4 节权限变化后旧原价方案仍可转单。
- 起止范围：`44d3f66` → 本轮返工。全部实现与测试在提交 `918f708`（`fix: resolve round6 recheck-2 routing, context and permission boundaries`）中；随后仅追加本交付记录。分支仍为 `round6-execution`，未 push、未部署、未调用真实模型、未操作生产库。
- 本次前端版本：`app.js?v=20261230-135`；`hotels.js`、`journal.js`、`ai-workbench.css` 本轮未改，继续保持 `123`、`122`、`20261230-123`。
- 修改文件：`public/app.js`、`public/index.html`、`scripts/check-round6-rework-critical.mjs`、`scripts/check-round6-stage4.mjs`、`supabase/functions/ai-accounting/chat-routing.ts`、`business-context.ts`、`business-context-guard.ts`（新增）、`index.ts`、`tests/chat-routing-regression.mjs`、`tests/round6-agent-tool-loop-regression.mjs`、`tests/round6-business-context-regression.mjs`、`tests/round6-business-context-server-regression.mjs`、`tests/travel-customer-pricing-regression.mjs` 及同步缓存版本断言的既有测试。无 SQL 变更。

### 第 2 节｜新增、查重与纯经营查询的优先级｜通过

- 改前失败：`recheck2-routing-fail-before-fix.log` 显示新增用例“这单录过吗”仍被判成可建草稿而非业务查询。复审单还记录“新增订单，GMV 见下方”只有业务查询、“新增订单，帮我算一下利润”只有业务查询，以及“这单已经录了吗”“这个录了没”仍给 `draft_accounting`。本轮先补用例、运行失败后再改实现。
- 实现不再简单叠加关键词：`chat-routing.ts` 将判定拆成 `explicitNewOrder`（显式新增）、`noWriteQuery`（查重/核对优先且明确不要录入）、`duplicateInquiry`（已录询问/重复查询）、`queryExpression`（真正的查询表达）、`financialStrong`（经营名词）和 `orderReference`（仅订单编号/确认号引用）。优先级如下：
  - 显式新增且没有“不要录入/只查重”约束：即使同时出现 GMV、利润等经营名词，也保留 `draft_accounting`；显式新增优先于“GMV 见下方”的数据指引，不再被经营名词压掉；
  - 显式新增同时带有真实查询动作（如“帮我算一下利润”）：同时保留 `accounting` 与 `business_query` 工具，由模型在新增草稿的同时查询或澄清；
  - 查重询问、“查重/核对 + 不要录入”、“新增前先查重，不要录入”等：只保留查询工具，不给 `draft_accounting`、`draft_data_change`、草稿编辑或旅行写工具；
  - 纯经营问句（如“收到客户款多少？”）不进入记账/草稿，带订单编号的修改命令仍保持 `data_change`（修复 `data-change-04` 回归）。
- 新增路由回归：覆盖“这单录过吗/这单已经录了吗/这个录了没”及已有“这笔是不是录过了/帮忙核实下是否已经录入”等问句，前缀/后缀、旅行开关两种状态、有无活跃草稿；“新增订单，GMV 见下方”和“新增订单，帮我算一下利润”的位置两态、旅行开关、有无草稿；新增前先查重不要录入；“新增订单”与直接粘贴前后的对照。断言的是实际 `toolNames` 是否包含/排除草稿、查重、数据修改、草稿编辑和旅行工具，不只检查 intent 名称。
- 真实 handler 补充验证：使用非空工具调用的可控模型，显式新增+GMV 指引实际调用 `draft_accounting` 并返回草稿；新增+利润实际调用 `draft_accounting` 与 `summarize_business`；查重或“不要录入”场景下即使模型强行要求 `draft_accounting`，也被路由拒绝，草稿为空且不执行订单查询。
- 通过证据：`recheck2-routing-fail-before-fix.log`（改前）、`recheck2-browser-final.log` 与 `recheck2-unit-final.log`（改后）；`tests/ai-workbench-eval.mjs` 41 个评测用例继续通过。

### 第 3 节｜被拒绝对象必须在服务端工具分发处拦截｜通过

- 改前失败：新增强制模型反例调用 `get_order_detail(ORD-1)`，订单当前版本为 4、传入版本为 3。`recheck2-context-fail-before-fix.log` 显示工具仍为 `completed`，随后实际执行订单/收入查询并可能返回旧对象明细。
- 实现：`business-context.ts` 在不改变模型可见事实的前提下，为被拒绝的选中订单返回服务器内部 `guard`（对象 id/订单号、拒绝原因、当前账号是否有 `orders.view`）；`index.ts` 发送给模型的 `verified_business_context` 先剥离该字段。新增 `business-context-guard.ts`，在 `executeChatTool` 前对非空工具调用做强制判定：
  - 工具参数出现被拒绝对象的准确 id/订单号即阻断；使用精确边界匹配，`ORD-1` 不会误伤 `ORD-10`；
  - 用户使用“这笔/这单/刚才选中的订单”等指代而未明确另指其他订单时，阻断该选中对象的查询、重复查询、收入查询、草稿生成、数据修改和草稿编辑工具；
  - 用户明确指定其他订单且当前账号有 `orders.view` 时允许查询该订单；无 `orders.view` 时不允许借“另一个订单号”绕过权限；
  - 未选中对象、仅页面级上下文失效的情况不安装对象 guard，保留独立的已授权查询；显式“新增订单”且不依赖旧对象的新草稿不被误拦。
- 错误结果：被拦截调用返回“当前选中的订单上下文已失效或无权使用，不能沿用该对象查询或生成草稿。请重新打开订单或重新选择后再试。”，模型收到工具错误，响应记录为失败，不执行对应 RPC，不启动写入。
- 回归：真实 handler 用非空模拟调用覆盖版本过期、订单不存在、`orders.view` 权限不足三组，断言各自没有 `ai_order_query`/`ai_income_query`、无订单明细返回；同时保留“明确改查 ORD-2”成功与“仅 dashboard.view 失效但独立查 ORD-2”成功两组对照。`round6-business-context-server-regression.mjs` 另直测 guard 精确匹配、显式其他订单、显式新单和无关聚合查询。
- 通过证据：`recheck2-agent-final.log`、`recheck2-unit-final.log`。

### 第 4 节｜权限变化后的报价方案边界｜通过

- 改前失败：合成已知库存、已知原价方案选入后移除 `travel.raw_price`，原方案仍通过 `currentTravelQuoteView`，`createOrderDraftFromTravelQuote` 仍生成 `cost=1000` 的草稿。`recheck2-permission-fail-before-fix.log` 记录“移除原价权限后选中的原价方案仍有效”。
- 实现：
  - `currentTravelQuoteView` 对 `channel_cost_reference`/`cost_basis_available=true` 的方案检查当前 `canFeature('travel.raw_price')`，撤权后立即返回“原价方案已失效”；
  - `travelQuoteCurrentCandidates` 在无原价权限时只允许 `price_nature=customer_reference` 的方案进入报价，不再提供旧原价条目；
  - `reconcileTravelQuotePermissions` 在权限更新/状态检查时移除当前账号的旧原价比较项、关闭其报价弹窗；正常授权的账号没有任何改变；
  - `createOrderDraftFromTravelQuote` 仍同时要求价格来源标记、成本依据可用、当前原价权限、已知且足够的库存、明确非人工确认；任一不满足都不生成草稿。
- 反向授权：原先选入的 `customer_reference` 方案即使后来获得 `travel.raw_price`，其 `price_nature` 与 `cost_basis_available` 不被重写，仍不能作为渠道成本；重新查价得到的新原价方案才可按当前权限使用。
- 回归：浏览器用合成已知库存排除库存拦截干扰。第一组在原价权限下选入、撤权后断言报价失效、不可再选、转草稿为空、清理后条目/弹窗消失；第二组无原价权限时选入客户参考价方案、授权后断言仍为客户参考价、不可成为成本，不生成草稿。`check-round6-stage4.mjs` 的既有原价报价/转草稿对照显式授予测试所需权限并在结束时恢复，其余既有 A/B 回归继续通过。
- 通过证据：`recheck2-browser-final.log` 中“permission boundary: revoking travel.raw_price invalidates/removes a selected raw plan; granting it never reinterprets an old customer reference as cost”，以及 `recheck2-unit-final.log`。

### 本轮最终验证

| 验证 | 结果 | 证据 |
|---|---|---|
| `node --experimental-strip-types --test tests/*.mjs` | 通过，49/49，零跳过，exit 0；含新增强制拒绝对象、路由工具调用、权限边界与上下文测试 | `recheck2-unit-final.log` |
| `node scripts/check-round2-browser.mjs` | 通过，exit 0；含撤权/授权边界、A/B 原回归、既有 R6 浏览器组 | `recheck2-browser-final.log` |
| `node --experimental-strip-types tests/round6-agent-tool-loop-regression.mjs` | 通过；六场景、真实 handler 路由工具调用、非空拒绝对象、独立订单对照 | `recheck2-agent-final.log` |
| `node node_modules/typescript/bin/tsc -p tsconfig.round6.json` | 通过，exit 0；仅覆盖 `rollinggo-provider.ts` 及跟随依赖，不等于整个 Edge Function 类型检查 | `recheck2-typecheck-final.log` |
| SQL：`check-reconcile-sql.mjs`、`check-round2-sql.mjs`、`check-round3-audit-sql.mjs` | 全部通过，exit 0；无 SQL 变更 | `recheck2-check-reconcile-sql.log`、`recheck2-check-round2-sql.log`、`recheck2-check-round3-audit-sql.log` |
| `git diff --check` | 通过 | 最终本地输出 |
| 浏览器环境 | Edge headless + 模拟多账号 Supabase + 假北京时间；无真实客户数据 | `recheck2-browser-final.log` |

- 保留状态：A/B 原通过项（来源价格与当前权限分离、清空方案隔离、未知库存与人工确认状态）继续通过；真实 RollingGo 无明确余量的限制不变，真实报价仍不能自动转订单草稿。
- 未完成/阻塞（单列）：真实模型端到端行为、第二真实授权价格来源、真实库存数据与线上网络未验收；渠道保持关闭，没有虚拟库存或以测试替身冒充真实模型。`tsconfig.round6.json` 只覆盖供应商适配器，不等同于整个 Edge Function 类型检查。
- 交付：实现提交 `918f708` 后仅追加本记录，保留原分支交 Codex 再次独立复审；未 push、未部署、未并入 preview/main。

## 第六轮第三次返工复审（recheck-3：明确拒绝录入不得生成草稿）

- 复审依据：`origin/main` 的 `68b1480 docs: 第六轮第三次返工复审与只读指令回归用例`，即 `docs/round6-recheck-3.md`；副本 `E:\hotelmanage-round6-evidence-20261230-2346\round6-recheck-3-origin-main.txt`。复审确认上次具体反例全部通过，仅剩本地阻塞项：用户明确拒绝生成草稿时，默认路径仍可返回 `text_fallback` 草稿并插入 `order_intake_drafts(status=pending)`。
- 起止范围：`78b3065` → 本轮返工。实现提交 `00ef988`（`fix: enforce read-only refusal through draft routing and persistence`），交付记录随后单独提交。分支仍为 `round6-execution`，未 push、未部署、未调用真实模型、未操作生产库。
- 本轮只改服务端聊天路由、工具循环、材料意图与测试；前端资源未改，`app.js?v=20261230-135`、`hotels.js?v=123`、`journal.js?v=122`、`ai-workbench.css?v=20261230-123` 保持原值。无 SQL 变更。
- 修改文件：`supabase/functions/ai-accounting/chat-routing.ts`、`index.ts`、`material-intent.ts`、`tests/round6-agent-tool-loop-regression.mjs`、`tests/material-draft-regression.mjs`、`tests/ai-travel-regression.mjs`。

### 改前失败证据

- `recheck3-nolwrite-fail-before-fix.log` 完整记录了 7 类指令 × 前后置 × 两种模型行为的改前失败，并覆盖已有草稿与附件：
  - 「不要生成草稿」「先不要录入」在模型不调用工具时仍返回草稿、插入 `order_intake_drafts(status=pending)`，且 `draft_accounting` 仍在可选工具中；
  - 「只核对，先不要录入」虽未直接建单，但工具列表仍包含 `draft_accounting`；模型提出该工具时实际插入草稿；
  - 「新增订单前先查重」未等待查重即生成草稿；前置和后置均复现；
  - 已有草稿时，「新增订单前先查重」被模型强行调用 `draft_accounting` 后改写了原 pending 草稿；
  - 附件与「不要生成草稿」同发时，材料自动兜底仍生成草稿并插入 pending；
  - 「新增前先查重，不要录入」「这单录过吗」当时已正确拦截；「新增订单，GMV 见下方」作为允许对照仍正常生成，证明不是关闭全部草稿。
- 测试客户端已按复审要求补充 `insert/update` 替身：记录表名、操作、payload/status，并为 `order_intake_drafts` 返回虚拟 id、支持读取既有 pending 草稿；不再因只读替身缺少 insert 而掩盖写入。改前日志能看到对草稿表的真实写入意图。

### 修复：读取决策在四层均生效

1. **工具选择（chat-routing）**
   - `ChatRoute` 新增 `writeBlocked`；显式拒绝（`NO_WRITE_QUERY`）、先决查重（`PRECONDITION_CHECK`）和未伴随明确新增的查重询问均进入只读决策。
   - `PRECONDITION_CHECK` 识别「新增订单前先查重」等“先决条件”与“立即新增”的差异；此类指令不设置 `explicitNewAllowed`，不会立刻生成或暴露草稿。
   - `writeBlocked` 时 `orderIntake=false`、`draftIntakeAmbiguous=false`、`activeDraftAssignment/Supplement=false`，不暴露 `draft_accounting`、`draft_data_change`、`update_active_draft`、`discard_active_draft` 或 `get_active_draft`。
   - 最终对选中的工具做兜底清理，并删除 `accounting`、`data_change`、`draft_edit` 意图；没有其他意图时仅补入只读查询工具，不进入 `fallbackAll` 全工具开放。
   - 「新增订单，GMV 见下方」等明确新增仍保留 `draft_accounting`；「新增订单，帮我算一下利润」仍同时保留建单与查询。
2. **工具执行（index）**
   - 工具循环在分发前检查 `route.writeBlocked && DRAFT_WRITE_TOOL_NAMES.includes(toolName)`，即使模型仍提出写入工具也返回错误、记录失败，不调用 `executeChatTool`。
   - `executeChatTool` 自身也接收 `writeBlocked` 并拒绝草稿写入工具，形成第二道执行层防线。
   - 被拒绝上下文的对象 guard 继续独立生效，不复用或削弱。
3. **自动生成（文本与附件兜底）**
   - 模型未调用工具时，文本兜底明确要求 `!route.writeBlocked`，因此「不要生成草稿」「先不要录入」「新增订单前先查重」不再由 `orderIntake` 自动补草稿。
   - 材料自动兜底改为 `forceMaterialDraft && !route.writeBlocked`；`material-intent.ts` 的只读识别新增「不要生成草稿」「只核对」「先不要录入」「新增订单前先查重」等表达，即使附件已上传、材料中可解析出订单，也不再自动生成。
   - 模型返回无工具纯文本“收到，暂不生成草稿”时，保持该回答，不触发两种 fallback。
4. **草稿持久化**
   - 所有 `saveActiveOrderDraft` 路径均受 `route.writeBlocked` 保护，包括文本兜底、工具返回草稿和最终草稿持久化；工具返回的 `draft`/`draft_discarded` 在只读决策下被忽略，最终返回前也清空草稿状态。
   - 测试替身捕获到的写入目标只有 `order_intake_drafts`；拒绝场景未出现 insert/update，未执行正式订单或资金流水写入 RPC。

### 改后回归

- 真实 handler 表测：7 类指令（不要生成草稿、先不要录入、只核对先不要录入、新增订单前先查重、新增前先查重不要录入、这单录过吗、新增订单 GMV 见下方）× 前缀/后缀 × 模型不调用工具/模型提出 `draft_accounting`，共 28 组。拒绝组均断言：
  - 响应无 `draft`；
  - `order_intake_drafts` 无 insert/update；
  - 模型请求工具集不含 `draft_accounting`，只保留只读查询范围；
  - 模型强行调用时记录为失败；无工具时不凭空产生调用；无订单/流水写入 RPC。
- 允许对照：明确新增+GMV 指引两种模型路径都生成并插入 `status=pending` 的草稿；无工具时走 `text_fallback`，有工具时实际调用 `draft_accounting`。
- 已有草稿对照：拒绝前置查重时，原 pending 草稿的 id、status、payload 字节等价保留，不被替换；正常「酒店改成新酒店」的活跃草稿补充仍成功执行 `update_active_draft` 并持久化，确认没有误伤正常更新流程。
- 附件拒绝对照：文本「不要生成草稿」与材料同发，模型不调用工具、材料自动兜底夹具可返回订单时，仍无草稿、无 insert/update。
- 通过证据：`recheck3-agent-final.log`、`recheck3-unit-final.log`、`recheck3-browser-final.log`。

### 本轮最终验证

| 验证 | 结果 | 证据 |
|---|---|---|
| `node --experimental-strip-types --test tests/*.mjs` | 通过，49/49，零跳过，exit 0 | `recheck3-unit-final.log` |
| `node scripts/check-round2-browser.mjs` | 通过，exit 0；既有 A/B、权限边界、R6 浏览器组保持通过 | `recheck3-browser-final.log` |
| `node --experimental-strip-types tests/round6-agent-tool-loop-regression.mjs` | 通过；含 28 组只读表测、已有草稿、正常补充对照、附件拒绝、六场景和拒绝对象回归 | `recheck3-agent-final.log` |
| `node node_modules/typescript/bin/tsc -p tsconfig.round6.json` | 通过，exit 0；仅覆盖供应商适配器范围，非整个 Edge Function 类型检查 | `recheck3-typecheck-final.log` |
| SQL 复跑三脚本 | 全部通过，exit 0；无 SQL 变更 | `recheck3-check-reconcile-sql.log`、`recheck3-check-round2-sql.log`、`recheck3-check-round3-audit-sql.log` |
| `git diff --check` | 通过 | 最终本地输出 |

- 保留状态：上次 A、B、第 2 节、第 3 节、第 4 节所有具体反例和对照继续通过；正常新增、明确补充草稿、直接粘贴单据流程保留。
- 外部限制单列：真实模型端到端、第二真实授权渠道、真实库存数据和线上网络未验收；RollingGo 当前无明确库存余量时仍不能自动转订单草稿。与本次本地代码阻塞项分开记录，未伪造库存或渠道。
- 交付：实现提交 `00ef988` 后仅追加本记录，保留原分支交 Codex 再次独立复审；未 push、未部署、未并入 preview/main。

## 第六轮第四次返工复审（recheck-4：统一只读判断）

- 复审依据：`origin/main` 的 `262ac95 docs: 第六轮第四次返工复审与只读规则一致性检查`，即 `docs/round6-recheck-4.md`；副本 `E:\hotelmanage-round6-evidence-20261230-2346\round6-recheck-4-origin-main.txt`。复审确认上次指定用例通过，但材料识别持有更完整的只读表达而普通聊天使用另一套规则，导致 11 条既有表达仍能触发草稿。
- 起止范围：`900c2fc` → 本轮返工。实现提交 `c3b0368`（`fix: unify read-only intent across chat and material drafting`），交付记录随后单独提交。分支仍为 `round6-execution`，未 push、未部署、未调用真实模型、未操作生产库。
- 本轮只改服务端只读规则与测试；前端资源、路由工具名、持久化入口未新增版本，保持 `app.js?v=20261230-135`、`hotels.js?v=123`、`journal.js?v=122`、`ai-workbench.css?v=20261230-123`。无 SQL 变更。
- 修改/新增文件：`supabase/functions/ai-accounting/order-directive.ts`（新增，统一剥离订单字段）、`read-only-intent.ts`（新增，唯一只读规则与决策）、`chat-routing.ts`、`material-intent.ts`、`business-context-guard.ts`、`tests/round6-agent-tool-loop-regression.mjs`、`tests/material-draft-regression.mjs`。

### 改前失败证据

- `recheck4-readonly-fail-before-fix.log` 记录了扩展后的固定表失败，包含复审列出的 11 条表达在四种条件（前后置 × 无工具/模型强求 `draft_accounting`）下全部生成草稿并写入 `order_intake_drafts(status=pending)`：
  - 只读与分析：`只读`、`仅分析`、`只分析`、`只做分析`；
  - 不生成草稿：`不生成草稿`；
  - 不保存：`暂不保存`、`先不保存`、`不用保存`、`不要保存`；
  - 只识别：`仅识别`、`只识别`。
- 改前同一日志还复现：附件文本为同一单据、正文仅“只读”时，普通路径虽不自动生成但仍暴露建单工具；模型主动提出建单会写入；传入 `material_action=order_draft` 时，无工具调用也可生成草稿。已有 pending 草稿时，“只读 + 酒店改成新酒店”配合模型提出 `update_active_draft` 仍发生更新。
- 改前两份规则来源：`material-intent.ts` 的 `READ_ONLY_REQUEST_PATTERN` 覆盖 27 条固定表达但只决定“是否强制材料建单”，且显式材料动作先返回；`chat-routing.ts` 另维护 `NO_WRITE_QUERY`/`PRECONDITION_CHECK`/`DUPLICATE_QUERY`，漏掉 11 条表达，`index.ts` 的四层守卫只能依赖这份不完整的 `writeBlocked`。

### 修复：唯一规则、唯一字段剥离、唯一决定

1. **统一字段剥离**（`order-directive.ts`）
   - 将结构化订单字段表及 `splitOrderFieldSheet` 从聊天路由移出并由普通聊天、材料识别共同使用；`orderDirectiveText` 先去除完整订单字段行，再只对剩余用户指令分类。
   - 字段表补入“备注/订单备注”，因此酒店名、金额、备注里的“只读/仅分析/不保存”等值不会被当作指令；附件正文也不传入只读分类器。
2. **唯一只读规则**（`read-only-intent.ts`）
   - 将原 `material-intent.ts` 的 27 条固定表达、原聊天路由的通用拒绝表达、先决查重表达、查重表达和显式新增表达集中到共享模块；`EXPLICIT_NEW_ORDER` 与 `DUPLICATE_QUERY` 也移到该模块，其他模块不得再保留同名规则。
   - `resolveReadOnlyIntent(rawText)` 先剥离订单字段，再返回 `explicitRefusal`、`preconditionCheck`、`explicitNewOrder`、`explicitNewAllowed`、`duplicateInquiry` 与最终 `writeBlocked`；`writeBlocked = 明确拒绝 || 先决查重 || (查重询问 && 非明确允许新增)`。
   - `chat-routing.ts` 改为只调用 `resolveReadOnlyIntent(text)`，删除本地只读/查重/先决/显式新增正则；`material-intent.ts` 删除本地 `READ_ONLY_REQUEST_PATTERN`，改为同一函数；`business-context-guard.ts` 的显式新增也改用共享定义。
3. **快捷动作、已有草稿与四层守卫共用同一决定**
   - `isMaterialOrderDraftRequest` 先执行共享只读决定，拒绝为真时 `material_action=order_draft` 也不能强制生成；只有未拒绝时才由明确动作或订单草稿措辞触发。
   - `index.ts` 原有路由工具选择、`executeChatTool` 分发、文本/材料自动兜底、草稿持久化四层守卫不需要第二套判断，全部读取共享结果产生的 `route.writeBlocked`。
   - 查重询问、只读拒绝、先决查重不暴露建单/修改/草稿编辑工具；模型强行提出写入工具时在分发层失败；无工具路径不再走 `text_fallback` 或材料 fallback；不产生 `order_intake_drafts` insert/update。

### 改后固定表回归

- 固定表独立硬编码 27 条历史只读表达（不从实现正则生成），另保留「只核对，先不要录入」「新增订单前先查重」「新增前先查重，不要录入」「这单录过吗」四个复合/先决用例。
- 主表：27 条固定表达 + 4 个复合/先决用例（均要求拒绝）与「新增订单，GMV 见下方」、直接粘贴完整单据两个允许对照，分别覆盖前缀/后缀 × 模型无工具/模型强求 `draft_accounting`，共 33 行 × 4 条件。拒绝组断言无草稿、无草稿表写入、无建单工具、无订单/流水写入 RPC；允许组仍生成并插入 pending 草稿。
- 附件路径：27 条固定表达 × 正文普通发送/`material_action=order_draft` × 模型无工具/强求建单，共 108 组；正文仅只读指令、附件文本为同一订单时均无草稿、无草稿写入，也不暴露建单工具；另增“请根据已上传的订单材料生成订单草稿 + order_draft”的允许对照，仍能生成并写入 pending。
- 已有草稿路径：27 条固定表达分别与「酒店改成新酒店」同发并让模型提出 `update_active_draft`，断言原 pending 草稿 id、status、payload 字节等价保留，无 update/insert，工具调用失败；既有不依赖读只读的“新建前查重”拒绝和正常“酒店改成新酒店”补充对照继续通过。
- 字段值隔离：`tests/material-draft-regression.mjs` 验证同一完整单据的酒店名/备注含“只读，仅分析”时，明确“请生成订单草稿”的材料请求仍可建单；只有字段表外真实指令为“只读”时才拒绝。
- 通过证据：`recheck4-agent-final.log`、`recheck4-unit-final.log`、`recheck4-browser-final.log`。

### 本轮最终验证

| 验证 | 结果 | 证据 |
|---|---|---|
| `node --experimental-strip-types --test tests/*.mjs` | 通过，49/49，零跳过，exit 0 | `recheck4-unit-final.log` |
| `node --experimental-strip-types tests/round6-agent-tool-loop-regression.mjs` | 通过；27 条固定表、主表 132 组、附件 108 组、已有草稿 27 组与全部允许对照 | `recheck4-agent-final.log` |
| `node scripts/check-round2-browser.mjs` | 通过，exit 0；既有 A/B、权限边界和 R6 浏览器组保持通过 | `recheck4-browser-final.log` |
| `node node_modules/typescript/bin/tsc -p tsconfig.round6.json` | 通过，exit 0；仅覆盖供应商适配器范围，非整个 Edge Function 类型检查 | `recheck4-typecheck-final.log` |
| SQL 复跑三脚本 | 全部通过，exit 0；无 SQL 变更 | `recheck4-check-reconcile-sql.log`、`recheck4-check-round2-sql.log`、`recheck4-check-round3-audit-sql.log` |
| `git diff --check` | 通过 | 最终本地输出 |

- 保留状态：A/B、第 2 节意图优先级、第 3 节拒绝对象、第 4 节权限边界、正常新增/补充/材料建单继续通过。
- 外部限制单列：真实模型端到端、第二真实授权价格来源、真实库存和线上网络仍未验收；RollingGo 无明确余量时实时报价仍不能自动转订单草稿。本次只修复本地只读规则一致性。
- 交付：实现提交 `c3b0368` 后仅追加本记录，保留原分支交 Codex 再次独立复审；未 push、未部署、未并入 preview/main。

## 第六轮第五次返工复审（recheck-5：空字段跨行解析）

- 复审依据：`origin/main` 的 `aa8bcbf docs: 第六轮第五次复审与空字段跨行解析验证`，即 `docs/round6-recheck-5.md`；副本 `E:\hotelmanage-round6-evidence-20261230-2346\round6-recheck-5-origin-main.txt`。复审确认上一轮 324 组只读测试通过，仅剩订单空字段跨行解析问题。
- 起止范围：`3627eb6` → 本轮返工。实现提交 `c032877`（`fix: keep empty order fields from consuming the next instruction`），交付记录随后单独提交。分支为 `round6-execution`；未 push、未部署、未调用真实模型、未操作生产库。
- 本轮严格遵守“只修复该问题、不扩大重构范围”：业务代码只改 `supabase/functions/ai-accounting/order-directive.ts` 中的一行字段行正则，没有新增关键词、共享规则或持久化分支。前端资源未改，版本保持 `app.js?v=20261230-135`、`hotels.js?v=123`、`journal.js?v=122`、`ai-workbench.css?v=20261230-123`；无 SQL 变更。
- 修改/新增测试：`tests/round6-agent-tool-loop-regression.mjs`、`tests/order-directive-regression.mjs`（新增）。新增测试文件使 Node 测试组从 49 增至 50。

### 改前失败证据

- 旧正则：`/^[ \t]*(?:\d+[.、)]\s*|[-*•]\s*)?([^:\n]{1,42}?)\s*:\s*(.*)$/gm`。冒号后的 `\s*` 可以吞掉换行，下一行指令被当作该空字段的值；在进入共享只读判断前整行就被移除。
- `recheck5-order-directive-fail-before-fix.log`：直接解析回归失败，空字段后的“只读/新增订单”被错误变成字段值。
- `recheck5-empty-field-fail-before-fix.log`：真实 handler 预置对照失败，包括复审指出的“备注：”空字段后接 27 条只读表达、LF/CRLF、模型无工具/主动提出 `draft_accounting` 的 108 组；模型无工具时仍返回文本兜底草稿，提出建单时仍写入 pending。扩展的中文/英文冒号和其他空字段也失败。
- 原最小差异保留在测试与文档中：`备注：` 后接指令与 `备注：不要生成草稿` 作为字段值必须得到不同结果；后者是数据，不是用户命令。

### 修复与回归

- 精确采用复审单提供的一行正则：

  ```ts
  const STRUCTURED_ORDER_LINE = /^[ \t]*(?:\d+[.、)][ \t]*|[-*•][ \t]*)?([^:\r\n]{1,42}?)[ \t]*:[ \t]*(.*)$/gm;
  ```

  字段标签不再允许换行，字段边界、标签/值的分隔空白只允许空格或制表符。空字段在该行结束，下一行指令重新进入共享只读判断；不对备注值或其他字段值做命令识别。

- 直接解析回归（`tests/order-directive-regression.mjs`）：覆盖“备注、入住人、供应商、订单备注”四类空字段 × 中文/英文冒号 × LF/CRLF；断言空字段值为空、下一行指令未被吞、字段值不含指令；并验证 `备注：不要生成草稿` 保持字段值、不进入指令文本，而空字段后的真实“不要生成草稿/新增订单”会保留。
- 真实 handler 回归：
  - 27 条历史只读表达分别置于空“备注：”之后，`备注：` 冒号后为空，下一行为指令；覆盖 LF/CRLF × 模型无工具/提出 `draft_accounting`，共 108 组，全部不返回草稿、不插入/更新 `order_intake_drafts`、不暴露建单工具。
  - 补充中文/英文冒号和其他空字段（备注、入住人、供应商、订单备注）组合，使用“只读/仅核对/这单录过吗”代表指令 × LF/CRLF × 两种模型行为，全部只读。
  - 保留 `备注：不要生成草稿` 为字段值的直接粘贴对照：仍按正常新增订单处理并生成 pending 草稿，不把备注文字当指令。
  - 空字段后的明确“新增订单，GMV 见下方”、无指令的纯单据粘贴均继续生成 pending 草稿；空字段后“酒店改成新酒店”的已有待确认草稿补充继续执行 `update_active_draft` 并持久化。
  - 上一轮 27 条固定表（普通/附件/快捷材料动作/已有草稿，共 324 组）和全部既有允许对照继续通过。
- 通过证据：`recheck5-order-directive-fail-before-fix.log`、`recheck5-empty-field-fail-before-fix.log`（改前）、`recheck5-unit-final.log`、`recheck5-agent-final.log`、`recheck5-browser-final.log`（改后）。

### 本轮最终验证

| 验证 | 结果 | 证据 |
|---|---|---|
| `node --experimental-strip-types --test tests/*.mjs` | 通过，50/50，零跳过，exit 0 | `recheck5-unit-final.log` |
| `node --experimental-strip-types tests/round6-agent-tool-loop-regression.mjs` | 通过，exit 0；含空字段 108 组、扩展空字段与正常/已有草稿对照、上一轮 324 组只读及既有场景 | `recheck5-agent-final.log` |
| `node scripts/check-round2-browser.mjs` | 通过，exit 0；既有 A/B、权限边界和 R6 浏览器组保持通过 | `recheck5-browser-final.log` |
| `node node_modules/typescript/bin/tsc -p tsconfig.round6.json` | 通过，exit 0；仅覆盖供应商适配器及依赖，非整个 Edge Function 类型检查 | `recheck5-typecheck-final.log` |
| SQL 复跑三脚本 | 全部通过，exit 0；无 SQL 变更 | `recheck5-check-reconcile-sql.log`、`recheck5-check-round2-sql.log`、`recheck5-check-round3-audit-sql.log` |
| `git diff --check` | 通过 | 最终本地输出 |

- 保留状态：A/B、第 2 节路由优先级、第 3 节拒绝对象、第 4 节权限边界、第 5 节只读规则与正常建单/补充/材料流程继续通过。
- 验证边界：以上均为本地模拟数据库、模拟模型和脱敏单据结果；真实模型、真实第二授权渠道、真实库存和生产网络仍未验收，RollingGo 无明确库存余量时实时报价仍不能自动转订单草稿。
- 交付：实现提交 `c032877` 后仅追加本记录，保留原分支交 Codex 最终复审；未 push、未部署、未并入 preview/main。
