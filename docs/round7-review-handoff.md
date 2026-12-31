# 第七轮旅行渠道整合 · 第五次返工审核交接单（Codex 复审）

更新时间：2026-12-31（Asia/Shanghai）。本交接单描述按 `docs/round7-rework-05.md` 完成第五次返工后的状态；未变更要求沿用 `docs/round7-rework-04.md`、`docs/round7-rework-03.md`（LiteAPI 净价规则）、`docs/round7-rework-02.md`（权限与名称）与 `docs/round7-rework-01.md`。第四次返工交接单（提交 `d5cd8e4` 内旧内容）已被本文件和最新 [接入说明](round7-travel-channel-integration.md) 覆盖。

## 0. 审核入口

- 仓库：`E:\hotelmanage`
- 分支：`round7-channels`
- main 基线：`5b9f044 test: support CRLF checkouts in frontend and reconciliation checks`
- 初版实现：`244cd06 feat: integrate Muse travel channels and admin manager`
- 第一次返工：实现 `c192c47`，交接 `78fc861`
- 第二次返工：主体实现 `60c2fe8`，历史展示补强 `7e22343`，交接 `6d96ff0`、`5ba77ed`
- 第三次返工：实现 `8941602`，交接 `58f3e87`，文档口径清理 `d19f0b3`
- 第四次返工：实现 `f56ca3a`，交接 `d5cd8e4`
- **第五次返工实现提交：`a3f2ca5f3c08dfdee317dfb16026a91a01411dc7`**（短 hash `a3f2ca5`；代码、测试、接入说明、评估/README 文档、`docs/round7-rework-05.md` 都在此提交）。
- 本交接单本身是 `a3f2ca5` 之后的 docs-only 提交。第五次返工代码审核以 **`d5cd8e4..a3f2ca5`** 的 diff 为准；累积回归基线看 `5b9f044..a3f2ca5`。
- **本地分支尚未 push，也没有部署、没有合并 main、没有修改生产权限、没有触发真实收费请求。**
- 独立酒店比价中心留到下一阶段，本次未实现；工作区另有一份未跟踪的下一阶段需求记录 `docs/next-stage-hotel-comparison.md`，未纳入提交。
- 本轮只处理 `round7-rework-05.md` 的两个 LiteAPI 多房报价边界及对应测试；没有扩大价格、权限、渠道或开发范围。未新增迁移，未修改客户端脚本逻辑或缓存版本。

建议给 Codex 的审核指令：

> 请独立复审 `round7-channels` 分支的第七轮第五次返工（`d5cd8e4..a3f2ca5`，回归看 `5b9f044..a3f2ca5`）。先读 `docs/round7-rework-05.md`、`docs/round7-rework-04.md`、`docs/round7-rework-03.md` 与实际 diff，不要先接受作者结论。重点核对：房间条件/税费覆盖是否与要求每间都有净价的净价覆盖分开判断；两间房只返回一条 occupancy=1、两条均为 occupancy=1、occupancy 越界时，是否仍保留可信全程净成本 2,000/对客 2,140/每间每晚 535，但房型、早餐、取消均显示“各房条件不同，待核实”，`tax_included`、`refundable` 为 null，且不进严格可比组；编号 1、2 完整但无分项净价时是否未被误伤，条件与税费依据仍保留；调换顺序是否稳定；完整一致两间是否仍正确。取消政策是否先比较完整结构化退款标记及全部 `cancelPolicyInfos` 每档时间、金额、币种、计费类型，再生成只含前两档的摘要；第三档金额不同、仅计费类型不同、第二档不同、三档相同及调换顺序是否都符合要求；完整三档相同时是否显示“还有 1 档取消条款待查看”且 `refundable=true`；内部结果、员工 `customer_quotes`、普通用户结果、AI 模型结果、卡片以及客户报价预览/复制/导出/图片是否一致；原有 61 项与新增行为回归、类型、SQL、浏览器是否全部通过；区分本地模拟与真实供应商未联调。

## 1. 第五次返工单逐项完成情况

### 1.1 P1　房间明细缺失或编号重复时仍沿用已知条件

- **复现与根因**：两间房，`roomType.netTotal` 为 CNY 2,000，默认每条 rate 的房型 `Deluxe King Room`、餐食 `Breakfast for 2`、分项净价 CNY 1,000、税费 `[{"amount":80,"included":true}]`。只返回 `occupancyNumber=1` 一条，或两条 `occupancyNumber` 均为 1 时，原实现只按返回的 rate 比较条件；没有第二间房记录可比较，于是把唯一已知房型/双早/取消条款当作整单承诺，税费也只看已返回 rate 而判为含税，仍生成 2,140 元对客报价和 `tax_included=true`、`refundable=true`。
- **修复（`travel-keyed-providers.ts`）**：
  - 将房间条件/税费覆盖拆成独立的 `roomDetailsComplete`：要求每个房间恰好一条 rate，`occupancyNumber` 为 `1..rooms` 内不重复的整数并完整覆盖编号；单间允许 `occupancyNumber` 缺省或为 1。净价核对/求和继续使用更严格的 `coverageComplete = allRatesHaveNet && roomDetailsComplete`，没有把两者混用，也没有修改净价算法。
  - `roomDetailsComplete=false` 时：房型名、餐食、取消条款统一显示 `各房条件不同，待核实`；`taxIncluded` 与 `refundable` 返回 `null`；`rawDetails.refundableTag` 不再输出。缺依据的条件不会被首间或唯一已知的房间条件替代。
  - 全程净总价逻辑保持不变：供应商明确的 `netTotal`/`net_total`/`totalNet`/`total_net` 仍可作为净成本；因此上述缺一间/重复/越界场景仍保留内部成本 2,000、对客总价 2,140、每间每晚 535。可信净总价与“条件明细覆盖全部房间”是分开的判断，不因房间明细不足而丢弃可信净总价，也不因净总价可信而推定缺失房间的税费、房型、餐食或退改。
  - 未改单间 1,000→1,070、双房总净 2,000→对客 2,140、每间每晚 535、差价 140、无佣金、旧道旅对客文本清理、FlyBest、Directrate、OAuth、偏好、迁移和权限规则。客户端脚本无逻辑改动，缓存版本保持 `app.js?v=20261231-139`、`travel-channels.js?v=20261231-104`。
- **行为回归（`tests/round7-rework05-liteapi-multiroom-details-regression.mjs`，经真实适配器与 `runTravelHotelComparison`）**：
  - **缺一间**（仅返回 occupancy 1）：内部成本 2,000、`net_known=true`，普通用户与员工报价 2,140、每间每晚 535；`tax_included=null`、`refundable=null`；内部 offer、普通用户 offer、员工 `customer_quotes`、模型投影的房型/餐食/取消均为冲突标记；报价不把首间 `Deluxe King Room`、`Breakfast for 2`、首间取消时间或首间 `refundableTag` 带入，`rawDetails` 中不出现 `refundableTag`。
  - **编号重复**（两条均为 occupancy 1）：同上，保留 2,000/2,140/535，条件与税费/退款性待核实。
  - **编号越界**（occupancy 1 与 3，房间数 2）：同上。
  - 重复编号与编号越界场景在调换 rate 顺序后同样保持待核实、价格不变（缺一间只有一条 rate，调换无实际变化）。
  - **完整编号但无分项净价**（occupancy 1、2，两条 rate 均无 `netPrice`，仅 `roomType.netTotal=CNY 2,000`，房型/早餐/税费/取消完整）：`roomDetailsComplete=true`、`coverageComplete=false`；全程净总价仍作为成本（内部价格说明为“供应商全程净总价”），对客 2,140、每间每晚 535；房型 `Deluxe King Room`、早餐 `Breakfast for 2`、原取消文本与 `tax_included=true`、`refundable=true` 均保留，证明没有复用要求每间都有净价的净价覆盖来判断条件覆盖。
  - **完整且一致两间**：内部 2,000、对客/员工报价 2,140、每间每晚 535、条件一致、`tax_included=true`、`refundable=true`，行为与第四次返工一致。
  - **严格可比组**：上述明细不完整场景的 `tax_included`/`refundable` 为 null；`findComparableOfferGroups` 行为测试确认税费依据未知或退款性未知的报价不能进入严格最低价组，冲突房型标记也不能与具体房型匹配成组。
  - 既有的 `tests/round7-travel-adapters-regression.mjs` LiteAPI 沙盒 fixture 原本是两间房只返回一条 occupancy 1 的 rate（旧规则下仍展示双早/可退/含税）。本轮把它补成 occupancy 1、2 两条一致 rate，保留沙盒、净价总额、佣金忽略、不含凭据等原断言不变；这是测试数据修正，不是放宽产品规则。

### 1.2 P1　取消政策先截断前两档再比较

- **复现与根因**：两间房均 `refundableTag=RFN`，前两档相同（2027-01-10 扣 0、2027-01-12 扣 200），第三档 2027-01-15 第一间扣 500、第二间扣 1,000。旧 `cancellationFromLiteApi` 先 `slice(0,2)` 再生成展示文本，`liteApiOfferFromRoomType` 只比较前两档展示文本与退款标记，得到两间文本相同、`refundable=true`，整单只展示前两档且不提示第三档差异；把差异移到第二档时因为进入截断范围才被提示。相同长政策也会把前两档摘要当成完整政策。
- **修复（`travel-keyed-providers.ts`）**：
  - `cancellationFromLiteApi` 返回 `{ refundable, text?, signature, tag }`。在生成展示摘要之前，先对**完整** `cancellationPolicies` 生成结构化签名：规范化后的退款标记（`refundableTag`）、无效档位数（非对象项）、全部 `cancelPolicyInfos` 每一档的时间、金额、币种、计费类型。跨房间签名任一不同即取消条件冲突；退款标记标准化时去空白并大写，币种复用既有规范化（`RMB=CNY`），时间和计费类型仅做 trim/小写/空白归一，不用截断展示文本代替比较。
  - 任一档不同（包括第三档金额不同、仅 `type` 不同、退款标记不同）→ 取消条款显示 `各房条件不同，待核实`、`refundable=null`、`rawDetails.refundableTag` 不输出，报价不把首间任何一档政策承诺给整单。
  - 展示仍只摘取前两档；完整政策超过两档时追加 `还有 N 档取消条款待查看`（如三档追加“还有 1 档取消条款待查看”），明确摘要不是全部取消条款。三档完全相同则不算冲突，`refundable=true`（`NRFN` 为 false、未知标记为 null 的既有规则不变），同时保留待查看提示。
  - 调换两间 rate 的顺序结论与提示一致。
- **行为回归（同一新增测试文件）**：
  - **第三档金额不同**（前两档相同，第三档 500 对 1,000）：原顺序与调换房间顺序均冲突；内部/普通用户 offer 的 `cancel_policy=各房条件不同，待核实`、`refundable=null`、房型 `Deluxe King Room`、早餐 `Breakfast for 2`、`tax_included=true` 保留；总成本/对客/员工报价 2,000/2,140/2,140。员工 `customer_quotes` 与模型投影的取消条款为冲突标记；模型 `refundable=null`；各视图不出现首间任何一档时间或扣费文本；不进入严格可比组。
  - **第三档仅计费类型不同**（金额、币种、时间相同，`amount` 对 `percentage`）：同样判冲突、`refundable=null`，原顺序与调换顺序一致。
  - **第二档不同**：既有行为保留，仍判冲突、`refundable=null`。
  - **完整三档相同**（均为 0/200/500）：不冲突，`refundable=true`、价格 2,000/2,140/535；内部 offer、普通用户 offer、员工 `customer_quotes`、模型 offer 的取消文本均包含第一档 `2027-01-10 18:00`、第二档 `2027-01-12 18:00` 及 `还有 1 档取消条款待查看`，不包含第三档时间（第三档只以提示告知仍有条款待查看），不出现冲突标记；原顺序与调换顺序一致。
- **浏览器与模型验证**：
  - `scripts/check-round7-browser.mjs`：新增取消阶梯冲突卡片样本（共同房型/早餐保留、仅取消显示冲突标记、2,140、不显示任何首间档位/扣费/“可免费取消”）；另新增相同长政策卡片样本，断言 `还有 1 档取消条款待查看` 与首两档显示、不显示第三档时间、不误标冲突。
  - `scripts/check-round6-rework-critical.mjs`：新增取消阶梯冲突与长政策两个客户报价入口，逐一验证预览、纯文本、复制、导出文本、图片、重开价格（2140）与重开房型/餐食/取消字段；冲突入口三处价格与标记、不出现首间档位或内部字段；长政策入口提示“还有 1 档取消条款待查看”和首两档、仍为 2,140。

### 1.3 保留此前整改

- 前四次返工原有 61 项 Node 自动化测试全部保留并通过（含第四次返工的金额严格解析/币种冲突、逐房间税费空数组、多房条件冲突及旧道旅/FlyBest/Directrate/OAuth/偏好/迁移/权限断言），见第 3 节最终验证。
- 本轮新增 `tests/round7-rework05-liteapi-multiroom-details-regression.mjs`（共 62 项 Node 测试），并在两个浏览器脚本中补充本轮取消阶梯与长政策样本；未修改客户端版本号。
- 价格、佣金、权限、渠道名称、税费口径、旧道旅对客文本清理和 FlyBest 权益等规则均未改动；取消阶梯比较仅影响条件字段与是否可承诺取消政策，不改变 2,140 的报价计算。

## 2. 主要修改位置（`a3f2ca5`）

- `supabase/functions/ai-accounting/travel-keyed-providers.ts`：
  - 新增 `LiteApiCancellationView`；`cancellationFromLiteApi` 生成完整结构化签名，比较退款标记及全部档位时间/金额/币种/计费类型后再生成展示文本；超过两档追加 `还有 N 档取消条款待查看`。
  - `liteApiOfferFromRoomType` 新增独立的 `roomDetailsComplete`，与净价 `coverageComplete` 分离；条件/税费/退款性以房间明细完整为前提，缺明细时为冲突标记/`null`；取消冲突按完整签名判断；全程净总价逻辑保持不变。
- `tests/round7-rework05-liteapi-multiroom-details-regression.mjs`（新增）：多房明细覆盖（缺一间、重复编号、越界、完整编号但无分项净价、原/反顺序、完整一致两间）、完整取消阶梯（第三档金额/仅计费类型不同、第二档不同、三档相同、原/反顺序）、严格可比组排除、内部/普通用户/员工客户报价/AI 模型结果一致性。
- `tests/round7-travel-adapters-regression.mjs`：LiteAPI 沙盒两间房 fixture 补成 occupancy 1、2 两条一致 rate，原沙盒与净价/佣金断言不变。
- `scripts/check-round7-browser.mjs`：新增取消阶梯冲突与相同长政策卡片样本。
- `scripts/check-round6-rework-critical.mjs`：新增取消阶梯冲突与长政策客户报价的预览/复制/导出/图片/重开断言。
- 文档：`docs/round7-travel-channel-integration.md`（4.6 扩为多房明细与取消阶梯）、`TRAVEL-PROVIDER-EVALUATION.md`（新增第五次返工记录并更新最新验证为 62/62）、`README.md`、返工单副本 `docs/round7-rework-05.md`。
- 未修改：`public/app.js`、`public/travel-channels.js`、`public/index.html`（缓存版本仍为 `app.js?v=20261231-139`、`travel-channels.js?v=20261231-104`）；未新增迁移或权限变更。

## 3. 验证记录（最终日志均在仓库外，独立复跑）

工作目录：`E:\hotelmanage-round7-evidence\`

- **Node 单测：62/62 通过，0 跳过**。日志 `rework05-unit.log`（命令 `node --experimental-strip-types --test tests/*.mjs`）。
  - 原有 61 项全部通过，包括第四次返工的金额/币种/税费/条件冲突回归、第三次返工的 LiteAPI 净价/多房/税费、旧道旅与 FlyBest、Directrate、OAuth、偏好、迁移与权限测试。
  - 新增 `tests/round7-rework05-liteapi-multiroom-details-regression.mjs` 通过：缺一间/重复编号/编号越界、完整编号无分项净价、原顺序与调换、完整一致两间；取消第三档金额不同、仅计费类型不同、第二档不同、完整三档相同、原顺序与调换；内部/普通用户/员工 `customer_quotes`/`travelToolResultForModel` 模型结果一致；未知税费/退款性不进严格可比组。
- **四组隔离 SQL 全部通过**：`rework05-check-reconcile-sql.log`、`rework05-check-round2-sql.log`、`rework05-check-round3-audit-sql.log`、`rework05-check-round7-channel-sql.log`。本轮未改迁移/SQL，复跑确认前序迁移行为不回归。
- **类型与语法**：`tsc -p tsconfig.round6.json`、`tsc -p tsconfig.round7.json`、Edge Deno shim 类型检查全部 exit 0（`rework05-typecheck-round6.log`、`rework05-typecheck-round7.log`、`rework05-typecheck-edge.log`）；`public/app.js`、`public/travel-channels.js`、`scripts/check-round7-browser.mjs`、`scripts/check-round6-rework-critical.mjs`、新增测试与沙盒 fixture 测试的 `node --check` 全部通过。
- **浏览器模拟（Edge headless）**：
  - 第七轮专用：`node scripts/check-round7-browser.mjs` 通过（`rework05-browser-round7.log`）；包含既有渠道管理、客户卡片/旧历史、多房条件冲突卡片，以及本轮取消阶梯冲突卡片和长政策“还有 1 档取消条款待查看”提示断言。
  - 原有全量 E2E：`node scripts/check-round2-browser.mjs` 通过（`rework05-browser-existing.log`）；包含本轮取消阶梯冲突与长政策客户报价的预览/纯文本/复制/导出/图片/重开断言，以及此前 FlyBest/旧道旅/多房条件冲突/订单/导入/账号/AI 草稿回归。
- `git diff --check`：通过。
- **第五次返工未执行真实 LiteAPI/其他供应商密钥调用、真实 OAuth、真实模型或生产库/真实迁移联调；没有真实付费请求。** 此前留存的免 Key 公共只读证据不能替代真实供应商联调。

## 4. 复审重点问题

1. **房间明细覆盖**：`roomDetailsComplete` 是否真正独立于要求每间净价的 `coverageComplete`；只返回一条 occupancy 1、两条都是 occupancy 1、occupancy 越界（1 与 3）时，是否保留可信净总价 2,000/对客 2,140/每间每晚 535，同时房型、早餐、取消统一待核实、`tax_included`/`refundable` 为 null、不输出首间 `refundableTag`、不进严格可比组；编号 1、2 完整但两条都无分项净价时，是否仍保留全程净总价、完整条件与 `tax_included=true`，没有被误判为明细不全；调换顺序是否一致；完整一致两间是否仍 2,140/535。
2. **取消阶梯完整性**：比较是否发生在任何前两档截断之前，签名是否覆盖退款标记和全部档位的时间、金额、币种、计费类型；第三档金额不同、仅计费类型不同、第二档不同是否都标冲突且 `refundable=null`；三档完全相同是否保持不冲突/`refundable=true` 并提示“还有 1 档取消条款待查看”；摘要是否只摘前两档、是否明确告知还有条款；调换房间顺序是否稳定；是否还会把首间前两档政策承诺给整单。
3. **全链路一致**：内部结果、员工 `customer_quotes`、普通用户结果、AI 模型工具结果、卡片、客户报价预览/复制/导出/图片与重开是否都携带冲突标记或长政策提示，且价格保持 2,140；严格可比组是否排除未知税费/退款性或冲突房型。
4. **回归**：单间 1,000→1,070、双房 2,000→2,140、535/间/晚、差价 140、无佣金、税费空数组规则、旧道旅对客文本清理、FlyBest、Directrate、OAuth、偏好、迁移、权限断言是否全部保留；沙盒 fixture 的修改是否仅为补齐房间编号而非放宽规则。
5. **测试真实性**：新增测试是否经过真实适配器与 `runTravelHotelComparison`、员工 `customer_quotes`、`travelToolResultForModel` 模型投影及浏览器预览/复制/导出/图片路径，而非仅做源码字符串断言；本地模拟与真实回包未验证边界是否如实列明。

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

- 第五轮证据：`E:\hotelmanage-round7-evidence\rework05-*.log`（unit、四组 SQL、typecheck、browser）。
- 前几轮证据（`rework-final-*`、`rework02-*`、`rework03-*`、`rework04-*`）仅作为历史回归记录，不替代本轮最终日志。

## 6. 上线依赖与仍有限制

- 审核通过前未部署；本轮无新迁移、无客户端资源变更，上线需要重新部署 `ai-accounting`（房间明细覆盖与取消阶梯比较逻辑）；第四轮已产生的静态资源版本 `app.js?v=20261231-139`、`travel-channels.js?v=20261231-104` 需随本轮一起发布；`admin-travel-channels`、`travel-channel-oauth` 及迁移步骤沿用此前说明。
- **未联调/未验证**：真实 LiteAPI/Nuitée 回包是否按每个房间返回 `occupancyNumber`、编号是否唯一/连续/从 1 开始、缺失或重复编号的真实语义；真实 `roomType.netTotal`/`netPrice` 字段与覆盖范围；真实逐房间税费字段；真实 `cancellationPolicies.refundableTag` 取值、`cancelPolicyInfos` 是否完整返回全部收费阶梯、每档字段名/时间格式/`type` 取值（当前本地契约识别 `amount`/`percentage`，其他取值按字符串参与比较）、是否存在未返回的额外取消条款；真实 OAuth、真实 AI 模型、生产 Supabase/RLS/迁移。以上本地模拟契约不代表供应商已确认。
- “还有 N 档取消条款待查看”仅根据供应商实际返回的 `cancelPolicyInfos` 计算；若供应商本身只返回两档而真实政策还有更多档，系统无法从回包得知，仍需真实回包核对。冲突标记与待查看提示是安全占位，不代表可向客户承诺任何一间的房型/早餐/取消权益。
- 此前旧 customer-safe 历史若已持久化不安全文本，客户端显示清理不能替代数据库备份后的数据处置。
- 独立酒店比价中心、价格监控、批量查询和降价通知不在本轮范围。
