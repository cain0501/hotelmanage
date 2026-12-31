# 第七轮旅行渠道整合 · 第三次返工审核交接单（Codex 复审）

更新时间：2026-12-31（Asia/Shanghai）。本交接单描述按 `docs/round7-rework-03.md` 完成第三次返工后的状态；未变更要求沿用 `docs/round7-rework-02.md` 与 `docs/round7-rework-01.md`。第二次返工交接单（提交 `5ba77ed` 内旧内容）与旧接入说明中所有 LiteAPI 扣佣说法已被本文件和最新 [接入说明](round7-travel-channel-integration.md) 覆盖。

## 0. 审核入口

- 仓库：`E:\hotelmanage`
- 分支：`round7-channels`
- main 基线：`5b9f044 test: support CRLF checkouts in frontend and reconciliation checks`
- 初版实现：`244cd06 feat: integrate Muse travel channels and admin manager`
- 第一次返工实现：`c192c47 fix: apply round7 rework pricing, permissions and channel safety`；交接：`78fc861`
- 第二次返工主体实现：`60c2fe8 fix: apply round7 rework02 channel names and flight safety`；历史展示补强：`7e22343 fix: sanitize legacy customer travel card text`；交接：`6d96ff0`、`5ba77ed`
- **第三次返工实现提交：`8941602003db3eff6f03ef6b1b8202df937e5bc1`**（短 hash `8941602`；代码、测试、接入说明、README、评估文档、返工单及 `round7-rework-01/02` 的 LiteAPI 文案更新都在此提交）。
- 本交接单本身是 `8941602` 之后的 docs-only 提交。第三次返工代码审核以 **`5ba77ed..8941602`** 的 diff 为准；累积回归基线看 `5b9f044..8941602`。
- **本地分支尚未 push，也没有部署、没有合并 main、没有修改生产权限、没有触发真实收费请求。**
- 独立酒店比价中心留到下一阶段，本次未实现；工作区另有一份未跟踪的下一阶段需求记录 `docs/next-stage-hotel-comparison.md`，未纳入提交。

建议给 Codex 的审核指令：

> 请独立复审 `round7-channels` 分支的第七轮第三次返工（`5ba77ed..8941602`，回归看 `5b9f044..8941602`）。先读 `docs/round7-rework-03.md`、`docs/round7-rework-02.md`、`docs/round7-rework-01.md` 与实际 diff，不要先接受作者结论。重点核对：LiteAPI 是否彻底改为净价采购（净价=成本，无佣金返点），是否只认明确净价字段、不会把 retail/commission 当成本或扣减；单间/多间、每间净价不等、缺字段、总分冲突、币种不一致、零负金额和重复覆盖是否按待核价处理；两间 2000→2140、每间每晚 535 和差价 140 是否在内部/客户路径一致；旧 `get_travel_hotel_rates` 是否在服务端清理房型/套餐/床型/餐食/取消，模型输入/响应/历史/员工客户报价/复制导出是否无内部文本且价格只加 7% 一次；LiteAPI 税费缺 `included`/缺列表/空列表/部分房间未知是否判未知、RollingGo 是否不再固定含税；新增测试是否覆盖真实适配器到对客结果、真实 handler 行为与浏览器复制导出。区分“本地模拟通过”与“真实 OAuth/供应商/模型未联调”。

## 1. 第三次返工单逐项完成情况

### 1.1 LiteAPI 按净价采购；多房与纯净价响应（返工单第 1 节）

- **采购模式**：老板确认 LiteAPI 没有佣金返点，供应商净价就是成本。管理员/员工内部看到供应商净成本；普通用户及员工生成的客户报价使用“海外优惠价”，按全程净成本 +7% 一次。成本 1,000 → 售价 1,070、预计差价 70；两间总额 2,000 → 售价 2,140、每间每晚 535、预计差价 140。“报价未成交不记账”保持只读报价边界，不新增订单/财务写入。
- **解析重构（`travel-keyed-providers.ts`）**：
  - 只读显式净价字段：房型级全程净总额 `netTotal` / `net_total` / `totalNet` / `total_net`；房间分项 `netPrice` / `net_price` / `netTotal` / `net_total`。支持数字、金额对象和带币种字符串；币种统一规范化（`RMB=CNY`）。`offerRetailRate`、`retailRate.total`、`commission` 只用于币种一致性检查或完全忽略，**永不作为成本金额，永不计算含佣减佣**。
  - 同一容器多个净价字段不一致、金额为 0/负数/非有限数、缺失、币种冲突时会得到 `netKnown=false`，无确定总价。`roomTotal`/`rate` 解析顺序固定为“先读总额，再读分项”；冲突不会被第一条覆盖。
  - 全程净总额优先；仅当所有 rate 都有净价、rate 数量等于房间数、`occupancyNumber` 唯一覆盖 `1..rooms`、同币种且分项和与总额一致时才能用分项交叉核对；没有总额时才允许按完整房间分项求和。不会只取第一条 rate 当全单，也不会无条件乘间数。
  - 解析结果不再输出 `grossTotalPrice` / `commissionKnown` / `commissionAmount` / `commissionCurrency` / `commissionBasis`；`priceNote` 只描述供应商净价/成本或“待核价”，不出现“佣金未提供/含佣总价/减佣金”。查询 metadata 改为 `net_cost_verified` / `net_cost_pending`。
- **内部/客户结构**：
  - `buildInternalHotelOffer` 对 LiteAPI 仍以供应商净总价为 `total_price`/`net_total`/`net_known`，并显式禁止向 LiteAPI 输出任何 `commission_*` 字段（即使未来适配器误带也会被丢弃）；`gross_total` 已从类型/构建器中移除。
  - **待核价** 时客户 `buildCustomerHotelOffer` 因 `netKnown=false` 返回空，内部行保留“待核价”价格说明；不生成 `customer_quotes`，客户行状态为不可用。明确零售价/佣金字段只有、而不存在明确净价时也不会生成客户报价。
  - 内部/客户整条 `runTravelHotelComparison` 路径验证：单间纯净价 1000→1070；两间 2000→2140、每间每晚 535、差价 140；不等房价 1000+1200→2200→2354；这些数字均以内部成本、员工 `customer_quotes` 和普通用户视图三者一致断言。
- **UI（`public/travel-channels.js`）**：LiteAPI `net_estimate` 价格说明改为“净价成本/净价采购”，待核时显示“净价待核，未推算对客价”；佣金列对 LiteAPI 返回“不适用（净价采购）”，不再产生“佣金未提供/含佣总价/减佣金”文本。FlyBest 仍保留其内部结构化佣金列。`travel-channels.js` 缓存版本已升至 `?v=20261231-103`。
- **测试**：新增 `tests/round7-rework03-liteapi-net-regression.mjs`，覆盖单间、两间、每间净价不等（有总额/无总额求和）、缺 total/缺 rate/重复 occupancy/无 occupancy/总分冲突/币种冲突/无币种/零总额/仅 retail+commission 共 8 类待核价状态；断言适配器、内部/客户比较、员工 `customer_quotes`、普通用户视图及严格可比组。既有 LiteAPI 测试夹具（pricing、customer-labels、adapters）全部改为净价采购夹具（包括 404.74 净总价沙盒）。

### 1.2 旧道旅房价工具泄露内部文本（返工单第 2 节）

- `travel-customer-pricing.ts` 的 `shapeTravelRateResult` 在 `customerPricing=true` 时统一清理房型、套餐、床型、餐食和取消条款：不安全的自由文本分别替换为“房型信息待核实 / 套餐信息待核实 / 床型待核实 / 餐食以确认单为准 / 取消条款以确认单为准”；取消条款保留普通“取消扣费 100%”这类运营条件，但含品牌/佣金/净价/成本等词时替换。内部 `customerPricing=false` 保持原始文本不变。
- 旧单渠道 `get_travel_hotel_rates` 服务端在进入模型前已经得到清理后的 rates；`travelToolResultForModel` 继续移除预订/图片等字段。新增真实 handler 场景（`tests/round6-agent-tool-loop-regression.mjs`）使用 `roomName='Deluxe Room - Commission 10%'`、`ratePlanName='RollingGo B2B'`、床型/餐食/取消含内部文本的 MCP 响应，验证：
  - 普通用户浏览器响应 `travel_results[0]` 只显示 `channel_label='奢隐'`、房型/套餐/床型/餐食/取消安全占位、价格 1070、`customer_total_price=1070`、无 booking URL/内部 ID；
  - 模型工具结果同样清理，且不含原始房型/套餐/床型/餐食/取消或 `booking_url`；工具历史记录无原始文本；
  - 内部用户（有 `travel.raw_price`）响应仍显示 `channel_label='奢隐主渠道'`、原始文本和 1000 原价/成本标记，说明内部查看不受影响。
- 员工从旧原价方案生成客户报价：`public/app.js` 的 `currentTravelQuoteView` 仍按统一规则清理房型/餐食/取消/权益；浏览器 E2E 新增旧道旅报价夹具，验证预览/纯文本/复制/导出文本/图片全部使用安全占位、价格 1070、不含 `Deluxe Room/Commission/RollingGo/B2B/Net Rate/FlyBest/10%`，重开不二次加价；员工内部方案对象不被篡改。
- 旧 customer-safe 单渠道历史卡片：`public/travel-channels.js` 在显示前清理 `rates[]` 的房型/套餐/床型/餐食/取消（同时保留公开渠道名映射与 Directrate 过滤）；浏览器 E2E 验证旧历史 DOM 只显示安全占位和“奢隐”，无内部文本。说明：已持久化的旧原始 metadata 若此前保存过不安全文本，客户端显示清理不能替代数据库清理，部署前需备份并评估重新查询/数据处置。

### 1.3 未知税费判断（返工单第 3 节）

- LiteAPI `liteApiTaxIncluded` 改为严格判定：每个 rate 必须有 `taxesAndFees` 数组；每个税费项必须有布尔 `included`；只有全部为 `included=true` 才返回 `taxIncluded=true`，所有项明确布尔且任一 `included=false` 返回 false；缺列表、缺 `included`、空列表（没有任何明确项）或部分房间/单项未知一律返回 `null`。不再用 `included !== false` 把缺字段判作含税。
- RollingGo：核实 `rollinggo-provider.ts` 的 `mapRates` 没有税费字段/含税依据；`travel-comparison.ts` 的 `mapRollingGoRate` 从固定 `taxIncluded:true` 改为 `null`，内部/客户卡片显示“税费口径未标明”。旧单渠道提示/结果说明不再称“含税参考均价”，改为参考均价（税费口径未标明，需核实）。
- 严格最低价：`findComparableOfferGroups` 继续拒绝 `tax_included` 非明确布尔值的 offer；新增测试验证“明确含税同条件”可成组，未知税费或含税/未含税不一致不能成组。Trivago/Skiplagged/FlyBest 等无税费依据渠道继续为未知，跨渠道最低价仍受库存/税费缺失限制，保留并列展示。
- 新增测试覆盖：明确 `included=true`、明确 `included=false`、单项省略 `included`、部分房间缺税费列表、空税费列表、零金额明确项、部分房间未知；RollingGo 的 `tax_included===null` 在客户与内部服务路径均断言。

### 1.4 保留此前整改

- 第二次返工的客户渠道名称（奢隐/海外公开价/海外优惠价/高端权益价/携程问道）、Directrate 完全隐藏、内部真实渠道与原价/佣金/积分权限、FlyBest 文本清理与权益、FlyBest 儿童阻止、数据库 OAuth 工具可用性、`preference_configured` 区分未设置/明确关闭、迁移仅清理非空旅行结果/真实旅行工具记录、普通会话摘要保留、迁移重跑幂等、第一次返工安全断言均保留并通过回归。
- 测试期对 `round7-rework-01.md`、`round7-rework-02.md` 的 LiteAPI 价格表用户修改已一并提交；`round7-rework-03.md` 已纳入实现提交。
- 独立酒店比价中心、价格监控、批量查询、降价通知未实现，仍留待下一阶段。

## 2. 主要修改位置（`8941602`）

- `supabase/functions/ai-accounting/travel-keyed-providers.ts`：LiteAPI 净价字段解析/币种/房间覆盖/冲突检查、移除佣金推算与 gross/commission 输出、严格税费判断、metadata 更新。
- `supabase/functions/ai-accounting/travel-adapter-common.ts`：移除 `grossTotalPrice`，注释明确 `netTotalPrice` 是供应商净成本。
- `supabase/functions/ai-accounting/travel-pricing.ts`：定价注释明确 LiteAPI 净价成本 +7%，仍只对 LiteAPI/RollingGo 加价一次。
- `supabase/functions/ai-accounting/travel-comparison.ts`：LiteAPI 内部构建禁止 `commission_*`/`gross_total`；RollingGo 固定含税改未知。
- `supabase/functions/ai-accounting/travel-customer-pricing.ts`：旧单渠道 `shapeTravelRateResult` 对客房型/套餐/床型/餐食/取消服务端清理。
- `public/travel-channels.js`：LiteAPI 净价成本/净价采购展示、佣金列“不适用（净价采购）”、旧 customer-safe `rates[]` 清理；缓存版本在 `public/index.html` 更新为 `20261231-103`。
- `public/app.js`：沿用客户报价安全清理（未新增来源字段）；旧道旅客户报价的房型/餐食/取消/权益在预览/复制/导出/图片前已清理。
- 测试：新增 `tests/round7-rework03-liteapi-net-regression.mjs`、`tests/round7-rework03-legacy-rates-regression.mjs`；扩展 `tests/round6-agent-tool-loop-regression.mjs`、pricing/labels/adapters 回归、`scripts/check-round7-browser.mjs`、`scripts/check-round6-rework-critical.mjs`、`tests/ai-travel-regression.mjs` 等。
- 文档：`docs/round7-travel-channel-integration.md`、`TRAVEL-PROVIDER-EVALUATION.md`、`README.md` 和返工单副本。

## 3. 验证记录（最终日志均在仓库外，独立复跑）

工作目录：`E:\hotelmanage-round7-evidence\`

- **Node 单测：60/60 通过，0 跳过**。日志 `rework03-unit.log`（命令 `node --experimental-strip-types --test tests/*.mjs`）。
  - 前两次返工的原 58 项全部保留并通过。
  - 新增 `tests/round7-rework03-liteapi-net-regression.mjs`：净价解析、多房总额/分项、每间不等价、缺字段/冲突/币种/重复覆盖待核价、税费严格判断、严格可比组。
  - 新增 `tests/round7-rework03-legacy-rates-regression.mjs`：旧道旅客型/套餐/床型/餐食/取消清理、7% 只一次、内部原文保持、模型投影无内部文本/预订链接。
  - 扩展真实 handler 测试：旧道旅客户/内部场景；既有 OAuth/角色/名称/历史安全场景继续通过。
- **四组隔离 SQL 全部通过**：`rework03-check-reconcile-sql.log`、`rework03-check-round2-sql.log`、`rework03-check-round3-audit-sql.log`、`rework03-check-round7-channel-sql.log`。本轮迁移文件未新增结构/数据改变，仍复跑确认 `preference_configured` 回填、历史清理范围、重跑幂等与 RLS/OAuth 权限。
- **类型与语法**：`tsc -p tsconfig.round6.json`、`tsc -p tsconfig.round7.json`、Edge Deno shim 类型检查全部 exit 0（`rework03-typecheck-*.log`）；`public/app.js`、`public/travel-channels.js`、相关 scripts/tests `node --check` 全部通过。
- **浏览器模拟（Edge headless）**：
  - 第七轮专用：`node scripts/check-round7-browser.mjs` 通过（`rework03-browser-round7.log`）；断言 LiteAPI 内部卡片显示“净价成本/不适用（净价采购）”，不出现“佣金未提供/含佣总价/减佣金”；客户旧历史归一化等既有断言通过。
  - 原有全量 E2E：`node scripts/check-round2-browser.mjs` 通过（`rework03-browser-existing.log`）；新增 LiteAPI 两间客户报价（2140、每间每晚 535）与旧道旅员工客户报价的预览/纯文本/复制/导出文本/图片断言，重开不二次加价；旧 customer-safe 单渠道历史 DOM 清理通过。
- `git diff --check`：通过。
- **第三次返工没有执行真实 LiteAPI/其他供应商密钥调用、真实 OAuth 或真实模型联调；没有真实付费请求。** 此前第一次返工留存的免 Key 公共只读证据（`rework-live-adapter-check.*`）不能替代本轮上述未联调项。

## 4. 复审重点问题

1. **LiteAPI 数额解析**：净价字段只信 `netTotal`/`netPrice` 等明确字段；`roomTotal` 优先、分项仅在完整房间覆盖/唯一 occupancy/同币种/与 total 一致时核对或求和；缺字段、币种冲突、总分冲突、零售/佣金-only 是否稳定落到待核价且不生成客户报价；是否存在把零售价或佣金当成本、把第一条 rate 当全单、无条件乘间数或重复加价。
2. **多房金额**：内部成本 2000、客户 2140、每间每晚 535、差价 140 是否在适配器、比较服务、员工 `customer_quotes`、普通用户视图四条路径一致；同一报价重开/复制/导出是否保持 2140。
3. **旧道旅客价工具**：是否在服务端 `shapeTravelRateResult` 而非仅前端清理房型/套餐/床型/餐食/取消；模型输入、响应、历史、员工客户报价、预览/复制/导出/图片是否都不含 `Commission/RollingGo/B2B` 等内部文本；内部查看是否保持原文和原价。
4. **税费**：LiteAPI 是否只在每个 rate/每个税费项明确布尔 `included` 时判 true/false；空列表、缺列表、缺 included、部分房间未知是否 null；RollingGo 是否已从固定含税改为未知；未知税费是否确实不进入严格最低价组。
5. **测试有效性**：新测试是否覆盖真实适配器→对客结果、真实 handler 行为、浏览器复制/导出/图片和重开，不是只做静态断言；是否保留前两次返工的全部安全断言。
6. **未联调边界**：真实 LiteAPI 回包字段/occupancy/税费口径、真实 OAuth、真实模型、生产库迁移仍待部署后核对，不能把本地通过写成供应商已验证。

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

- 第三轮证据：`E:\hotelmanage-round7-evidence\rework03-*.log`（unit、四组 SQL、typecheck、browser）；浏览器日志对应实现提交 `8941602` 的代码。
- 之前两轮证据仍在同目录（`rework-final-*`、`rework02-*`），仅作为此前整改历史，不替代本轮最终日志。

## 6. 上线依赖与仍有限制

- 审核通过前未部署；上线需执行迁移、重新部署 `ai-accounting`，以及 `admin-travel-channels`、`travel-channel-oauth --no-verify-jwt`（详见接入说明第 10 节）。
- **迁移前仍需向业务负责人说明并备份**：第二次返工迁移会把现有内部旅行历史永久改为脱敏占位；执行前按接入说明准备备份/恢复方案。第三次返工不新增 migrations；`preference_configured` 回填与历史清理规则沿用第二次返工。
- **未联调**：真实 LiteAPI/Nuitée 回包的净价字段名、净额覆盖房间/间夜范围、`occupancyNumber` 语义、税费字段及计费单位；真实 Directrate/Ctrip/FlyBest 供应商字段；真实 FlyBest OAuth；真实 AI 模型调用新工具；生产 Supabase 迁移/RLS/触发器并发。`netTotal`/`netPrice`/`occupancyNumber` 只是本次本地模拟契约，不得当作供应商已确认字段。
- 旧道旅参考价无税费依据，未知税费不参与严格最低价；跨渠道最低价仍受库存、税费等字段缺失限制，保留并列展示。旧 customer-safe 历史若已持久化不安全文本，客户端显示清理不能替代数据库备份后的数据处置。
- 独立酒店比价中心、价格监控、批量查询和降价通知不在本轮范围。
