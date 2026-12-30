# 第七轮：Muse 旅行渠道接入奢隐系统

更新时间：2026-12-31（Asia/Shanghai）

## 1. 这一轮实际完成了什么

这不是只把渠道状态换成文字，而是完成了服务端只读适配器、管理员渠道管理、真实连接测试、OAuth 授权入口、运行时选路和统一多源返回结构。

- 渠道目录：`supabase/functions/ai-accounting/travel-channels.ts`，11 个渠道的用途、认证方式、官方入口、Secret 名称、能力、阻塞原因和默认比价属性全部只在服务端判定。
- 真实探测：`travel-channel-probe.ts` 通过真实 MCP `initialize` + `tools/list` 检查免 Key 和 Key 渠道；积分渠道额外读取免费的 `usage` 工具；携程问道执行一次最小只读查询；Trip Deals 会真实读取工具列表，而不是只看旧状态。重定向默认被拒绝，错误信息会去掉密钥形状的文本。
- 统一服务端适配：
  - 免 Key：Trivago、Skiplagged（酒店与机票）、Kiwi、Viator、SVAMI/MyTour（只解析酒店身份，不报价）。
  - Keyed：LiteAPI/Nuitée、Directrate、携程问道。
  - OAuth：FlyBest；已实现 OAuth 2.1 + PKCE 动态注册、授权回调、令牌刷新和只读权益价工具。
  - Trip Deals：真实握手成功但工具列表为空，明确显示服务暂停，不伪造价格。
- 唯一只读查询入口：`travel-comparison.ts` 的
  - `runTravelHotelComparison`
  - `runTravelFlightComparison`
  - `runTravelActivityComparison`
- AI 工具：`compare_travel_hotels`、`search_travel_flights`、`search_travel_activities`。普通 AI 对话不再附带完整未接通渠道目录；只返回本次查询的渠道行。
- 管理员接口：`supabase/functions/admin-travel-channels`（管理员 Bearer 校验、配置读取/保存、真实测试、FlyBest 授权启动/解除、审计记录）。
- OAuth 回调：`supabase/functions/travel-channel-oauth`（公开回调，只接受一次性高熵 state，服务端换码，浏览器只看到结果页）。
- 数据表：`supabase/migrations/20261231100000_travel_channel_management.sql`。
  - `travel_channel_settings`：管理员启停、默认参与、最近测试、最近实际查询、延迟、额度、授权到期等元数据。**不保存任何 API Key、Token 值或 Secret。**
  - `travel_channel_oauth_tokens`：仅服务端可读的 OAuth 访问/刷新令牌；RLS 开启、无任何客户端策略、对 anon/authenticated 撤销权限。服务端使用 service role 访问。
  - `travel_channel_oauth_states`：一次性 OAuth state 和 PKCE verifier，15 分钟后失效。
- 管理员页面：设置 → AI 渠道管理（`public/travel-channels.js`、`travel-channels.css`），仅管理员可见。
- 普通结果卡片：新增多源酒店/机票/活动对比卡片；所有渠道都保留行，查不到、缺输入、服务暂停、停用和失败都显示；只有条件完全一致的组才可比较最低价。

## 2. 11 个渠道的真实状态与边界

| 渠道 | 服务 | 实现 | 认证 | 当前定位 | 已知边界 |
|---|---|---|---|---|---|
| `rollinggo` | 道旅 RollingGo | 已接入 | 服务端 API Key | 只读参考价、酒店候选、标签、静态资料、单渠道细房型 | 不是锁定价；不返回库存余量；仅 `TRAVEL_PROVIDER=rollinggo` 时启用 |
| `trivago` | Trivago | 已接入 | 免 Key | 指定酒店公开住宿价 | 返回广告商格式化和起价，房型/税费/取消截止可能不完整 |
| `skiplagged` | Skiplagged | 已接入 | 免 Key | 城市酒店公开价、机票现金价 | 酒店需英文城市名；只返回城市检索前 100 家；详情接口要求数字 ID；换算价为近似值 |
| `mytour` | SVAMI / MyTour | 已接入 | 免 Key | 酒店名 → Sabre 连锁/酒店代码，辅助 FlyBest | 不返回价格，不参与价格排序 |
| `flybest` | FlyBest | 已接入 OAuth + 只读权益价 | OAuth 邮箱授权 | 高端酒店权益价（早餐/消费额度/升级等） | 需要管理员在渠道页完成 OAuth；当前只按单间入住人数查询；首次真实授权后仍需核对返回结构；只查价不下单 |
| `liteapi` | LiteAPI / Nuitée | 已接入 | `X-API-Key` | 渠道净价、酒店内容 | Sandbox 价单独标识、不承诺可订；返回含佣报价时按“总额 − 佣金”估算净价；儿童必须提供年龄 |
| `directrate` | Directrate | 已接入 | `x-api-key` | 积分房 | 需要酒店集团/代码；查询可能消耗 credits；连接测试只用免费 `usage`；不自动猜酒店集团 |
| `ctrip` | 携程问道 | 已接入 | Bearer Token | 国内公开价参考 | 返回自然语言摘要，**不当作结构化房型/价格**；连接测试会实际发一条只读问题，可能耗时数十秒 |
| `tripdeals` | 携程 Trip Deals | 只接真实探测，不接报价 | 免 Key | 暂停 | 2026-12-31 真实 tools/list 为空；“重新检测”会真实握手；工具恢复后也不会自动启用适配器 |
| `kiwi` | Kiwi | 已接入 | 免 Key | 机票现金价 | 日期输入为 `dd/mm/yyyy`；只调用 `search-flight`，反馈工具不在白名单 |
| `viator` | Viator | 已接入 | 免 Key | 玩乐体验起价 | 起价通常为每人起价；不同活动不可直接当同条件比价 |

## 3. 价格比较规则（服务端硬约束）

1. 所有渠道只读：不锁价、不预订、不支付、不取消、不写入订单、GMV、成本、收款、返佣或供应商付款。
2. 用户明确指定渠道时只查询点名渠道；不会暗中补上被排除的渠道。点名但不可用的渠道仍保留一行并说明原因。
3. 默认查询管理员启用并设为默认参与比价的渠道。任何渠道都能被停用或取消默认；缺少凭据/授权的渠道在 UI 和 API 上都不能被启用。
4. 酒店结果只有在**房型名称、床型、餐食、取消条件、税费口径和币种全部一致**时才进入 `comparable_groups`。房型/床型缺失或未知的不进入组；组内至少需要两个不同渠道。其余渠道只能并列展示各自条件和价格，不能在回答中宣称全网最低或更便宜。
5. 没有库存字段的渠道必须标注库存未确认；需人工确认状态未知不能当作 false；沙盒价格不承诺可订；未知佣金始终不填 0。
6. 普通账号没有 `travel.raw_price` 时进入对客参考视图：现金价格继续使用现有 7% 对客加价边界，隐藏 OAuth/内部渠道的原始价格、LiteAPI 佣金推导、Directrate 现金对比/积分估值和携程问道原始摘要。对客视图不返回预订 URL。
7. `source_note`、价格性质、内部渠道 ID、工具过程和密钥都不会向普通结果文案展示。
8. 沿用 Muse 查价规则：海外奢华酒店默认比较已启用的主渠道、公开价、净价和权益价；能从上下文明确判断集团时再加积分房。主渠道为券前参考价，不自行按后台券后价改价。积分房可用内部基准（每万分万豪约 ¥400、洲际约 ¥330、凯悦约 ¥1,000）辅助判断，但必须标明是内部基准估算，不能当成供应商报价。

### 工具白名单范围

按“只读查价”目标，仅接入了各连接器里与酒店/机票/活动比价有关的只读工具：

- Trivago：`trivago-accommodation-search`
- Skiplagged：`sk_hotels_search`、`sk_hotel_details`、`sk_flights_search`（未接租车、积分票搜索、价格预测等）
- Kiwi：`search-flight`（`feedback-to-devs` 不在白名单）
- Viator：`search_experiences`（预订/占位工具不在白名单）
- MyTour：`find_hotel`（`redeem_gift_code` 等写工具不在白名单）
- 道旅：只读搜索、标签、静态资料和房型查询（锁价/预订/订单/取消不在白名单）
- LiteAPI：`post_hotels_rates`（未接预订）
- Directrate：`hotels`、`award`、`usage`（未接预订、监控或批量扣费工具）
- 携程问道：单次只读自然语言查询
- FlyBest：MyTour 解析 Sabre 代码后调用 `sabre_hotel_rates_coded`（只查权益价，不在该渠道下单）
- Trip Deals：只做真实工具列表探测

因此本轮的“全部渠道适配器”指 **11 个渠道都有真实服务端适配/探测**，而不是把每个 MCP 的租车、写操作、反馈或预订工具全部开放。

### 默认参与和费用提醒

配置可用（包括已保存服务端密钥）的渠道，在没有管理员偏好行时会默认启用并默认参与它所属服务类型的比价；这是为了避免“密钥已经配置但普通对话永远不调用”的半接通状态。

- 只有管理员能通过页面关闭默认或停用渠道。
- 携程问道的连接测试会发起一条真实只读查询；Directrate 积分查询可能扣 credits（250/月免费额度按供应商规则）；LiteAPI 生产调用按供应商计费；其余只读接口也可能有供应商限流。
- **如果上线后不想让某个计费渠道自动参与，请先进入“设置 → AI 渠道管理”，取消其“参与默认比价”或停用，再开始使用普通 AI 查询。**
- Directrate 默认参与酒店比价时，只有能从酒店名/上下文明确得到集团并在参数中带 `directrate_chain` 时才会进入；没有集团/代码时会明确缺输入，不猜。

## 4. 上线步骤（尚未执行部署）

本地代码和测试已完成，但本代理没有部署权限，也没有读取/写入生产数据库。需要管理员按现有发布流程操作：

1. **执行数据库迁移**
   - 在 Supabase SQL Editor 执行 `supabase/migrations/20261231100000_travel_channel_management.sql`；或使用项目现有 Supabase CLI 流程（如 `supabase db push`）。
   - 不要用旧的 `supabase-schema.sql` 替代迁移。
2. **重新部署 `ai-accounting`**
   - 本次 AI 工具和运行时选路改在该函数中，必须重新部署新版本。
3. **部署 `admin-travel-channels`**
   - 默认 JWT 校验即可。它自行校验登录用户和 `profiles.role='admin'`。
4. **部署 `travel-channel-oauth` 并关闭 JWT 校验**
   - 该函数是 FlyBest 浏览器 OAuth 回调，供应商重定向不会带 Supabase JWT。
   - CLI 示例：

     ```text
     supabase functions deploy admin-travel-channels
     supabase functions deploy travel-channel-oauth --no-verify-jwt
     supabase functions deploy ai-accounting
     ```

   - 如果使用 Supabase 控制台/GitHub 集成，请在 Functions 中将 `travel-channel-oauth` 的 JWT verification 设为关闭。
   - 回调地址默认（代码自动生成）：

     ```text
     https://<你的项目 ref>.supabase.co/functions/v1/travel-channel-oauth
     ```

   - 若使用自定义域名，设置服务端 Secret `TRAVEL_FLYBEST_CALLBACK_URL` 为完整 HTTPS 回调地址。
5. **确认已有 Secrets 名称**（截图已确认全部存在，值不要发到聊天）：

   ```text
   AI_API_KEY
   TRAVEL_PROVIDER=rollinggo（如果继续用主渠道）
   ROLLINGGO_API_KEY
   ROLLINGGO_MCP_URL
   TRAVEL_SEARCH_ENABLED
   ROLLINGGO_QPS
   DIRECTRATE_API_KEY
   LITEAPI_API_KEY
   CTRIP_WENDAO_TOKEN
   ```

   可选：

   ```text
   CTRIP_WENDAO_TOKEN_EXPIRES_AT=<ISO 日期时间>
   ```

   如果该携程 Token 与 Muse 技能包中 2026-12-29 申请、标称 2027-12-29 到期的 Token 是同一个，建议把官方显示的到期时间填到这里，用于页面到期提醒；不填只显示“未提供有效期”。

   `TRAVEL_SEARCH_ENABLED=false` 是全部旅行渠道的总关闭开关（包括免 Key 渠道）；每个渠道另有 `TRAVEL_CHANNEL_<ID>_ENABLED=false` 可单独关闭。普通启停和默认比价请在管理员页面操作，数据库偏好优先于内置默认值，但不能绕过缺失凭据/授权或环境关闭。

6. **管理员首次检查**
   - 以管理员登录 → 设置 → AI 渠道管理。
   - 点“刷新状态”；对需要核实的渠道逐个点“测试连接”。
   - FlyBest 点“登录授权”，在 FlyBest 官方页面完成邮箱验证；回来点“刷新状态”，再点“测试连接”。
   - 核对每个渠道的“启用”和“参与默认比价”，点击“保存渠道设置”。
   - Directrate 额度显示来自免费 `usage` 工具；如果仍缺省，检查密钥值是否有多余引号/空格或函数环境是否已重新加载。

## 5. 验证结果

### 本地自动化（全部通过）

- Node 单测：53/53，包括新增：
  - 渠道状态/能力/认证与默认值
  - 管理员权限与配置合并
  - 实际连接探测的 MCP 头、重定向阻止、Trip Deals 重新检测、Directrate `usage`
  - OAuth PKCE、动态注册、授权 URL、服务端换码
  - 各适配器响应解析、客户视图加价、显式渠道不越权、精确可比组
- SQL 行为（PGlite 隔离库）：RLS、无 OAuth 客户端策略、Token 行权限、`is_default` 约束、实际查询遥测字段。
- 浏览器（Edge headless）：
  - 新建渠道管理页：11 渠道渲染、Secret 名称弹窗（不含值）、启停保存、真实测试按钮往返、FlyBest 授权窗口仅官方域名、桌面/390px 无横向溢出。
  - 新对比卡片：三服务类型、条件组、沙盒、自然语言摘要、暂停行、无 URL、无上游品牌、桌面/390px 无溢出。
- 原有浏览器全量 E2E：继续保持通过。
- `tsc -p tsconfig.round7.json`：通过。
- Edge Functions 使用 Deno 类型 shim 的 `tsc` 严格检查：通过；`ts.transpileModule` 语法检查：通过。

截图与证据位于仓库外的 `E:\hotelmanage-round7-evidence\`：

- `screenshots/channel-manager-desktop.png`
- `screenshots/channel-manager-mobile.png`
- `screenshots/channel-comparison-desktop.png`
- `screenshots/channel-comparison-mobile.png`
- `live-adapter-check.json`（免 Key 真实只读查询）
- `mcp-probes/`（各服务器真实 tools/list）
- `browser-round7-final2.log`

### 真实免 Key 只读验证（2026-12-31）

使用合成日期 `2027-03-15 → 2027-03-17`、合成人数，不发送凭据、不预订、不占位、不付款。全部适配器成功：

| 服务 | 实际只读调用 | 结果 |
|---|---|---|
| Trivago | 指定酒店住宿搜索 | 成功，2 个广告商报价 |
| Skiplagged | 酒店城市搜索 + 详情 | 成功，8 个房型报价（数字 ID 转换路径已验证） |
| Skiplagged | 机票价格（无隐藏城市/虚拟联程） | 成功，3 个行程 |
| Kiwi | `search-flight` | 成功，15 个结果中取前 3 |
| Viator | `search_experiences` | 成功，3 个活动 |
| SVAMI/MyTour | `find_hotel` | 成功，解析到酒店身份/GDS 代码 |

## 6. 尚未验证 / 外部阻塞

1. **未部署，未在生产 Supabase 上执行迁移或真实密钥测试。** 本代理没有 Supabase CLI、登录态或生产库访问。
2. **三个 Keyed 渠道（LiteAPI、Directrate、携程问道）的本地真实连接尚未执行。** 协议和响应解析按官方文档/技能包实现并有模拟契约测试；真正验证需要部署后由管理员在页面点测试或由现有发布流程执行。
3. **FlyBest OAuth 尚未由用户完成。** 授权入口已实现；用户完成邮箱验证后，测试连接只会验证工具列表，第一次权益价查询仍需人工核对返回结构。代码对结构化、文本两种返回做了保守解析，无法解析时会明确返回“未结构化”，不会捏造价格。
4. **Trip Deals 当前官方暂停。** 真实握手成功但工具列表为空；没有伪造适配器或价格。
5. **携程问道返回自然语言，不是结构化房型。** 系统保留原文作为参考，不拆出名义“精确价格”。
6. **预计佣金规则仍未配置。** 页面和比价表显示“未知（未配置规则）”，不填 0。
7. **未 push、未部署、未合并 main。**
8. Muse 查价技能中的“定时复价/价格变动提醒”和游虾渠道的 8%/9% 佣金规则没有纳入本轮：前者需要后台定时任务与通知，后者对应的游虾连接器不在本次 11 个渠道中。

## 7. 本地检查命令

```text
node --experimental-strip-types --test tests/*.mjs
node scripts/check-round7-channel-sql.mjs
node scripts/check-round2-browser.mjs
node scripts/check-round7-browser.mjs
node node_modules/typescript/bin/tsc -p tsconfig.round7.json
```

`check-round7-browser.mjs` 会写出四张截图到 `E:\hotelmanage-round7-evidence\screenshots`（可用 `ROUND7_EVIDENCE_DIR` 覆盖目录）。免 Key 真实查询脚本是一次性的本地核验，其完整结果和脱敏证据保留在仓库外；它没有放进自动测试，避免 CI 依赖外部服务波动。
