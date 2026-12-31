# 第七轮旅行渠道整合 · 第四次返工审核交接单（Codex 复审）

更新时间：2026-12-31（Asia/Shanghai）。本交接单描述按 `docs/round7-rework-04.md` 完成第四次返工后的状态；未变更要求沿用 `docs/round7-rework-03.md`（LiteAPI 净价规则）、`docs/round7-rework-02.md`（权限与名称）与 `docs/round7-rework-01.md`。第三次返工交接单（提交 `58f3e87` 内旧内容）已被本文件和最新 [接入说明](round7-travel-channel-integration.md) 覆盖。

## 0. 审核入口

- 仓库：`E:\hotelmanage`
- 分支：`round7-channels`
- main 基线：`5b9f044 test: support CRLF checkouts in frontend and reconciliation checks`
- 初版实现：`244cd06 feat: integrate Muse travel channels and admin manager`
- 第一次返工：实现 `c192c47`，交接 `78fc861`
- 第二次返工：主体实现 `60c2fe8`，历史展示补强 `7e22343`，交接 `6d96ff0`、`5ba77ed`
- 第三次返工：实现 `8941602`，交接 `58f3e87`，文档口径清理 `d19f0b3`
- **第四次返工实现提交：`f56ca3a4d42aebe63291212cc32c8c739c046ed1`**（短 hash `f56ca3a`；代码、测试、版本号、接入说明、评估/README 文档、`round7-rework-04.md` 都在此提交）。
- 本交接单本身是 `f56ca3a` 之后的 docs-only 提交。第四次返工代码审核以 **`d19f0b3..f56ca3a`** 的 diff 为准；累积回归基线看 `5b9f044..f56ca3a`。
- **本地分支尚未 push，也没有部署、没有合并 main、没有修改生产权限、没有触发真实收费请求。**
- 独立酒店比价中心留到下一阶段，本次未实现；工作区另有一份未跟踪的下一阶段需求记录 `docs/next-stage-hotel-comparison.md`，未纳入提交。
- 本轮只处理 `round7-rework-04.md` 的三项 LiteAPI 报价边界及对应测试；没有扩大价格、权限、渠道或开发范围。未新增迁移。

建议给 Codex 的审核指令：

> 请独立复审 `round7-channels` 分支的第七轮第四次返工（`d19f0b3..f56ca3a`，回归看 `5b9f044..f56ca3a`）。先读 `docs/round7-rework-04.md`、`docs/round7-rework-03.md` 与实际 diff，不要先接受作者结论。重点核对：LiteAPI 金额字符串是否严格完整解析、是否还会截取第一个数字；`"USD 1000"` 与 `currency:"CNY"` 等内外币种冲突是否待核价且无客户报价；`"1.000,00"`/`"1 000,00"` 是否按 EUR 1,070 或待核价，绝不能出现 EUR 1.07；单间 1000→1070、双房 2000→2140、535/间/晚与 140 差价是否保持。多房任一房间税费空数组、缺列表、缺 included 是否返回 null 且顺序无关；全部明确含税/未含税是否仍正确，未知税费是否不入严格最低价组。多房房型/早餐/取消条件不一致是否标“各房条件不同，待核实”、取消冲突 refundable 是否 null、调换顺序是否一致，且不把首间条件带给整单；内部结果、员工 customer_quotes、普通用户结果、AI 模型结果、卡片、预览/复制/导出/图片是否一致。确认原有 60 项与新增异常回归、类型、SQL、浏览器均通过；区分本地模拟与真实供应商未联调。

## 1. 第四次返工单逐项完成情况

### 1.1 P1　金额和币种有歧义时仍生成报价

- **根因**：`liteApiMoney` 对字符串复用了通用 `parseLocalizedAmount`，后者用正则截取第一个数字片段；`"1.000,00"` 被读成 `1.000`（即 1.00）并套用外层 EUR，`"1 000,00"` 被读成 1；`"USD 1000"` 的内嵌 USD 被外层 `currency:"CNY"` 覆盖，于是生成了 EUR 1.07 或 CNY 1,070。
- **修复（`travel-keyed-providers.ts`）**：为 LiteAPI 增加独立的严格解析（`liteApiParseText` / `liteApiMoney`），只接受能完整消费且无歧义的格式：
  - 有限数字；纯数字字符串；US 千分位 `1,000.00`；EU 千分位 `1.000,00`；空格千分位 `1 000,00`；带一致币种的 `USD 1000`、`¥1,000` 等。`"1.000,00"` 与 `"1 000,00"` 可靠读为 1000 EUR，对客 1070 EUR；无法可靠识别的格式返回待核价，不再猜。
  - 单一分隔符后恰为三位（如 `1.000`）视为歧义；金额字符串中同时出现不同币种代码/符号、或内嵌币种与外层/容器币种不一致（例如 `amount:"USD 1000", currency:"CNY"`）会返回 `conflict=true`，`liteApiReadNetFields` 将其标为 invalid/conflict，最终 `netKnown=false`、无确定总价、客户 offer 为空、不生成 `customer_quotes`。外层币种不会掩盖内嵌币种。
  - 全局 `parseLocalizedAmount` 未改动，其他渠道的通用文本解析不受影响。
- **验证**：
  - `tests/round7-rework04-liteapi-boundary-regression.mjs` 复跑返工单模拟：单间、单条带房型名 rate、无分项净价，分别替换 `roomType.netTotal`；内部与对客各跑一次，检查内部成本、员工 `customer_quotes` 和普通用户 `rows`。
  - 有效格式（数字、纯数字字符串、US 千分位、带一致币种前缀、`¥` 符号、EU 千分位、空格千分位）均内部成本 1000、客户总价 1070、每间每晚 535（2 晚 1 间）；币种冲突（`USD 1000` + `CNY`、`€1000` + `CNY`）均 `net_known=false`、无内部总价、无客户 offer/客户报价，且结果不含 1070/1,070/1.07。
  - 原有单间 1000→1070、双房 2000→2140、535/间/晚、差价 140、内部/客户/客户报价一致等第三次返工回归继续通过。
  - 新增测试不修改 `parseLocalizedAmount`；原有按该解析器的渠道测试（60 项及其扩展）全部通过。

### 1.2 P1　部分房间税费为空仍判全单含税

- **根因**：`liteApiTaxIncluded` 把所有房间的税费项扁平聚合后统一 `every(included === true)`；第二间 `taxesAndFees: []` 不产生任何项，空集合的 `every()` 真空为真，仍让整单 `taxIncluded=true`。
- **修复**：逐 rate/逐房间检查：必须有 `retailRate.taxesAndFees` 数组、数组必须非空；每个 item 必须是对象且 `included` 为布尔值。只有全部房间、全部税费项明确 `included=true` 才返回 true；全部明确布尔且存在 `false` 返回 false；任一房间空数组、缺列表、缺 `included`、任何非布尔/非对象项都返回 `null`。结果与 rates 顺序无关。
- **验证**：两间 `netTotal=CNY 2000`、occupancy 1/2、各 `netPrice=CNY 1000` 的模拟中：
  - 两间明确含税 → `tax_included=true`；
  - 两间明确未含税 → `false`；
  - 第一间含税、第二间 `[]` → `null`；交换顺序（第一间 `[]`、第二间含税）→ `null`；
  - 缺税费列表、单项缺 `included`、两间都空 → `null`；
  - 两种视图（内部 offer / 普通用户 offer）与员工 `customer_quotes` 均总成本 2000、售价 2140（税费未知不阻断并列参考报价，但不进入严格最低价组）。
  - 严格可比组回归：只有税费明确 true 且其余条件一致才成组；`true` 与 `null`、`true` 与 `false` 均不成组。

### 1.3 P1　多房条件取第一间，可能误报早餐和退改

- **根因**：`liteApiOfferFromRoomType` 始终用 `rates[0]` 的 `name`、`boardName/boardType` 和 `cancellationPolicies` 作为整个 roomType 的房型/早餐/取消条件，未比较其他房间。
- **修复**：对全部 rate 逐字段比较：
  - 房型名、餐食、取消条款文本/退款标记在所有房间一致时保留当前单值展示；不一致时该字段统一变为 `各房条件不同，待核实`。取消条款冲突时 `refundable` 变为 `null`，`rawDetails.refundableTag` 仅在全部房间一致时保留。
  - 单间、多房条件一致时保持原有展示；不会把首间房型、早餐或取消政策承诺给整单。判断与 rates 顺序无关，调换顺序结果一致。
  - 冲突标记随内部 offer、员工 `customer_quotes`、普通用户 offer、AI 模型工具结果（`travelToolResultForModel`）、卡片、报价预览/纯文本/复制/导出/图片传播。
  - 配套修正客户文本清理：`customerTravelText`（服务端）、`customerCardText`（`travel-channels.js`）、`travelCustomerQuoteText`（`app.js`）用 NFKC 归一化做安全关键词匹配，但输出保留原文标点；这样中文冲突标记的“，”不会变成英文逗号。客户端缓存版本更新为 `app.js?v=20261231-139`、`travel-channels.js?v=20261231-104`，相关版本断言同步更新。
- **验证**：
  - 新回归覆盖：同房型同早餐/同取消（保留原展示）；不同房型（room_name 冲突、早餐/取消保留共同值）；同房型不同早餐（meal_plan 冲突、房型/取消保留）；同房型同早餐不同取消期限（cancel_policy 冲突、refundable=null）；每种不一致均做原顺序与调换顺序两次，价格始终内部 2000、客户/客户报价 2140。
  - 内部 offer、普通用户 offer、员工 `customer_quotes` 以及 `travelToolResultForModel` 模型结果都断言相同冲突标记；模型结果不含首间 `Breakfast for 2`/`No breakfast`。
  - 浏览器：Round 7 卡片渲染断言三处冲突标记并显示 2,140；原有全量 E2E 新增条件冲突客户报价，验证预览/纯文本/复制/导出/图片均含三处冲突标记与 `¥2,140`，不含首间条件或内部字段，重开价格不变。
- 未扩大规则：本轮未改价格/权限/渠道名称；条件冲突仅标记不可承诺字段，不改变 2140 的报价计算。

### 1.4 保留此前整改

- 第一至第三次返工的原 60 项测试全部保留并通过：LiteAPI 净价采购无佣金、单/双房金额、待核价边界、旧道旅对客文本清理、FlyBest 佣金/权益/儿童阻止、Directrate 隐藏、数据库 OAuth 工具可用性、`preference_configured`、迁移摘要清理、历史安全、OAuth 原子性与权限边界均未回退。
- 本轮新增 `tests/round7-rework04-liteapi-boundary-regression.mjs`，并将条件冲突断言加入 `scripts/check-round7-browser.mjs` 与 `scripts/check-round6-rework-critical.mjs`；客户端缓存版本与相关旧断言已更新。

## 2. 主要修改位置（`f56ca3a`）

- `supabase/functions/ai-accounting/travel-keyed-providers.ts`：
  - 新增严格 LiteAPI 金额字符串解析、内嵌/外层币种冲突检测；`liteApiMoney`/`liteApiReadNetFields` 使用 `conflict` 标记。
  - `liteApiTaxIncluded` 要求每个 rate 有非空税费数组且每项 `included` 为布尔值。
  - `liteApiOfferFromRoomType` 逐房间比较房型名/餐食/取消/退款标记，冲突字段标记为 `各房条件不同，待核实`，`refundable=null`，顺序无关。
- `supabase/functions/ai-accounting/travel-pricing.ts`：`customerTravelText` 保留原文标点（NFKC 仅用于安全匹配）。
- `public/travel-channels.js`：`customerCardText` 同样保留原文标点；LiteAPI 卡片显示继续使用净价成本/净价采购/不适用佣金。
- `public/app.js`：`travelCustomerQuoteText` 同样保留原文标点，旧道旅/多房冲突标记在客户报价预览中准确显示。
- `public/index.html`：客户端缓存版本 `app.js?v=20261231-139`、`travel-channels.js?v=20261231-104`。
- `scripts/check-round6-rework-critical.mjs`：新增多房条件冲突客户报价的预览/复制/导出/图片/重开断言；`scripts/check-round7-browser.mjs`：新增多房条件冲突卡片标记与价格断言。
- `tests/round7-rework04-liteapi-boundary-regression.mjs`（新增）；相关版本断言测试更新。
- 文档：`docs/round7-travel-channel-integration.md`、`TRAVEL-PROVIDER-EVALUATION.md`、`README.md`、返工单副本 `docs/round7-rework-04.md`。

## 3. 验证记录（最终日志均在仓库外，独立复跑）

工作目录：`E:\hotelmanage-round7-evidence\`

- **Node 单测：61/61 通过，0 跳过**。日志 `rework04-unit.log`（命令 `node --experimental-strip-types --test tests/*.mjs`）。
  - 原有 60 项全部通过（包含第三次返工新增的净价/税费/旧道旅回归）。
  - 新增 `tests/round7-rework04-liteapi-boundary-regression.mjs` 三组异常行为：金额格式/币种冲突、逐房间税费空数组与顺序、多房房型/早餐/取消条件冲突及 order swap、模型/员工客户报价/客户结果一致性。
- **四组隔离 SQL 全部通过**：`rework04-check-reconcile-sql.log`、`rework04-check-round2-sql.log`、`rework04-check-round3-audit-sql.log`、`rework04-check-round7-channel-sql.log`。本轮未改迁移/SQL，复跑确认前序迁移行为不回归。
- **类型与语法**：`tsc -p tsconfig.round6.json`、`tsc -p tsconfig.round7.json`、Edge Deno shim 类型检查全部 exit 0（`rework04-typecheck-*.log`）；`public/app.js`、`public/travel-channels.js`、相关 scripts/tests 的 `node --check` 全部通过。
- **浏览器模拟（Edge headless）**：
  - 第七轮专用：`node scripts/check-round7-browser.mjs` 通过（`rework04-browser-round7.log`）；包括多房条件冲突卡片显示三处 `各房条件不同，待核实` 与 2,140，且不出现首间条件；既有客户/旧历史/渠道管理断言通过。
  - 原有全量 E2E：`node scripts/check-round2-browser.mjs` 通过（`rework04-browser-existing.log`）；新增条件冲突 LiteAPI 客户报价在预览/纯文本/复制/导出/图片中三处标记与 2140 断言，重开不二次加价；原 FlyBest/旧道旅/订单/导入/账号/AI 草稿回归通过。
- `git diff --check`：通过。
- **第四次返工未执行真实 LiteAPI/其他供应商密钥调用、真实 OAuth、真实模型或生产库/真实迁移联调；没有真实付费请求。** 前三次留存的免 Key 公共只读证据不能替代真实供应商联调。

## 4. 复审重点问题

1. **金额解析边界**：`1.000,00`、`1 000,00`、`1,000.00`、`USD 1000`、`¥1,000`、纯数字/数字对象是否按约定工作；是否还截取第一个数字；`"USD 1000"` + `currency:"CNY"`（以及符号/外层冲突）是否稳定落到待核价、无内部总价、无客户 offer/客户报价；通用 `parseLocalizedAmount` 是否未被修改。
2. **逐房间税费**：两个 rate 的税费列表是否逐间要求非空、逐项要求布尔 `included`；空数组/缺列表/缺 included/部分房间未知/交换顺序是否返回 null；两间明确 true/false 是否正确；未知税费是否排除严格最低价组。
3. **多房条件**：房型名、餐食、取消条款与退款标记是否全房间比较；不一致字段是否显示 `各房条件不同，待核实`、取消冲突 `refundable=null`；rate 顺序调换是否稳定；内部/员工客户报价/普通用户/AI 模型/卡片/预览/复制/导出/图片是否一致；是否仍把首间条件承诺给整单。
4. **回归**：单间 1000→1070、双房 2000→2140、535/间/晚、差价 140、无佣金、旧道旅对客文本清理、FlyBest、Directrate、OAuth、偏好、迁移、权限断言是否全部保留。
5. **测试真实性**：新增测试是否经过真实适配器 → `runTravelHotelComparison` → 内部/客户结果、员工 `customer_quotes`、模型投影和浏览器复制导出；不是只做静态源码断言。

## 5. 复跑命令与证据

```text
node --experimental-strip-types --test tests/*.mjs
node scripts/check-round7-channel-sql.mjs
node scripts/check-reconcile-sql.mjs
node scripts/check-round2-sql.mjs
node scripts/check-round3-audit-sql.mjs
node scripts/check-round2-browser.mjs
node scripts/check-round7-browser.mjs
node node_modules/typescript/bin/tsc -p tsconfig.round6.json
node node_modules/typescript/bin/tsc -p tsconfig.round7.json
```

- 第四轮证据：`E:\hotelmanage-round7-evidence\rework04-*.log`（unit、四组 SQL、typecheck、browser）。
- 前几轮证据（`rework-final-*`、`rework02-*`、`rework03-*`）仅作为历史回归记录，不替代本轮最终日志。

## 6. 上线依赖与仍有限制

- 审核通过前未部署；本轮无新迁移，上线需要重新部署 `ai-accounting`（严格净价/税费/多房条件逻辑）并发布新的静态资源（`app.js?v=20261231-139`、`travel-channels.js?v=20261231-104`）；`admin-travel-channels`、`travel-channel-oauth` 及迁移步骤沿用此前说明。
- **未联调/未验证**：真实 LiteAPI/Nuitée 金额字符串格式、金额范围、内嵌币种返回结构、逐房间税费字段、`occupancyNumber`/房间编号语义、取消条款字段、真实 OAuth、真实 AI 模型、生产 Supabase/RLS/迁移；以上本地模拟契约不代表供应商已确认。
- 未知税费或条件冲突的报价仍只作并列参考，不进入严格最低价；多房条件冲突标记是安全占位，不代表可向客户承诺任何一间的房型/早餐/取消权益。
- 此前旧 customer-safe 历史若已持久化不安全文本，客户端显示清理不能替代数据库备份后的数据处置。
- 独立酒店比价中心、价格监控、批量查询和降价通知不在本轮范围。
