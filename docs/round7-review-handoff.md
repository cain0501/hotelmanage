# 第七轮旅行渠道整合 · GPT 审核交接单

更新时间：2026-12-31（Asia/Shanghai）

## 0. 审核入口

- 仓库：`E:\hotelmanage`
- 分支：`round7-channels`
- 基线（main）：`5b9f044 test: support CRLF checkouts in frontend and reconciliation checks`
- 实现提交：`244cd06 feat: integrate Muse travel channels and admin manager`
- 文档提交：`d803c96 docs: add round7 travel channel deployment and verification notes`
- 本交接单是后续 docs-only 提交；**代码审核基线为 `d803c96`**，审核分支时 Code 部分与 `5b9f044..d803c96` 完全一致。
- **本地分支尚未 push，也没有部署。** 如果 GPT 无法读取这台机器的仓库，请先授权 push，或使用另行导出的 patch；作者没有擅自推送。

建议给 GPT 的审核指令：

> 请独立审核 `round7-channels` 分支的第七轮旅行渠道整合。不要先接受作者结论，请直接阅读 `5b9f044..d803c96` 的 diff、迁移、Edge Functions、AI 工具接线和测试；重点找真正的安全、价格口径、只读边界、路由/权限、迁移和兼容性问题。区分“已通过本地测试”与“因缺少生产环境/密钥尚未真实验证”的项。只报告可复现的问题或具体风险，不要因为设计取舍本身要求大重构。

## 1. 任务目标

用户已将 Muse 技能包中的 11 个旅行渠道授权/配置到 Supabase Secrets，要求把 Muse 实际在用的查价能力整合进奢隐，而不是只展示状态：

- 服务端只读适配器
- 管理员渠道管理、启停、默认参与比价、真实连接测试
- 有官方申请/配置入口、剩余额度、授权到期、最近查询时间、响应速度
- 让 AI 普通对话可以使用这些渠道，但不要把一堆未连接渠道反复塞进回答
- 保留既有 RollingGo 能力、密钥只在服务端、只读查价不自动预订/支付、未接通渠道不伪造价格

## 2. 交付摘要

### 2.1 渠道实现

- 主渠道：道旅 RollingGo（保留原有只读适配器，并接入统一对比）
- 免 Key：Trivago、Skiplagged（酒店 + 机票）、SVAMI/MyTour（仅酒店身份解析）、Kiwi、Viator
- API Key：LiteAPI/Nuitée、Directrate
- Token：携程问道
- OAuth：FlyBest（OAuth 2.1 + PKCE）
- 暂停：Trip Deals（真实握手成功，但 live `tools/list` 为空，未实现报价适配器）

所有渠道在管理员页面都可看到真实状态。只有 10 个渠道有实际报价/身份适配器；Trip Deals 仅有真实探测。

### 2.2 主要代码

| 文件 | 作用 |
|---|---|
| `supabase/functions/ai-accounting/travel-channels.ts` | 11 渠道目录、能力、认证、Secret 名、状态、阻塞原因、默认比价属性 |
| `.../travel-channel-probe.ts` | 管理员触发的实时连接检查：MCP 握手/工具列表、Directrate 免费 usage、携程问道最小只读查询、Trip Deals 重新检测、错误脱敏与禁止重定向 |
| `.../travel-adapter-common.ts` | 统一结果类型、MCP 结果解析、金额/日期/名称匹配辅助、只读失败结果 |
| `.../travel-keyless-providers.ts` | Trivago、Skiplagged 酒店/机票、Kiwi、Viator、MyTour 适配器 |
| `.../travel-keyed-providers.ts` | LiteAPI、Directrate、携程问道、FlyBest 适配器 |
| `.../travel-comparison.ts` | 渠道选择、并发查询、条件分组、客户视图、结果裁剪、最近查询遥测 |
| `.../travel-channel-settings.ts` | 管理员偏好与状态合并、校验、测试/实际查询遥测、SQL 写入辅助 |
| `.../travel-channel-oauth.ts` | OAuth/PKCE、动态注册、授权 URL、服务端换码/刷新 |
| `.../travel-channel-token-store.ts` | 仅服务端使用的 OAuth 令牌表读写与刷新 |
| `supabase/functions/admin-travel-channels/index.ts` | 管理员专用 API：list/save/test/auth_start/auth_disconnect |
| `supabase/functions/travel-channel-oauth/index.ts` | FlyBest OAuth 回调（公开函数，依赖一次性 state + PKCE） |
| `supabase/migrations/20261231100000_travel_channel_management.sql` | 管理员设置表、查询遥测字段、服务端 OAuth 状态/令牌表及 RLS |
| `supabase/functions/ai-accounting/index.ts` | 新增 AI 工具、提示词、运行时渠道选路、遥测接线 |
| `supabase/functions/ai-accounting/chat-routing.ts` | 酒店/机票/活动只读工具路由 |
| `public/travel-channels.js` | 管理员渠道页、Secret 名称说明、OAuth 授权、渠道设置保存、多源结果卡片渲染 |
| `public/travel-channels.css` | 管理员页和多源卡片样式（桌面/移动端） |
| `public/index.html` | 设置 → AI 渠道管理面板与 Secret 说明弹窗；加载新资源并更新缓存版本 |
| `public/app.js` | 旧单渠道卡片文案不再声称其它渠道“未接通”；版本号更新 |

### 2.3 数据与权限表

- `travel_channel_settings`：管理员偏好、最近测试/实际查询、延迟、额度、授权到期等元数据；**无任何 API Key 列**。
- `travel_channel_oauth_tokens`：FlyBest 的访问/刷新令牌。RLS 开启、没有客户端策略、对 `anon`/`authenticated` 撤销权限，仅 service role 能读写。
- `travel_channel_oauth_states`：一次性 OAuth state 与 PKCE verifier，15 分钟过期；同样仅服务端可读。
- `admin_audit_logs` 记录设置修改、连接测试、OAuth 开始/解除/完成（由既有审计表承载）。

### 2.4 AI 新工具

- `compare_travel_hotels`
- `search_travel_flights`
- `search_travel_activities`

普通 AI 对话不再把所有渠道状态表附加到每个旅行结果；只返回本次选中/点名的渠道行。用户点名渠道时只查询点名渠道，仍保留“查不到/缺输入/暂停”的行。

## 3. 关键行为约定

1. **只读**：不调用锁价、预订、占位、支付、取消、反馈、礼品码、写订单或写入财务的操作；各适配器仅使用明确列出的只读工具。
2. **密钥只在服务端**：配置的 API Key/Token 从 Edge Function Secrets 读取；FlyBest OAuth 令牌只存服务端专用表。浏览器、工具返回、审计 details、错误消息中不留值；Secret 名只在管理员页显示。
3. **管理员边界**：`admin-travel-channels` 使用请求 Bearer 校验用户，再在 `profiles` 检查 `role='admin' AND account_status='approved'`，之后才用 service role 读取/写入设置或令牌。普通用户和只有 `settings.manage` 权限的非管理员不可调用。
4. **配置不能让不可用渠道变可用**：缺密钥、未授权、服务暂停、环境关闭的渠道，在 UI 和服务端校验中都不能启用。
5. **默认参与**：可用渠道在无数据库偏好行时默认参与；管理员可停用或取消默认。Directrate 只有在带酒店集团/代码上下文时才进入默认酒店对比，否则不显示一行长期缺输入的噪声行；用户显式点名 Directrate 时仍会得到“缺输入”行。
6. **比较规则**：只有 `findComparableOfferGroups` 认为房型名、床型、餐食、取消、税费口径、币种完全一致且至少两个渠道的报价才进入 `comparable_groups`。不进行模糊房型/跨语言匹配；其它报价不能宣称“最低/节省”。
7. **价格口径披露**：
   - RollingGo：券前只读参考价，不锁价；库存未确认。
   - Trivago：广告商公开价，房型/税费/取消条款可能不完整；不自动把未含税当含税。
   - Skiplagged：近似换算公开价；酒店按英文城市检索前 100 家匹配，详情接口数字 ID 转换已验证。
   - LiteAPI：含佣报价按“总价 − 佣金”估算净价；沙盒单独标识；儿童需要年龄。
   - Directrate：积分房；集团/代码需明确；`usage` 免费读取，`award` 可能扣 credits。
   - 携程问道：自然语言摘要，不拆成结构化价格或可比报价。
   - FlyBest：只查权益价，不在该处下单；OAuth 授权后首次真实返回结构需复核。
8. **对客视图**：没有 `travel.raw_price` 权限的账号继续使用现有 7% 对客加价边界；隐藏内部积分/佣金推导/携程问道原文，不返回预订 URL。管理员旁路现有 feature gate，因此管理员可看原始视图。
9. **普通展示不暴露上游渠道品牌**：渠道在普通结果中使用中性名称（如“公开住宿价渠道一”），管理员页面使用真实服务名。此决定继承第六轮的用户展示约束。
10. **全局关闭开关**：`TRAVEL_SEARCH_ENABLED=false` 现在是全部旅行渠道的总关闭；每个 `TRAVEL_CHANNEL_<ID>_ENABLED=false` 也可单独关闭。

## 4. 请 GPT 重点审核的事项

### P0：安全与只读边界

- [ ] `admin-travel-channels` 是否在 service role 数据访问前真正校验“已批准管理员”，是否可能被非管理员、只有 `settings.manage` 的用户、已停用管理员调用。
- [ ] `travel-channel-oauth` 是公开回调，是否只依赖一次性高熵 state + PKCE；state 是否在换码前原子消费；是否重新确认发起管理员仍是已批准管理员；是否可能被重放、固定或越过官方域名。
- [ ] 管理员响应、错误消息、OAuth 成功页、审计 details 是否可能包含密钥、access token、refresh token、code verifier 或授权 code。
- [ ] OAuth token 存在服务端表中（列值在 SQL 层是明文，依赖 RLS/权限、service-role 隔离和 Supabase 存储加密），而不是插入 Supabase Secrets。这个取舍是否满足本项目安全要求；是否需要改 Vault/KMS 或加密列。
- [ ] 适配器是否确实只调用只读工具；有没有任何路径会触发预订、支付、占位、取消、反馈、礼品码、写订单或财务。
- [ ] 重定向阻止、超时、错误截断、错误消息中的 token 脱敏是否足够。

### P0/P1：价格与比较正确性

- [ ] `findComparableOfferGroups` 的条件键是否足够严格，是否可能把不同条件、不同税基、不同房间的报价放进同一组；多房间、多晚的 `total_price`/`price_per_night` 处理是否正确。
- [ ] LiteAPI 的 `offerRetailRate`/`retailRate`/`commission` 处理、`taxIncluded` 推断、多 occupancy 分摊是否与官方文档和真实返回一致。
- [ ] Directrate 积分/现金对比、`rooms_left`、points total、credits 处理是否准确；`directrate_chain` 映射与“不猜集团”的行为是否一致。
- [ ] Trivago 的 price 字符串/币种、餐食/取消属性、单结果不匹配时的处理是否会产生错误匹配。
- [ ] Skiplagged 的酒店 ID 转换、城市前 100 家限制、搜索页回退、近似换算和 USD/CNY 币种是否如实披露。
- [ ] Kiwi 的日期格式、舱位映射、目的地机场与城市差异、行李字段、往返行程只取去程航班号的展示是否可接受。
- [ ] 携程问道只返回自然语言原文是否真的避免了“假装结构化精确报价”；查询构造是否可能把用户输入变成注入/越权指令。
- [ ] `room_keyword` 是适配器返回后过滤，可能匹配不到前 N 个方案之外的房型；现状是否必须改成适配器侧先过滤，还是可以接受为已知限制。
- [ ] 主渠道为券前价的提示、积分内部估值基准（万豪 ¥400、洲际 ¥330、凯悦 ¥1,000/万分）是否表达正确、是否可能被模型当成实际报价。

### P1：选路、权限与兼容

- [ ] 默认/显式/全部渠道三种模式是否符合“用户指定的渠道不能被额外加入”的约束；Directrate 无集团/代码时不进入默认结果是否合理。
- [ ] “可用渠道默认启用并默认参与”的语义会不会让计费渠道在部署后自动被调用；文档和 UI 是否充分提示；是否应改成计费渠道默认停用。
- [ ] 当全部渠道都在数据库中被停用时，AI 工具因模块加载时 `hasAnyTravelChannel()` 仍可能向模型暴露，但会返回空行。这个静态启用的行为是否可以接受，还是必须按请求动态隐藏工具。
- [ ] `TRAVEL_SEARCH_ENABLED=false` 从原先只关闭 RollingGo 改为关闭全部旅行渠道，是否与旧部署预期兼容；旧客户端/历史会话是否受影响。
- [ ] 普通账号调用新工具时仍并发请求计费渠道，再把部分行隐藏为对客视图，是否存在成本/延迟浪费或隐私问题。
- [ ] 旧 RollingGo 工具、旧单渠道卡片、AI 草稿、客户报价流程和第六轮拒绝对象保护是否被新代码破坏。
- [ ] 迁移的 RLS、默认值、约束、无客户端 OAuth 策略是否正确；迁移失败时 admin API / AI 运行时是否优雅降级。

### P2：UI、可观测性和测试有效性

- [ ] 管理员面板是否确实只对已批准管理员显示，非管理员即使持有 `settings.manage` 也不能看到/调用。
- [ ] 页面所有服务端返回文本是否转义；外部链接和 OAuth 跳转是否限制为官方 HTTPS；Secret 弹窗是否只出现名称。
- [ ] 连接测试/实际查询的最近成功时间、延迟、额度、授权到期字段是否来源于真实调用且没有夸大（测试成功与实际查询是否区分）。
- [ ] 已配置但未测试、测试失败、启用/停用、默认参与状态是否在服务端合并逻辑和 UI 中一致。
- [ ] 测试是否存在“自证式”断言、只检查源码字符串而未验证行为的情况；特别是 Edge Function 管理 API 和 OAuth 回调是静态/类型/shape 检查，不是本地真实执行。
- [ ] 新工具是否经过真实模型触发验证；目前还没有让真实模型跑完整的新工具对话。

## 5. 验证记录

以下验证均在本地执行，环境没有 Supabase CLI、没有生产 Supabase 登录态、没有使用用户密钥值。

### 已通过

- Node 单测：`53/53` 通过，零跳过。
- 原有浏览器全量 E2E（Edge + mock Supabase）：通过。
- 第七轮专用浏览器验收：通过。真实 `travel-channels.js`、`travel-channels.css` 和实际面板 HTML；覆盖 11 渠道渲染、Secret 名称弹窗、启停保存请求、连接测试反馈、FlyBest 授权链接、`showView`/`applyFeatureVisibility` 钩子、桌面/390px 无溢出、三类多源卡片。
- SQL 行为（PGlite 隔离数据库）：原有三组加第七轮迁移全部通过；验证 RLS、无客户端策略、Token 表权限、默认值、约束、查询遥测。
- `tsc -p tsconfig.round6.json`：通过。
- `tsc -p tsconfig.round7.json`：通过。
- Edge Functions（`admin-travel-channels`、`travel-channel-oauth`）使用本地 Deno shim 的严格 `tsc`：通过；`typescript.transpileModule` 语法：通过。
- 免 Key 真实只读验证（2026-12-31，公共 MCP，无凭据）：Trivago、Skiplagged 酒店/详情、Skiplagged 机票、Kiwi、Viator、MyTour 全部成功；Skiplagged 数字 ID 转换详情路径已实测。

### 尚未验证（必须如实告知审核者/上线负责人）

- **未部署，未运行生产数据库迁移，未在 Supabase 上执行 Edge Functions。**
- **LiteAPI、Directrate、携程问道未做本地真实调用**（本机没有这些 Secret 值）；只按官方文档/Muse 包实现了请求与解析，并用模拟服务测试。
- **FlyBest OAuth 完整链路未做真实授权**；PKCE/动态注册/换码/保存逻辑由单测和 mock 覆盖，真实回调依赖部署和用户邮箱授权。FlyBest 首次真实 rate 返回结构未实测，解析器采用保守结构化/文本回退。
- **Trip Deals 官方工具列表仍为空**；只验证了真实握手和“重新检测”。
- **真实模型调用新工具的完整对话未验证**；新工具 schema、调度路由、prompt 集成由单测/静态检查和 handler 代码审查覆盖，没有使用真实 `AI_API_KEY` 跑模型工具选择。
- **Edge Function 管理 API、OAuth 回调没有本地运行时执行环境**；只做了语法、类型、静态安全断言与浏览器 mock API 测试。
- PGlite 与生产 Supabase Postgres/RLS/权限可能仍有差异。

## 6. 可复跑的检查命令

在仓库根目录执行：

```text
node --experimental-strip-types --test tests/*.mjs
node scripts/check-round7-channel-sql.mjs
node scripts/check-reconcile-sql.mjs
node scripts/check-round2-sql.mjs
node scripts/check-round3-audit-sql.mjs
node scripts/check-round2-browser.mjs
node scripts/check-round7-browser.mjs
node node_modules/typescript/bin/tsc -p tsconfig.round7.json
node node_modules/typescript/bin/tsc -p tsconfig.round6.json
```

第七轮浏览器脚本默认使用 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`，并把截图/证据写到 `E:\hotelmanage-round7-evidence`（可用 `ROUND7_EVIDENCE_DIR` 覆盖）。

本地证据（仓库外，不在提交内）：

- `E:\hotelmanage-round7-evidence\final-unit.log`
- `E:\hotelmanage-round7-evidence\final-typecheck-round6.log`
- `E:\hotelmanage-round7-evidence\final-typecheck-round7.log`
- `E:\hotelmanage-round7-evidence\final-typecheck-edge.log`
- `E:\hotelmanage-round7-evidence\final-check-round7-channel-sql.log`
- `E:\hotelmanage-round7-evidence\browser-round7-final2.log`
- `E:\hotelmanage-round7-evidence\browser-existing-final.log`
- `E:\hotelmanage-round7-evidence\live-adapter-check.json`
- `E:\hotelmanage-round7-evidence\screenshots\channel-manager-desktop.png`
- `E:\hotelmanage-round7-evidence\screenshots\channel-manager-mobile.png`
- `E:\hotelmanage-round7-evidence\screenshots\channel-comparison-desktop.png`
- `E:\hotelmanage-round7-evidence\screenshots\channel-comparison-mobile.png`

## 7. 上线依赖（审核后）

上线前按 `docs/round7-travel-channel-integration.md` 执行：

1. 迁移 `supabase/migrations/20261231100000_travel_channel_management.sql`
2. 重新部署 `ai-accounting`
3. 部署 `admin-travel-channels`（保持 JWT 校验）
4. 部署 `travel-channel-oauth --no-verify-jwt`（公开 OAuth 回调）
5. 管理员完成 FlyBest 登录授权，并通过 AI 渠道管理逐个测试 Keyed 渠道

费用风险：可用且配置好的渠道在无管理员偏好时默认启用/默认参与比价。部署后若不想让 Directrate、LiteAPI 或携程问道自动产生调用，先在管理员页面停用或取消默认参与，再使用普通 AI 查询。

## 8. 需要 GPT 明确回答的问题

1. 上述 P0 安全边界是否存在可利用漏洞或不一致？
2. LiteAPI/Directrate/Trivago 的金额、佣金、税费、积分和多房间口径是否足以支持当前界面/回答，还是必须收紧/改写？
3. 默认启用/默认参与、静态工具暴露、公开 OAuth 回调和 OAuth token 表存储这四个取舍是否能接受？若不能，最小必要修改是什么？
4. 测试是否足以覆盖本轮承诺；哪些缺失测试必须在上线前补齐？
5. 是否可合并/上线，若不可以，请按严重级别给出最小整改清单。
