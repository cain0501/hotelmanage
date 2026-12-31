# 第八轮 DS 服务端复审交接

更新时间：2026-12-31（Asia/Shanghai）。
分支：`round8-pricing`。

## 1. 审核范围与提交

- 需求依据：[第八轮优化｜奢隐智能查价与 AI 报价界面](round8-smart-pricing-and-ui.md)。
- 基线：`main@b4547d4`（该提交在需求文档标注的 `main@edbcf34` 之上只增加了第八轮需求文档）。
- 交付提交（均在 `round8-pricing` 本地分支，**未 push、未合并 main、未部署生产服务端**）：

| 提交 | 内容 |
|---|---|
| `d462201` | `docs: define round8 travel quote protocol and mock events`：协议、8 个脱敏样例、样例生成与契约测试 |
| `c1628be` | `feat: implement round8 travel quote protocol and channel planning`：服务端实现、增量迁移、服务端回归、协议补充 |
| 本交接文档的 docs-only 提交 | `docs: update round8 pricing review handoff` |

- 代码审核 diff：`b4547d4..c1628be`；加上本交接文档的，审核全部第八轮改动可看 `b4547d4..HEAD`。
- **`public/` 零改动**（已用 `git status`、`git diff --name-only -- public` 确认），UI、响应式和新浏览器回归由 Codex 负责。
- `docs/next-stage-hotel-comparison.md` 是下一阶段需求，保持未跟踪、未纳入任何提交。
- 未改动渠道默认开关、授权、OAuth 配置、历史订单、消息或流水；没有部署或应用迁移。

## 2. 交付清单

### 2.1 协议与模拟数据（第 4 节）

- [docs/round8-data-protocol.md](round8-data-protocol.md)：
  - 新增 `POST /functions/v1/ai-accounting` 的 `mode: "travel_quote"` SSE 直接询价入口。事件 `query_started` → 各渠道 `channel_started`/`channel_result` → 最终 `query_completed`；所有事件带 `request_id`、`conversation_id`、递增 `seq`、`at`、`customer_pricing`；心跳为 `: keepalive`。`channel_started` 不带 `started_at`，时间以事件自身 `at` 为准。
  - 最终 `hotel_channel_comparison` 增量字段：`row_id`、`offer_id`、`bed_class`、`breakfast_count`、`cancellation_class`、`match_summary`、内部 `cache_hit`、FlyBest 预估佣金、Directrate 积分估值、`reference_groups`、`customer_quotes[].offer_id`、内部 `planning`。
  - 明确客户/内部字段边界、空值与未知口径、稳定标识、参考比较与严格最低价的区别。
  - 补充了 `refresh_channels`、实例内短缓存与携程客户边界（见第 2.4、5 节）。
- 8 个样例：`tests/fixtures/round8/events-{guangzhou-rosewood,points-hotel,multiroom-children,timeout-mixed}-{internal,customer}.json`，覆盖 A01/A02/A05/A06/A07/A08/A09。
- `scripts/round8-generate-fixtures.mjs` 生成样例；`tests/round8-contract-fixtures.mjs` 校验事件顺序、稳定 ID、客户隔离、FlyBest 8%、积分、多房儿童、超时批次、参考/严格分组。

### 2.2 服务端实现

| 范围 | 文件与要点 |
|---|---|
| 渠道规划（P0-A） | `supabase/functions/ai-accounting/travel-comparison.ts` 的 `planHotelComparisonChannels`：直接询价、模型工具和历史酒店工具共用同一规则；先检查启用/状态/点名范围/酒店资格，再创建任务。默认现金渠道沿用既有 enabled+default 规则；FlyBest 仅在 `perks_eligibility=confirmed` 时按需自动加入，明确点名可调用（`not_applicable` 跳过），多房或带儿童默认跳过 `unsupported_conditions`；Directrate 仅内部、`points_eligibility=confirmed` 且具备集团与酒店代码时自动加入，客户视图 `customer_hidden` 且零调用、不占行；携程默认不自动补查。 |
| 身份解析与复用 | 已验证 Sabre 编码（profile `chain_code`+`hotel_code`）直接供 FlyBest，不再调用 MyTour；缺编码且 FlyBest 被选中时 MyTour 仅作 helper，不产生结果行；Directrate 使用 profile 的 `loyalty_program` / `directrate_hotel_code`。 |
| 房型与条件（P0-B） | 新增 `travel-room-match.ts`：中英文关键词、双卧、床型（2 Single→twin、1 King→king、1 Double→大床候选、1 Single 仅宽松单床候选）、早餐 0/1/2/4/未知、取消大类（不可退/有条件/免费/未知）。`travel-rate-summary.ts` 与 `travel-comparison.ts` 共用。 |
| RollingGo 截断修复 | `travel-comparison.ts` 去掉关键词过滤前的 8 条截断；单渠道（`travel-rate-summary.ts`）和多渠道都改为先匹配、再分组去重、最后限制（单渠道 60、多渠道 12）。`match_summary` 给出原始/匹配/返回数、房型数、截断、关键词命中与 `fallback_used`；未命中时保留全部方案并明确回退。 |
| 稳定标识 | 新增 `travel-identity.ts`：`row_id`、`offer_id` 为不透明哈希，内部/客户版同一来源保持一致，`customer_quotes[].offer_id` 可回指客户版 offer。 |
| 权限与价格 | `travel-pricing.ts` 增加客户可参考渠道判定；`travel-customer-pricing.ts` 输出分类字段；`buildCustomerHotelOffer` 用显式白名单重建客户方案，内部成本/佣金/积分/真实渠道 ID/供应品牌不会进入客户对象。RollingGo +7%、LiteAPI 真实净价 +7%、公开价和权益价不加价等规则沿用既有实现。 |
| FlyBest（A07） | `travel-comparison.ts` 对内部 FlyBest 方案按已验证的全程税前基础房费 × 8% 给出预估；税前缺失不出金额（不按含税价算）；外币保留原币；供应商明确佣金不重复估算。`estimateFlyBestDraft` 的人工平台、人工金额和明确 0 保留，仅明确新建订单且基数/币种明确时提出预估。 |
| 积分与参考比较（A08） | Directrate 方案按（同条件现金总价−补款−额外费用）÷全程积分×10,000 估值；基准集中定义（万豪 400、IHG 330、凯悦 1,000 CNY/万分），仅超过基准标记优势；缺现金/补款/费用或外币不套人民币基准时不估值。严格 `comparable_groups` 保留原有保守条件；`reference_groups` 独立输出并标 `is_reference`、`not_strict_lowest`、`flags`，客户版隐藏 `channel_id`/`price_basis`。沙盒、自然语言摘要、身份不明、未知早餐份数/取消大类不进入严格或参考比较。 |
| 进度、缓存、取消（A09/A10） | 新增 `travel-quote-stream.ts`：真实读取每个渠道完成事件立即写出，最终 `query_completed` 为最后一个事件，15 秒 keepalive；单渠道异常不影响其它；完成时按 `emitProgress` 写出（下游关闭不破坏取价）。新增 `travel-query-cache.ts`：默认 TTL 10 分钟、上限 500，仅实例内成功且非沙盒结果，键包含账号/视图范围、渠道配置、酒店日期入住条件、币种、筛选、点名与酒店资料资格字段；同键并发合并；`refresh_channels` 只清指定渠道缓存并重查。取消时停止启动新任务，已发出的供应商请求仍可能计费。 |
| 入口 | `supabase/functions/ai-accounting/index.ts` 新增 `travel_quote` SSE 模式（前置校验权限/请求参数/可用性，开始流前错误用 JSON）；模型工具路径保持一次性返回且短缓存 TTL 为 0（只并发合并）；`get_travel_hotel_rates` 增加 `matched_rate_plans`、`matched_room_type_count`、`fallback_used`、`room_keyword` 等匹配说明。 |
| 供应商适配 | `travel-keyed-providers.ts`：FlyBest 输入携带已验证 `chainCode/hotelCode/sabreCode`，Directrate 传递 `awardProgram`、`cashFees`；`travel-adapter-common.ts`/`travel-provider.ts` 增加 `mealAmount`、`awardProgram`、`cashFees` 与共享分类字段。 |
| 协议与样例 | 见 2.1。 |

### 2.3 增量迁移

`supabase/migrations/20261231120000_round8_hotel_intelligence.sql`：

- 给 `public.hotel_profiles` 增加 `chain_code`、`hotel_code`、`sabre_code`、`directrate_hotel_code`、`loyalty_program`、`points_eligibility`、`perks_eligibility`、`eligibility_verified_at`、`profile_verified_at`。
- 两个资格字段只允许 `confirmed` / `not_applicable` / `unknown`，默认 `unknown`；纯增量、不重写已有行，重放幂等。
- 通过 `to_regclass('public.hotel_profiles')` 保护：本地 README 风格空库尚未有该表时跳过，不创建/修改缺失的表。生产环境已有该表（上线前仍需复核）。
- `tests/round8-hotel-intelligence-sql-regression.mjs` 在 PGlite 验证新增列、默认值、CHECK、既有行保留与幂等重放；`scripts/check-round2-sql.mjs` 与 `tests/round2-sql-contract-regression.mjs` 的迁移数量/未注册清单同步更新。

### 2.4 对外行为补充

- `travel_quote` 请求可带 `refresh_channels`（内部 `channel_id` 数组）；客户视图不会因此查询未选中的内部渠道。
- 客户版携程行只在客户明确点名时出现，仅含脱敏 `reference_text` 自然语言摘要，无结构化价格，不进入比价组或 `customer_quotes`。
- 客户版不返回 `cache_hit`、`planning`、`customer_quotes`、内部错误码/耗时或真实渠道 ID；渠道仅显示服务端安全名。

## 3. 验收项对照（服务端部分）

| 编号 | 状态 | 证据 |
|---|---|---|
| A01 | 通过（本地模拟） | `tests/round8-channel-planner-regression.mjs`：默认现金 + 有资格 FlyBest；积分/携程/机票/活动零调用；`tests/round8-contract-fixtures.mjs` 广州瑰丽样例断言 `mock_calls`。 |
| A02 | 通过（本地模拟） | 同上：有积分资格自动加入 Directrate、无资格/不适用/未知分别跳过或仅作资料核实；明确点名严格限定；未知资格零适配器调用；客户视图不调用 Directrate。 |
| A03 | 通过（本地模拟） | `tests/round8-room-channel-regression.mjs`：8 条更便宜非双卧干扰后仍找到两款双卧别墅、无早/双早与取消差异；单渠道摘要与多渠道一致；关键词不存在时 `fallback_used=true`；Double 不误判双卧。 |
| A04 | 通过（本地模拟） | 同上：床型字段 2 Single→双床、1 King→大床、1 Double→大床候选、1 Single 仅宽松单床；早餐 0/1/2/4 不合并；取消分类。 |
| A05 | 通过（本地模拟） | `tests/round8-contract-fixtures.mjs` 多房儿童样例：2 间 3 晚与儿童年龄原样保留、单间价不等于全程价；`tests/round8-channel-planner-regression.mjs` 验证多房/儿童跳过 FlyBest 且不降人数/间数。 |
| A06 | 通过（服务端本地模拟；新 UI 待 Codex） | `tests/round7-rework-pricing-isolation-regression.mjs`、`tests/round7-rework-customer-labels-regression.mjs`（均按新规则更新）与 `tests/round8-*` 覆盖客户白名单、重复导出不加价、权限边界与服务端预览口径；旧浏览器回归通过。 |
| A07 | 通过（本地模拟） | `tests/round8-flybest-points-regression.mjs`：税前 2500/含税 3000 → 预估 200；仅含税 3000 不出现 240；外币保留原币；供应商明确佣金不重复；`estimateFlyBestDraft` 人工平台/金额/0 保留、非 FlyBest 或非新建不改。 |
| A08 | 通过（本地模拟） | 同上及 `tests/round8-stream-cache-ctrip-regression.mjs`：Directrate 每万分估值、基准与优势、缺数据不估算、客户不可见；沙盒/摘要不进入比较；携程客户摘要脱敏且无结构化价格。 |
| A09 | 通过（本地模拟，真实 SSE 解析） | `tests/round8-stream-cache-ctrip-regression.mjs`：1 秒/5 秒/抛错模拟，先完成先写出，失败仅影响自身，最终快照保留成功行；`tests/round8-contract-fixtures.mjs` 校验事件顺序。真实网络流式/超时待线上复测。 |
| A10 | 通过（服务端本地模拟；客户端取消/切会话待 Codex） | 同上：缓存命中不重复调用供应商、`refresh_channels` 只刷新指定渠道、不同 scope 不共享、并发同键合并；既有 round7 权限测试覆盖撤权后客户/内部结果不可继续读取旧权限视图。迟到消息与会话隔离的最终消费仍需 Codex UI 回归。 |
| A11 | 不在 DS 范围 | DS 未改 `public/`；新 UI 证据由 Codex 提供。 |
| A12 | 旧功能本地回归通过 | 69 个 Node 测试全部通过；两个既有浏览器套件（`check-round7-browser.mjs`、`check-round2-browser.mjs`）通过。新 UI 的第 8 轮浏览器回归归 Codex。 |

## 4. 测试与验证日志

日志目录：`E:\hotelmanage-round7-evidence\round8\`。

| 检查 | 结果 | 日志 |
|---|---|---|
| `node --experimental-strip-types --test 'tests/*.mjs'` | **69/69 通过** | `round8-final-unit.log` |
| `tsc -p tsconfig.round7.json` | exit 0 | `round8-final-tsconfig.round7.log` |
| `tsc -p tsconfig.round6.json` | exit 0 | `round8-final-tsconfig.round6.log` |
| Edge shim `E:\hotelmanage-round7-evidence\typecheck-edge\tsconfig.json` | exit 0 | `round8-final-typecheck-edge.log` |
| `node scripts/check-reconcile-sql.mjs` | 通过 | `round8-final-check-reconcile-sql.log` |
| `node scripts/check-round2-sql.mjs` | 通过 | `round8-final-check-round2-sql.log` |
| `node scripts/check-round3-audit-sql.mjs` | 通过 | `round8-final-check-round3-audit-sql.log` |
| `node scripts/check-round7-channel-sql.mjs` | 通过 | `round8-final-check-round7-channel-sql.log` |
| 生成样例 + 契约校验 | 通过 | `round8-final-fixtures-generate.log`、`round8-final-fixtures-contract.log` |
| `node scripts/check-round7-browser.mjs` | 通过（exit 0） | `round8-browser-round7.log` |
| `node scripts/check-round2-browser.mjs` | 通过（exit 0） | `round8-browser-existing.log` |
| `node --check public/app.js`、`public/travel-channels.js`、浏览器/新测试脚本 | 全部 exit 0 | 终端输出；`public/` 未改 |
| `git diff --check`、`git status --short -- public` | 通过 / 无改动 | 终端输出 |

说明：浏览器套件在本轮最终后端改动之后运行，运行期间 `public/` 未再变化；其后只新增了文档改动。单元测试在最后一次服务端代码改动后重新跑过。真实供应商回包、真实 OAuth、真实模型、真实 Supabase/Edge/RLS、生产迁移、Cloudflare 下的 SSE 缓冲与超时**均未验证**。

## 5. 旧测试调整说明（需要复审重点看）

为落实第八轮最终规则，修改了以下既有测试/脚本；均不是降低断言，而是把场景更新到新口径：

- `tests/round7-rework-pricing-isolation-regression.mjs`：客户 offer 白名单新增 `offer_id`、`bed_class`、`breakfast_count`、`cancellation_class`；携程客户行由断言 `reference_text === null` 改为允许脱敏摘要（仍断言无结构化价格/内部字段）。
- `tests/round7-rework-customer-labels-regression.mjs`：为已有 FlyBest/Directrate 用例补 `confirmedHotelProfiles`（Rosewood 的资格、集团与代码），以在“资格确认才自动调用”的新门控下保留原覆盖。
- `tests/round6-agent-tool-loop-regression.mjs`：FlyBest OAuth 用例补 `perks_eligibility=confirmed`（无 Sabre 编码）资料，继续覆盖 MyTour 身份解析链路。
- `tests/round2-sql-contract-regression.mjs`：迁移数量 17→18；`scripts/check-round2-sql.mjs` 未注册清单加入新迁移。
- `tsconfig.round7.json`：加入 `travel-room-match.ts`、`travel-identity.ts`、`travel-query-cache.ts`、`travel-quote-stream.ts`。
- 样例生成脚本与 8 个样例 JSON 同步了 `match_summary`、内部 `cache_hit`、`query_started.plan` 不带 cache 等最新字段。

## 6. 未完成 / 部分完成 / 需要协同

1. **酒店资料资格数据与录入 UI**：新字段目前没有管理界面；生产既有酒店资料默认 `unknown`，因此默认查询**不会**自动调用 FlyBest/Directrate。需要 Codex/运营按酒店补齐集团、代码、积分计划、权益/积分资格与核验时间后才会自动参与。内部明确点名 FlyBest 仍可调用（`not_applicable` 除外）；明确点名 Directrate 仍需集团信息。上线前建议先给获准样例酒店补资料。
2. **迁移尚未应用**：文件未执行、未部署；生产 `hotel_profiles` 是否存在需上线前核实。代码用 `select('*')` 并容忍缺列（按 `unknown` 处理），迁移前部署函数不会因缺列崩溃，但无法持久化新资格字段。迁移在表不存在时为 no-op。
3. **携程客户口径是显式解释**：实现为“客户默认/all 不调用；客户明确点名且渠道可用时调用，返回脱敏自然语言摘要，不产生结构化价格/客户报价”。若复审期望客户完全不可调用携程，需回退点：`travel-pricing.ts` 的 `travelChannelCustomerReferenceEligible`（去掉 ctrip 特例）、`index.ts` 客户酒店工具可用性、`travel-comparison.ts` 客户执行列表过滤及 `buildCustomerHotelOffer` 的 ctrip 分支，以及同步 `round7-rework-pricing-isolation` / `round8-stream-cache-ctrip` 测试与协议第 6 节。
4. **截断后的继续查看**：多渠道 12、单渠道 60 上限目前只有 `truncated` 与计数，尚无游标/下一页接口；前端“更多方案继续查看”需要后续接口或保持当前一次性摘要。
5. **费用与额度遥测**：到店费/度假村费的“已含/未含/未知 + 金额与币种”未做完整结构化扩展（仅 Directrate 的 `cashFees` 参与积分估值）。Directrate 供应商结果中已有 `credits_charged` 元数据，但本轮未把它汇总进渠道观测、未持久化实际扣点/剩余额度；FlyBest/SVAMI 未新增限频器（RollingGo 既有 QPS 限频保留）。
6. **缓存范围**：仅为进程内实例内存缓存，不跨实例、不持久化；直接 `travel_quote` 有 10 分钟短缓存，模型聊天路径 `ttlMs:0` 只做并发合并。权限、开关每次请求重新读取，但缓存结果本身不重验令牌。
7. **断线恢复**：SSE 没有事件重放/断点续传接口或临时结果存储；连接断开后客户端只能重新发起查询（会产生新的调用）。需求中“断线可恢复或退回最终快照”目前只做到最后事件为完整快照，重连重放未实现，需要结合 Codex 的 UI 方案决定是否补临时结果存储（并补归属/过期/权限测试）。
8. **意图路由**：酒店资料、设施、图片意图仍主要由现有模型工具提示和旧路由承担，本轮没有把它重构成独立意图 planner；渠道计划规则已在服务端共用，但“先查资料再补价”的完整意图路由仍需结合旧工具回归继续观察。
9. **真实环境验证**：LiteAPI/FlyBest/Directrate/携程/Trivago/Skiplagged/RollingGo 真实回包、真实 OAuth、真实模型调用、生产 Supabase/Edge/RLS 迁移、Cloudflare SSE 缓冲/超时与真实计费都未验证；样例与测试均为脱敏模拟。
10. **A11/A12 新 UI**：第 8 轮界面、响应式、客户预览/复制/导出和浏览器回归由 Codex 完成；DS 只确认既有 `public/` 未被改动且旧浏览器回归通过。

## 7. 上线顺序与回滚建议

1. 复审 `b4547d4..HEAD`，尤其第 5 节旧测试调整与第 6 节限制。
2. 生产先备份/确认 `public.hotel_profiles` 存在，再应用 `20261231120000_round8_hotel_intelligence.sql`（只增列、带默认值、无明显锁表风险；仍建议在变更窗口执行）。
3. 部署 `ai-accounting`（包含新模块）与相关函数；不改渠道默认开关、不新增授权、不初始化余额。
4. 为获准酒店资料补资格与代码字段，先以明确点名的样例验证 SSE、调用次数与客户隔离，再确认是否开启默认参与。
5. 观察一段时间内的渠道耗时、跳过原因、缓存命中与费用/额度记录；本轮新增 `planning`/`cache_hit`/`reason_code` 可供内部排查。
6. 回滚：回退函数到 `d462201` 或之前版本即可停止新 planner/SSE；数据库列是可空/有默认的纯增量，若确认无代码读取可执行 `ALTER TABLE public.hotel_profiles DROP COLUMN ...` 回滚（不影响历史业务数据），不强制回滚列也可与旧函数共存。迁移不回写历史数据。

## 8. 复审重点问题

1. 客户明确点名携程时返回脱敏自然语言摘要，是否符合第 2.1 节“用户明确指定时调用、摘要须脱敏”的口径（见第 6.3 条）。
2. FlyBest/Directrate 新资格字段默认 `unknown` 导致生产默认不自动调用，是否接受并要求运营/UI 尽快补数据。
3. `reference_groups` 的字段集合、客户版隐藏 `channel_id`/`price_basis`、只允许两个以上不同渠道是否满足前端需要。
4. 直接询价短缓存 10 分钟、模型路径 TTL 0 的取舍是否满足 A09/A10 与费用控制预期。
5. SSE 尚无断线重放，是否需要在本轮补临时结果存储；若补，需要归属校验、过期清理、权限测试以及不写回内部原文。
6. 为适配新规则修改的旧测试（第 5 节）是否保留了足够的原覆盖；尤其确认不是通过放宽断言掩盖回归。
7. 渠道配置读取失败时对所有渠道 fail-closed、以及旧单渠道工具/旧页面兼容是否保持；对应回归已通过。
