# 第八轮服务端 + UI 集成交接

更新时间：2027-01-01（Asia/Shanghai）。

> **给 GPT/Codex 的提示**
> 这是在 GPT 额度恢复之前，由 DS 主代理把已完成的 UI 分身成果与后端自审修复合并后的状态。经负责人授权，本分支已推送并合入 `main`，用于更新 GitHub Pages 前端网站；2027-01-01 已部署线上 `ai-accounting` **v73** 与 `admin-travel-channels` **v12**、应用增量迁移。负责人随后明确“付费和额度不是阻塞项，实现目标优先”，因此内部查询不再要求预存酒店资料/资格/积分代码：FlyBest、Directrate 已启用并设为默认参与，Directrate 自动解析酒店代码。FlyBest 查价现在按负责人提供的 MUSE 流程实现：SVAMI/MyTour `find_hotel` 查 Sabre 代码（重试、中英文/加城市名变体）→ FlyBest 直达 `sabre_hotel_rates_coded` → 逐条解析权益价/公开价、餐食、取消、税费、佣金；不再使用城市搜索 `sabre_hotel_search`（详见第 10.4 节）。**LiteAPI / Nuitée 与 Skiplagged 已按负责人要求整体移除**（详见第 10.5 节）。客户视图仍保留 FlyBest 权益资格确认与 Directrate 完全隐藏。**根本的“模型多轮直接调度各渠道 MCP”仍未实现，见第 10.2 节末段。**
> **2027-01-01 最新一轮（价格表 UI）**：酒店查价的卡片列表已替换为按渠道分区的价格表，代码提交 `d11494c`；生产 `ai-accounting` 当前 **v74**。每个渠道默认展示前 5 个方案、展开最多 20 个方案，详情紧贴当前行下方展开、取消列直接显示政策时间、积分按 410/1,000/330/250 基准测算并与同条件现金对比。完整实现、测试和已知边界见 [价格表 UI 交接](round8-price-table-ui-handoff.md)。下面的 v73/卡片和旧部署描述是前几轮历史记录。
> **2027-01-02 VIP / 普通用户积分分层**：现有客户账号升级为 VIP，可查看 Directrate 的安全积分兑换字段（“积分兑换”，不含估值、基准或同条件现金对比）和 FlyBest 的预计佣金；普通用户等级默认没有积分，也不显示 FlyBest 佣金。FlyBest 对两类客户仍按原报价展示权益价。数据库迁移为 `20270102110000_customer_vip_tier.sql`。实现、测试和部署见 [VIP 积分分层交接](round9-vip-points-handoff.md)；本文中“Directrate 对客户完全隐藏”的旧描述仅对普通用户继续生效。
> 工作目录为 `E:\hotelmanage-ui`；`round8-integration` 已合入 `main`，原 `round8-ui` 与 `round8-pricing` 分支保留不动。

## 1. 集成分支与提交

- 起点：`round8-ui@418dabb`（UI 交接文档提交；其父提交 `de174c7` 为第八轮界面实现）。
- 合入：`round8-pricing@c662ed4`（含后端实现、分身自审修复 `e07b9e5` 和服务端交接文档）。
- 合并提交：`6c9123f` `merge: combine round8 backend and UI for integration`（无冲突）。
- 本集成交接文档与后续协议适配的提交：`fix: integrate round8 UI with updated backend contract`（在 `round8-integration` 上）。
- **已推送到 `origin/round8-integration`，并经负责人授权合并到 `main` 并推送**，以更新 GitHub Pages 前端网站。`round8-ui` 已存在于 `origin/round8-ui`（`418dabb`）；`round8-pricing` 仍为本地分支，但其提交已包含在合入 `main` 的 `round8-integration` 中。**在价格表 UI 替换前，2027-01-01 已部署线上 `ai-accounting` v73、`admin-travel-channels` v12 并应用增量迁移；11 条既有酒店资料保留，除广州瑰丽权益资格改为 `confirmed` 外其余资格仍为 `unknown`；当前仅保留 8 个渠道：道旅 RollingGo、Trivago、SVAMI/MyTour、FlyBest、Directrate、携程问道、Kiwi、Viator；LiteAPI / Nuitée 与 Skiplagged 已从渠道目录、适配器、调度、模型工具、管理端和前端移除，生产渠道设置行已删除且 `LITEAPI_API_KEY` secret 已 unset（详见第 10.5 节）。内部查询的资格/代码/资料门槛已按负责人要求移除（详见第 10 节）。当时 `main` 最新代码提交为 `9799d41`，Pages 已发布当时前端（`round8-quote-model.js` 的 `Last-Modified` 为 2026-12-31 18:10:14 UTC，已移除两个渠道的展示映射）。价格表 UI 之后当前最新代码提交为 `d11494c`、`ai-accounting` v74；本次 Pages 部署重试和后续状态见[价格表 UI 交接](round8-price-table-ui-handoff.md)。**
- `round8-integration` 基于 `round8-ui`，因此包含完整 UI 改动与所有服务端改动；两个原分支没有删除或改写。

## 2. 合并后补充的后端契约适配

UI 分支基于较早的 `d462201` 协议开发；合入后端自审修复后，服务端新增了几项安全字段与比较组语义。UI 主体已能处理参考组/严格组和 `offer_id`，我补了以下小范围适配，均只改前端/前端测试：

| 文件 | 补充 |
|---|---|
| `public/round8-quote-model.js` | 客户版每行保留白名单内的 `match_summary`（数量、关键词命中/回退、本地截断、`upstream_truncated`），并补 `on_request` 标记和组内 `row_id` 白名单；参考摘要将 `on_request` 显示为“需人工确认”。 |
| `public/round8-quote-ui.js` | 读取每行 `match_summary`：供应商声明截断时显示“供应商提示其返回方案已截断”；渠道关键词回退以服务端 `keyword_matched=false/fallback_used=true` 为准，同时保留原有房型文字兜底判断。 |
| `scripts/check-round8-browser.mjs` | 增加 `match_summary` 关键词回退与供应商截断的真实浏览器断言；结果 JSON 的 `branch` 改为可读取 `ROUND8_BRANCH` 环境变量，默认仍为 `round8-ui`。 |
| `tests/round8-quote-modules.test.mjs` | 增加客户版 `match_summary` 白名单（不泄漏 `channel_id`/`planning`/`token`）、`on_request` 参考标记保留与参考摘要断言。 |
| `output/round8-ui/round8-browser-results.json` | 记录本次集成分支重跑的结果；分支字段标明 `round8-integration`。20 张截图沿用 UI 最终版（重跑未产生二进制差异）。 |

服务端新协议与 UI 的兼容行为：

- 客户版 `comparable_groups` 现在可以非空；UI 的严格组区域本来就从 `comparable_groups` 独立渲染，不依赖该组 offer 是否出现在首屏 `rows[].offers` 中，因此能展示完整比较组。
- 严格/参考组基于全部匹配分组计算，组内 offer 可能不在首屏 12 条；UI 的 `renderStrictGroups` / `renderReference` 直接渲染组内对象，组内报价带 `offer_id`/`row_id`，可继续定位。
- 客户版 `match_summary` 属于协议安全白名单，现在经过客户裁剪后仍保留在 UI 模型中；`channel_id`、`planning` 等内部字段仍被移除。
- 参考组新增 `on_request` 标记现在在客户版筛选白名单中保留并显示为“需人工确认”；沙盒仍不从客户版透出。
- `upstream_truncated` 与本地 `truncated` 是两种不同提示：前者是供应商声明自己截断，后者是本地展示截断。

## 3. 集成分支验证结果

环境：Windows、Node `v24.22.3`、Microsoft Edge、`playwright-core 1.66.1`、`@electric-sql/pglite 0.6.4`、`typescript 5.9.3`。未提交 `node_modules`。

日志目录：`E:\hotelmanage-round7-evidence\round8\`。

| 检查 | 结果 | 日志/证据 |
|---|---|---|
| 合并后完整 Node 测试（含 UI 模块测试与 5 组后端新增回归） | **70 / 70 通过** | `round8-integration-unit-2.log` |
| 集合适配后单测（UI module test） | 1 / 1 通过 | 同上/终端 |
| `tsc -p tsconfig.round7.json` | exit 0 | `round8-integration-typecheck-round7.log` |
| `tsc -p tsconfig.round6.json` | exit 0 | `round8-integration-typecheck-round6.log` |
| Edge shim typecheck | exit 0 | `round8-integration-typecheck-edge.log` |
| `check-reconcile-sql`、`check-round2-sql`、`check-round3-audit-sql`、`check-round7-channel-sql` | 全部 exit 0 | `round8-integration-check-*.log` |
| 第八轮浏览器回归（合入最新后端样例 + 本次契约适配） | **通过，9 组场景** | `round8-integration-browser-round8-2.log` |
| 第七轮浏览器回归 | 通过 | `round8-integration-browser-round7-2.log` |
| 既有全量浏览器 E2E | 通过 | `round8-integration-browser-existing-2.log` |
| 前端脚本语法检查（`round8-quote-model.js`、`round8-quote-ui.js`、`round8-quote-stream.js`、`check-round8-browser.mjs`、`app.js`） | exit 0 | 终端输出 |
| 结果 JSON 与截图 | 20 张截图 + 最新结果 JSON | `E:\hotelmanage-ui\output\round8-ui\` |

浏览器回归仍是**真实前端 + 本地确定性测试桩**（Supabase、`ai-accounting` fetch 流、时钟），不是真实供应商、真实 JWT/CORS/SSE 或生产数据库验证。最新结果 JSON 约为：首条到达→可选择 19.5 ms、最终事件到达→最终卡可见 19.8 ms、模拟超时中止约 907 ms；这些是本地合成网络的上界样本，不代表真实供应商时延。

## 4. 复现命令

```powershell
$node = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
Set-Location E:\hotelmanage-ui

& $node --experimental-strip-types --test 'tests/*.mjs'
& $node node_modules/typescript/bin/tsc -p tsconfig.round7.json
& $node node_modules/typescript/bin/tsc -p tsconfig.round6.json
& $node scripts/check-reconcile-sql.mjs
& $node scripts/check-round2-sql.mjs
& $node scripts/check-round3-audit-sql.mjs
& $node scripts/check-round7-channel-sql.mjs
$env:ROUND7_EVIDENCE_DIR = 'E:\hotelmanage-round7-evidence\round8'
& $node scripts/check-round7-browser.mjs
& $node scripts/check-round2-browser.mjs
$env:ROUND8_BRANCH = 'round8-integration'
& $node scripts/check-round8-browser.mjs
```

## 5. 现在的状态与仍需做的事

已完成、可交给 GPT/Codex 复审的部分：

1. 后端第八轮实现与分身自审修复（`round8-pricing` 的两个提交）。
2. UI 第八轮实现、20 张截图、UI 交接单（`round8-ui@418dabb`）。
3. 两端已在 `round8-integration` 合并，当时 70/70 单测、三套 typecheck、四组 SQL、三套浏览器回归全部通过；该分支已推送并合入 `main`，用于前端网站测试。渠道修复后新增跨语言身份回归，当前单测为 71/71。
4. 新协议的客户 `match_summary`、`on_request` 参考标记、供应商截断提示已在 UI 侧适配并有测试。
5. 2027-01-01 线上测试后的补充修复：旧后端 400 文本校验响应会回退到旧 AI 对话；城市字段不再显示/不要求用户填写，新搜索由 AI 解析城市和酒店（详见第 7 节）。
6. 2027-01-01 生产部署：初始部署 `ai-accounting` v60、`admin-travel-channels` v5，随后经第二轮升至 v61/v6、第三轮升至 v63/v8，最终经早餐识别与内部摘要隔离修复升至 **v65/v9**；`20261231120000_round8_hotel_intelligence.sql` 已应用并记录在生产迁移历史中（详见第 8、9、10 节）。

上线前仍需完成/确认：

1. **渠道配置与真实联调**：生产 `travel_channel_settings` 中 `flybest`、`directrate` 为 `preference_configured=true, enabled=true, is_default=true`；`rollinggo/trivago/mytour` 未保存偏好、按服务端默认启用/参与；`ctrip` 未启用；`liteapi` 与 `skiplagged` 的渠道设置行已删除。广州瑰丽两条重复资料的 `perks_eligibility` 已设为 `confirmed`（依据其 FlyBest 单次试查成功，`eligibility_verified_at=2026-12-31 15:20:27 UTC`），`points_eligibility` 仍为 `unknown`；其余酒店资料资格均为 `unknown`、代码为空。内部查询已不再以这些资格/代码为前置（Directrate 自动解析代码，FlyBest 走上行 SVAMI 查号）；客户视图仍保留 FlyBest confirmed 门槛与 Directrate 隐藏。2027-01-01 已用真实浏览器完成广州粤海喜来登与广州瑰丽两条线上实测（详见第 10.3 节）。
2. **真实后端端到端联调**：`ai-accounting` v65 已部署，已用真实账号、真实模型、真实渠道完成上述两条 AI 对话查价实测；`travel_quote` 直连 SSE 在 Edge/Cloudflare 下的缓冲与断开、真实渠道调用次数与费用、真实 OAuth/API Key 的完整验证仍待持续观察。
3. **生产迁移状态**：`20261231120000_round8_hotel_intelligence.sql` 已于 2027-01-01 应用，生产 `hotel_profiles` 从 12 列增至 21 列，11 条既有资料保留，两个 CHECK 与 `round8_hotel_profile_verification_guard` 触发器存在，迁移历史版本记为 `20261231120000`。新资格/代码字段仍只能由 service-role 管理接口写入，不能由浏览器直写；实际 RLS/角色权限需要在真实账号写入测试中继续观察。
4. **真实素材**：真实字体、真实酒店/房型图片及其 CSP/授权链接、真实 CDN 失败回退未验证。
5. **UI 专项缺口**（仍见 UI 交接单）：A03 MASON PATTAYA 干扰样例、A04 4 份早餐/床型专用 fixture 未由 UI 现场验证；复制/导出按钮未做剪贴板端到端断言；既有 AI 录单/附件/草稿确认/机票/活动只由既有测试覆盖，新增脚本未逐项重测。
6. **后端残留**：SSE 断线重放/临时结果存储未实现（UI 会标记不完整并保留已返回行，不自动重试）；没有“继续查看”分页接口；LiteAPI 50+ 酒店可能被供应商强制降档；Directrate 实际扣点/剩余额度与到店费未完整遥测；旧单渠道工具只做了默认参与门控。
7. **视觉复审**：最终视觉与移动端精修仍由 Codex/负责人按真实字体、图片和真实数据复核；本次集成分支只做了协议适配与回归，不代表设计终审。

## 6. 回退

- 回退整个集成分支：不要使用 `round8-integration` 合并到 main；`round8-ui@418dabb` 与 `round8-pricing@c662ed4` 原分支仍可独立使用。
- 只回退本次协议适配提交：`git revert <集成适配提交>`；UI 主体与后端实现保留。
- 只回退 UI 实现：在 `round8-ui` 上回退 `de174c7`（随后回退文档提交），或由集成负责人在合并提交上反向回退；不要只删新 JS/CSS 而保留 `index.html` 引用。
- 后端回退参考 `round8-review-handoff.md` 与 `round8-self-review.md`；迁移是纯增量，但含 CHECK/触发器，回滚时按交接文档处理。

## 7. 2027-01-01 线上测试后的修复

前端发布后，真实网站上直接询价暴露了两个兼容问题，均已修复并推送 `main`：

1. **旧后端不识别 `travel_quote`**：生产旧的 `ai-accounting` 把请求当成普通文本，返回 400“请输入 1 到 2000 字的内容”。前端现在把这种旧后端响应也识别为“直接询价接口尚未上线”，自动回退现有 AI 对话查价，不再把该文本错误显示成查价失败。
2. **城市不应要求用户填写**：移除查价表单里的可见“城市”输入（保留隐藏内部值用于刷新/已定位场景）。新搜索未解析出城市时，前端将“广州瑰丽”等自然语言请求交给 AI 对话，由模型识别城市与酒店后再调用查价工具；仅当城市已由已有结果/刷新流程确定时，才直接调用 `travel_quote` SSE。表单文案也改为“城市由 AI 自动识别”。

补充验证（`main` 上）：

- Node 全套测试：70/70 通过（`main-city-ai-unit-2.log`）。
- 第八轮浏览器回归：新增“旧后端 400 回退”和“无城市字段时表单转 AI 对话、用户消息不重复”场景，全部通过（`main-city-ai-browser-3.log`）。
- 第七轮浏览器回归与既有全量浏览器 E2E：通过（`main-city-ai-browser-round7.log`、`main-city-ai-browser-existing.log`）。
- 前端语法检查（`round8-quote-ui.js`、`app.js`、回归脚本）：exit 0。

生产后端已于 2027-01-01 部署，详见下一节。

## 8. 生产部署记录（2027-01-01 第一轮）

> 本节记录当天的初始部署。随后按负责人真实测试反馈修复了渠道配置保存、酒店资料重复匹配和跨境酒店名匹配问题；最新函数版本、渠道开关与广州瑰丽资格状态见第 9 节。

- **项目**：`hotel-operations`（ref `onomizgpzhqrmiuqeikf`，Supabase 线上项目）。
- **函数**：用 Supabase CLI（`C:\Users\Administrator\AppData\Local\supabase\supabase.exe`，登录由负责人完成）执行 `functions deploy ai-accounting --use-api --remote=onomizgpzhqrmiuqeikf --yes`。结果 **ACTIVE v60**，更新时间 2026-12-31 16:15:43 UTC（北京时间 2027-01-01 00:15:43）。所有新模块（`travel-quote-stream.ts`、`travel-room-match.ts`、`travel-identity.ts`、`travel-query-cache.ts` 等）均随函数上传。
- **迁移**：`db push --dry-run` 的直连数据库失败（连接被中断），改用 `supabase db query --file supabase/migrations/20261231120000_round8_hotel_intelligence.sql --remote=onomizgpzhqrmiuqeikf --yes` 成功执行；随后把版本 `20261231120000`、名称 `round8_hotel_intelligence` 记录到 `supabase_migrations.schema_migrations`（`created_by=ds-agent`，`statements` 留空）。
- **迁移核对（只读查询）**：`hotel_profiles` 原有 12 列 + 新 9 列；`points_eligibility`/`perks_eligibility` 默认 `unknown`；两条 `confirmed` 必须有 `eligibility_verified_at` 的 CHECK 存在；`round8_hotel_profile_verification_guard` 触发器存在；已有 **11 条**资料全部保留且两条资格均为 `unknown`。
- **未改动**：没有改 9 个渠道的启用/默认状态或授权，没有补酒店资格/代码，没有写订单、流水、会话或历史消息。
- **当前线上配置现状**：`travel_channel_settings` 的 9 行 `preference_configured` 均为 `false`，生效状态使用服务端默认值：默认现金渠道（RollingGo/Trivago/Skiplagged，视环境开关与凭据）可参与，FlyBest/LiteAPI/Directrate/Ctrip 默认不自动参与。11 条 `hotel_profiles` 的新资格字段均为 `unknown`，因此 FlyBest/积分要按需由管理员补充资格并开启默认参与。
- **证据日志**：`E:\hotelmanage-round7-evidence\round8\deploy-ai-accounting.log`、`apply-round8-migration.log`、`db-push-dry-run.log`。

## 9. 线上测试后的渠道与酒店匹配修复（2027-01-01 第二轮）

负责人用真实网站测试“广州瑰丽”后反馈：只看到道旅返回结果，Trivago/Skiplagged 都提示未匹配到目标酒店，FlyBest 与 LiteAPI 一直显示已停用，管理员页面点启用也不生效。排查结论与处置如下：

### 9.1 根因

1. **渠道开关没有真正保存**：生产 `travel_channel_settings` 的 9 行 `preference_configured` 仍全为 `false`，`admin_audit_logs` 只有 `travel_channel_tested`，没有任何 `travel_channels_updated`。原渠道管理页的“保存渠道设置”按钮位于 9 张渠道卡片的最底部且不固定；点开关只会改变页面草稿，不点底部保存就不会提交。此外“启用”只表示允许调用，普通查价要自动参与还必须打开“默认参与比价”，FlyBest/LiteAPI 默认都是关闭/非默认参与。
2. **FlyBest 的默认参与还受酒店权益资格约束**：服务器设计为未确认权益资格的酒店不自动调用 FlyBest；生产 11 条资料资格均为 `unknown`。
3. **重复的酒店资料行让整份资料无法匹配**：`hotel_profiles` 主键是 `(user_id, match_key)`，同一家“广州瑰丽酒店”被保存成两行（match_key 分别为含“广州瑰丽”和“广州瑰丽酒店”，`provider_id` 同为 `1085956`）。原 `findConfirmedHotelProfile` 遇到两个匹配行就按“不唯一”返回空，导致权益资格、Sabre 代码、酒店编号都取不到。另外资料城市是“广州”，工具可能传英文 `Guangzhou`，原城市兼容判断只做字符串直接比较，也会匹配失败。
4. **境外渠道返回英文酒店名，中文查询无法匹配**：Trivago 返回 1 家住宿、Skiplagged 返回城市前 100 家，但返回名是 “Rosewood Guangzhou”，用中文“广州瑰丽酒店”按名称匹配得分为 0，所以提示“未匹配到目标酒店”。LiteAPI 与 FlyBest（经 MyTour 解析身份）存在同样问题。
5. **LiteAPI 误用了道旅酒店编号**：`hotel_profiles.provider_id` 由酒店资料库通过 RollingGo 写入，原代码把它当作 LiteAPI 的 `providerHotelId` 传入；它并不是 LiteAPI 自己的酒店 ID，可能导致错误匹配。已停止跨供应商复用。

### 9.2 代码修复（`main` 提交 `2115b93`）

- **前端渠道管理**：保存栏改为吸底固定（sticky），有未保存改动时显示改动数量，保存失败直接在保存栏显示错误；“已停用”改为“未启用”，并补充“启用 / 默认参与比价 / 保存才生效”的说明与悬浮提示。管理员页面顶部说明同步更新。
- **服务端渠道状态文案**：`disabled` 显示为“未启用”；对默认关闭但可用（非管理员停用）的渠道补充“尚未启用（需管理员打开启用和默认参与比价并保存）”的原因说明。这只是文案修复，不改变“适用/启用/默认参与/已授权是四件事”的选择规则。
- **酒店资料去重匹配**：同一 `provider_id`（无编号时按城市+英文名/中文名）的别名行合并为一份资料；不同编号或不同城市的同名酒店仍拒绝合并；任一别名行已确认的权益/积分资格视为酒店级确认，未知行视为未填写；代码字段只有唯一一致值才合并。资料查询城市为英文而资料城市为中文时，允许用已验证的英文酒店名（如 “Rosewood Guangzhou”）确认城市；无关城市仍拒绝（例如查询 `Shenzhen` 不会因中文名含“广州”而匹配）。
- **跨语言酒店名匹配**：新增 `hotelNameCandidates` / `bestHotelNameMatchScore` / `pickSupplierHotelName`。当用户查询为中文且资料有英文名/别名时，Trivago、LiteAPI 用英文名请求，Skiplagged 用别名匹配，FlyBest 的 MyTour 身份解析使用英文名；匹配时同时接受原始中文名、英文名和资料别名。房型/物业类型语义（府邸 vs 酒店）的既有拒绝规则保留。
- **LiteAPI 身份**：不再把 RollingGo 的 `provider_id` 作为 LiteAPI 的酒店编号；仍支持调用方明确提供 LiteAPI 自己的编号（类型与函数能力保留）。
- **新增回归**：`tests/round8-multilingual-identity-regression.mjs` 覆盖重复别名资料合并、不同酒店/城市拒绝合并、中英文城市识别、跨语言名称匹配、Trivago/Skiplagged/LiteAPI/FlyBest 适配器及完整比价路径。

### 9.3 本轮验证

- Node 全套：**71/71 通过**（`main-channels-fix-unit.log`）。
- TypeScript：`tsconfig.round7.json`、`tsconfig.round6.json`、Edge shim 三套 typecheck 均 exit 0。
- 第八轮浏览器回归：全部通过（`main-channels-fix-browser-round8.log`）。
- 第七轮浏览器回归：全部通过，新增“保存栏计算样式为 sticky”的断言（`main-channels-fix-browser-round7-2.log`）。
- 按线上数据本地模拟规划（只读）：在启用 FlyBest/LiteAPI 并确认广州瑰丽权益资格后，默认查询选中 RollingGo、Trivago、Skiplagged、FlyBest、LiteAPI；Directrate 与 Ctrip 保持跳过；FlyBest 需要 MyTour 作为身份辅助渠道。尚未用真实用户 JWT 在线上直接触发这 5 个渠道，真实供应商的最终返回取决于当日房态、价格与接口可用性。

### 9.4 生产部署与数据变更

- **函数**：`ai-accounting` 升至 **v61**（2026-12-31 16:48:11 UTC），`admin-travel-channels` 升至 **v6**（2026-12-31 16:48:18 UTC）。
- **渠道开关**：按负责人反复测试“启用 FlyBest/LiteAPI”的实际意图，服务端通过 `db query` 写入 `flybest` 与 `liteapi` 的偏好：`preference_configured=true, enabled=true, is_default=true`。其余渠道行未改；Directrate/Ctrip 仍保持关闭。脚本见 `E:\hotelmanage-round7-evidence\round8\apply-channels-fix.sql`、`apply-channels-fix.log`。
- **酒店资格**：把广州瑰丽酒店的两条重复资料（同一 `provider_id=1085956`）的 `perks_eligibility` 设为 `confirmed`，`eligibility_verified_at` 取 FlyBest 单次试查成功时间 `2026-12-31 15:20:27.393931 UTC`（审计日志 `travel_channel_trial` status=ok 的同一时刻）；`points_eligibility` 仍为 `unknown`，积分渠道不会因此自动调用。其他酒店未改。该变更写入了 `admin_audit_logs`（`travel_channels_updated`，`source=ds-round8-channels-fix`）。
- **仍待确认**：LiteAPI 现在会默认参与每次酒店查询，可能产生供应商净价接口调用/费用；如不需要，管理员可在渠道管理里关闭其“默认参与比价”或“启用”并保存。FlyBest 对其他酒店仍需要先确认权益资格才会自动参与；本次只为广州瑰丽确认。真实账号的完整回归仍需负责人刷新页面后复测。

> 随后负责人明确：付费渠道、额度、积分成本由负责人承担，不再是实现目标的阻塞项。第 9 节中“仍需先确认权益资格/积分资格/酒店代码”的限制已在第 10 节按此指示调整，当前生产状态以第 10 节为准。

## 10. 目标优先改造（2027-01-01，第三轮）

负责人对真实使用的反馈是：AI 在 Supabase 里只会填固定条件字段，酒店英文名/国家/城市/集团识别、渠道调用和结果理解都被后端门槛卡住；广州瑰丽应不查积分，广州粤海喜来登应自动查出积分；FlyBest 即使只有文字摘要也应展示；早餐筛选不应把 FlyBest 或未知信息静默丢掉。随后负责人明确“付费渠道这些问题是我花钱的问题，你们做的是实现目标”。本轮据此做了以下改造。

### 10.1 代码提交

- `2115b93` `fix: persist channel switches and match international hotel names`：渠道保存栏吸底、真实/对客渠道名映射、重复酒店资料合并、中文城市/英文酒店名跨语言匹配、LiteAPI 不再误用 RollingGo 的 provider id。
- `9d5416d` `feat: let AI query FlyBest and points without pre-saved hotel gates`：移除内部查询的 FlyBest/Directrate 资格与预存代码门槛；Directrate 自动解析酒店代码；新增 `hotel_name_en` 工具参数；LiteAPI 国家默认 CN；管理端摘要/看板使用真实渠道名；FlyBest 文本早餐参与筛选；筛选前/后数量与脱敏历史占位修复。
- `78d939d` `fix: resolve FlyBest codes via its search and reject loose Skiplagged matches`：FlyBest 在 MyTour 缺覆盖时回退到 FlyBest 自带 `sabre_hotel_search`（解析其文本行中的 Sabre 酒店/连锁码）；Trivago/Skiplagged 名称匹配阈值收紧到 0.9，避免把“中国大酒店”等相似名误认为目标酒店。
- `63064f6` `fix: reject Skiplagged near-matches and parse English double-breakfast text`：补交 `travel-keyless-providers.ts` 的 Skiplagged 0.9 阈值（`78d939d` 当时漏提交该文件）；早餐识别新增英文 “breakfast for up to two / two breakfasts” 等写法（FlyBest 原始摘要为 “INCLUDES BREAKFAST FOR UP TO TWO REGISTERED GUESTS”）。
- `a47f9fb` `fix: keep marked-up customer quotes out of internal AI summaries`：`travel-public.ts` 的 `travelToolResultForModel` 删除 `customer_quotes`，模型不再同时看到内部 rows 与对客加价报价；前端仍收到原始 `customer_quotes` 供员工预览客户报价；`app.js` 内部摘要补充真实渠道名映射（如 “奢隐参考价→道旅 RollingGo 参考价、海外公开价渠道→Trivago、权益价渠道→FlyBest、另一公开价渠道→Skiplagged”）。
- `b5a642e` `feat: follow MUSE FlyBest flow via SVAMI and parse rate plans`：按负责人提供的 MUSE 流程重写 FlyBest：SVAMI/MyTour `find_hotel` 查号并重试/切换名称形式，移除 FlyBest 城市搜索 `sabre_hotel_search`；把 `sabre_hotel_rates_coded` 的文本逐条解析成结构化方案（权益价/公开价、方案名、房型床型、餐食/双早、取消/截止时间、税费拆分、外币 CNY 估算、8%/9% 预计佣金）；前端显示内部方案名。
- `50ab971` `fix: cap SVAMI identity retries for FlyBest lookups`：每个名称 2 次尝试、8 秒超时、整体 30 秒上限，避免 SVAMI 挂起拖死整次查询。
- `7298347` `fix: keep FlyBest perks lookup within its ten-row limit`：实测 FlyBest `perks_top_n` 最大 10，传 50 会返回 422；改为 10。
- `5e22fb1` `fix: reject same-city SVAMI near matches for FlyBest`：SVAMI 对“中文名+城市”会返回同城酒店列表，旧 0.85 分把“Four Seasons Hotel Guangzhou”误当作广州粤海喜来登的代码；FlyBest 查号门槛提到 0.9，四季不再被匹配。
- `a796a85` `fix: show SVAMI/MyTour instead of internal identity label`：内部摘要/失败行把重复的“酒店身份渠道”映射为 `SVAMI/MyTour`。
- `c3cb46e` `feat: apply 9% commission to full-prepayment FlyBest quotes`：订单草稿和文字摘要路径也按同一“全款 9%、其余 8%”规则估算佣金。
- `82f232d` `fix: ignore advisor commissions in all FlyBest formats`：结构化 JSON 返回中的 `commission` 字段也一律不引用（不只文本路径），FlyBest 只使用系统按税前基数计算的 8%/9% 预估；相关旧测试改为断言顾问佣金被忽略。

### 10.2 现在的规则

- **AI 工具**：`compare_travel_hotels` 支持 `hotel_name_en`；内部提示要求能量集团时传 `directrate_chain`，即使使用者没有单独说“积分”；内部回答使用真实渠道名：道旅 RollingGo、Trivago、FlyBest、Directrate、携程问道；普通用户仍使用 MD 规定的对客名称。
- **内部渠道门槛**：内部（管理员/有 `travel.raw_price` 的员工）默认查询不再要求 FlyBest 权益资格或 Directrate 积分资格已 pre-confirmed，也不再要求预存 Directrate 酒店代码；只要渠道已启用/可用且管理员设为默认参与，就可调用。`not_applicable` 仍跳过；FlyBest 的儿童/多间房不支持条件仍直接返回缺输入，不减少人数/间数。客户视图仍要求 FlyBest confirmed 且永不调用 Directrate。
- **Directrate 自动代码解析**：当内部查询选中 Directrate 且模型传了集团（如 `marriott`），适配器先调用 Directrate 的 `hotels` 工具（按酒店英文名/城市），按名称相似度匹配候选的 `hotel_code`，再调用 `award`；无合适候选/多个相近候选时明确返回缺输入，不猜代码。该操作会消耗 Directrate credits（负责人已明确接受）。
- **FlyBest 身份解析（MUSE 流程）**：先调 SVAMI/MyTour 的 `find_hotel`，`q` 填酒店名（英文名优先，如 “Park Hyatt Kyoto”），从 `gds.sabre`（如 `RW 324222`）拆 `chain_code`/`hotel_code`；断连或空结果重试，并依次尝试英文名、资料别名、中文原名和“名称, 城市”形式，整体最多约 30 秒。**不再调用 FlyBest 城市搜索 `sabre_hotel_search`**（它只返回城市前 40 家，指定酒店常被截断）。实测 SVAMI 对“广州粤海喜来登酒店”的中英文名称/加城市变体都查不到代码，因此按 MUSE 的兜底如实返回“未解析到代码/无法确认 FlyBest 权益价”，不猜代码。
- **语言与身份**：模型提供 `hotel_name_en` 作为英文/国际名；后端合并资料别名与该名称；资料查询中文城市对英文城市/英文名用已验证名称做兼容。
- **早餐/筛选**：FlyBest 文字摘要中的“含双早/含双人早餐”及英文 “breakfast for up to two” 会解析为结构化早餐数 2，参与“双早”筛选；未返回早餐/床型的渠道在对应筛选条件下不展示，并显示筛选说明；页头在筛选时显示“筛选前”，并把有积分的渠道数与现金渠道数分开显示（如“4 家渠道有报价（含积分）”“共 3 家现金渠道 · 5 种房型 · 14 个方案”）。
- **模型上下文隔离**：`travelToolResultForModel` 除供应商安全字段外还删除 `customer_quotes`；内部 AI 摘要只用内部 rows，避免再次出现“看板显示道旅 RollingGo ¥2,615 券前价、摘要却引用 +7% 对客价 ¥2,798.05”的混用。对外（普通用户/客户视图）仍只拿到对客脱敏数据，不受影响。
- **展示**：Round 8 看板、失败行、跳过说明和 AI 摘要中的内部渠道名映射为真实品牌；图片/客户安全字段和客户版本的对客名称映射不变。红色脱敏历史显示“历史报价已隐藏”提示，不再画成“当前没有可用且已启用的默认渠道”的空看板。
- **未变**：只读/禁止预订支付、登录与权限、客户脱敏、渠道启用/授权仍保留。**仍未完成的根本改造**：目前模型仍是调用 `compare_travel_hotels` 这一个工具，再由后端适配器访问各 MCP；并没有把各渠道 MCP 的只读工具直接暴露给模型做任意多轮调度。本轮是去掉了错误的前置门槛并允许模型提供更完整的酒店身份/集团信息；要完全达到 MUSE/本地 AI 那种自由调用，需要下一阶段把只读工具或通用白名单代理开放给模型。

### 10.3 验证与生产状态

- Node 全套：**69/69 通过**（渠道清理后最终日志 `remove-channels-unit-final.log`；移除前为 72/72）；`tsconfig.round7.json`、`tsconfig.round6.json` 两套 typecheck 均 exit 0；Round 8 浏览器回归通过（`remove-channels-browser-round8-2.log`）；Round 7 浏览器回归通过（`remove-channels-browser-round7-2.log`）。`tests/round9-flybest-muse-regression.mjs` 已并入全量测试；LiteAPI 的三个专用回归文件随渠道一起删除。
- 生产函数：`ai-accounting` **v73**（2026-12-31 18:09:45 UTC），`admin-travel-channels` **v12**（2026-12-31 18:09:52 UTC）；当前 main 最新代码提交为 `9799d41`（其后仅有本轮文档提交），Pages 已发布最新前端（`round8-quote-model.js` 的 `Last-Modified` 2026-12-31 18:10:14 UTC，两个渠道的展示映射已移除；`app.js` 仍保留 `SVAMI/MyTour` 映射）。
- 渠道开关（`travel_channel_settings`）：`flybest`、`directrate` 为 `preference_configured=true, enabled=true, is_default=true`；`rollinggo/trivago/mytour` 仍未保存偏好，按服务端默认启用/参与；`ctrip` 未启用；`liteapi`、`skiplagged` 行已删除，`LITEAPI_API_KEY` 已从生产 secrets unset。
- 酒店资料：广州瑰丽两条重复资料 `perks_eligibility=confirmed`、`eligibility_verified_at=2026-12-31 15:20:27.393931 UTC`，`points_eligibility=unknown`；其他酒店资格仍为 `unknown`，未批量修改。
- **真实浏览器实测（Edge，负责人真实账号，北京时间 2027-01-01）**：
  - **01:24（v62 时期，旧前端）广州粤海喜来登**、2027-01-10 至 2027-01-11、1 间 2 成人、未额外提“积分”：模型自动传出 `hotel_name_en="Sheraton Guangzhou Hotel"`、`city="Guangzhou"`、`country="CN"`、`directrate_chain="marriott"`，Directrate 返回 **47,000 分/晚**；当时 FlyBest 仍因 MyTour 无覆盖而失败、Skiplagged 误匹配“中国大酒店”（AI 已识别排除）。
  - **01:33（v63，新前端）广州粤海喜来登复测**：FlyBest 经自身 `sabre_hotel_search` 回退成功，返回文本摘要（约 CNY 1,399.20，1 King/城景/入住前 1 天可取消）；Skiplagged 正确显示未匹配；Directrate 仍自动查出 **47,000 分/晚**（万豪，标准积分房，剩 1 间）；页面显示“4 家渠道有报价（含积分）：道旅 RollingGo、Trivago、FlyBest、Directrate”“共 3 家现金渠道 · 5 种房型 · 14 个方案”，折叠条“其他 4 个房型（含 Trivago、FlyBest）9 个方案”。模型自主传的 `hotel_name_en`、`directrate_chain` 与内部真实渠道名均由 `assistant_tool_calls` 与页面对照确认。
  - **01:36（v64）广州瑰丽**、2027-01-10 至 2027-01-11、1 间 2 成人：3 家渠道有报价：道旅 RollingGo、Trivago、FlyBest；Directrate 因未确认集团未查询（正确，无积分）。点击“双早”后显示 `筛选结果：1 个方案 · 1 家渠道 · 1 种房型`，出现 FlyBest“权益价摘要（未结构化）”、餐食“双早”。该次 AI 摘要曾错误引用对客加价（¥2,798.05）与对客渠道名，定位为 `customer_quotes` 泄漏给模型，随后 `a47f9fb` 修复。
  - **01:38（v65，摘要隔离后）广州瑰丽复测**：AI 摘要恢复内部价格与真实渠道名：道旅 RollingGo 参考价 **¥2,615/间夜起**（券前参考价，不含早、不可免费取消；另有约 ¥2,789 起可免费取消档）；Trivago ¥2,547 起（房型/早餐/税费口径未返回）；Skiplagged 未匹配；FlyBest 文本摘要约 ¥3,358.08 含税含费/晚（King Bedroom，含双早、WiFi、升级、可免费取消至 2027-01-09 16:00）；LiteAPI / Nuitée 为沙盒凭据；Directrate 未查询；携程问道未启用。左侧看板“3 家渠道有报价：道旅 RollingGo、Trivago、FlyBest”“共 3 家渠道 · 11 种房型 · 14 个方案”，AI 摘要与看板价格一致。
  - **01:52（v67）广州瑰丽**：线上首次返回 FlyBest 失败；定位为 `perks_top_n: 50` 被 FlyBest 以 422 拒绝（最大 10）。`7298347` 修复。
  - **01:54（v68）广州瑰丽复测**：FlyBest 现在返回 18 条结构化方案（7 条顾问权益价、11 条公开价）。AI 摘要能区分 **ELITE FLEXIBLE RATE 权益价 ¥3,358.08** 与 **FLEXIBLE RATE 公开价同为 ¥3,358.08**，列出含双早、含税、2027-01-09 16:00 前免费取消、每日双人早餐/免费 WiFi/视房态升级/欢迎礼遇；更高权益价约 ¥4,057.68（Premier Room）起。看板“3 家渠道有报价：道旅 RollingGo、Trivago、FlyBest”“共 3 家渠道 · 15 种房型 · 25 个方案”；点“双早”后 `筛选结果：6 个方案 · 1 家渠道 · 6 种房型`，6 条全部是 FlyBest 权益价，King Bedroom ¥3,358.08 显示“预计佣金 ¥230.4”，与税前 2,880 × 8% 一致。
  - **01:55（v68）广州粤海喜来登**：SVAMI 对“广州粤海喜来登酒店, Guangzhou”返回同城酒店列表，旧 0.85 分误匹配 **Four Seasons Hotel Guangzhou**，FlyBest 返回四季房价；模型正确识别“与本酒店不匹配”，但服务端不应放行。`5e22fb1` 把 FlyBest 查号门槛提高到 0.9。
  - **01:56（v69）广州粤海喜来登复测**：SVAMI 所有变体均未匹配到目标酒店，FlyBest 如实返回“未解析到目标酒店的 Sabre 连锁/酒店代码（已重试并尝试英文名、别名与加城市名）；无法确认 FlyBest 权益价，未使用城市搜索猜测”；不再出现四季酒店。Directrate 自动查出 **47,000 分/晚**（万豪标准积分房，剩 1 间）；道旅 RollingGo ¥1,116 起、Trivago ¥1,166。看板“3 家渠道有报价（含积分）：道旅 RollingGo、Trivago、Directrate”“共 2 家现金渠道 · 7 种房型 · 13 个方案”。
- **已确认的限制**：生产 `LITEAPI_API_KEY` 当前为沙盒/测试凭据，日常查询不返回可用价格（页面已提示），需要生产 Key 才能显示净价；Skiplagged 只返回城市前 100 家，独立脚本对 ranking/price/value/discount 四种排序均未找到广州瑰丽或广州粤海喜来登，因此这两家它只能显示未匹配（不是代码 bug）；SVAMI 对广州粤海喜来登的中英文名/加城市变体都无结果，按 MUSE 流程 FlyBest 只能如实报未找到，不再用城市搜索代替；FlyBest `perks_top_n` 最大 10，超过 10 条/计划的权益描述只对最短价前 10 条查询（解析器会把未查询的行标成“权益描述未查询”）；FlyBest 会员专属价需要会员号且 `bookable_now=false`，不作为公开/权益价展示；携程问道未启用。

### 10.4 MUSE FlyBest 流程实现（2027-01-01 01:41–01:58）

负责人提供了 MUSE 查 FlyBest 的四步流程。本轮按该流程重写了服务端 FlyBest 适配器，不是只改模型提示词：

1. **SVAMI 查号**：`find_hotel` 的 `q` 填酒店名（英文名优先，如 `Park Hyatt Kyoto`），从返回的 `gds.sabre`（如 `EB 322373`、`RW 324222`）拆出 `chain_code` 与 `hotel_code`。SVAMI 经常断连，因此每次名称最多 2 次尝试、单次 8 秒超时、整体 30 秒上限；名称依次尝试英文名、资料别名、中文原名和“名称, 城市”。匹配门槛 0.9，并要求城市兼容。实测 SVAMI 对广州粤海喜来登的中英文名/加城市变体均无结果；对“广州粤海喜来登酒店, Guangzhou”会返回同城酒店列表，其中 `Four Seasons Hotel Guangzhou` 旧评分 0.85 会误配，已由 0.9 门槛拒绝。
2. **FlyBest 直达查价**：不再调用 `sabre_hotel_search`。拿到 SVAMI 的代码后调用 `sabre_hotel_rates_coded`，传 `hotel_code`、`chain_code`、`hotel_name`、日期、人数、`with_perks: true`、`perks_top_n: 10`、`negotiated_only: false`、`cheapest_first: true`、`max_rows: 400`、`currency: CNY`。FlyBest 实测 `perks_top_n` 上限 10，超过会返回 422（曾因传 50 让线上查询失败）。
3. **逐条判断字段**：把 FlyBest 文本中的每个 `[N] 计划名` 块解析成独立方案：
   - 计划名含 Virtuoso / STARS / Privé / PenClub / Destined / Elite，或价格行明确 `💎NEGOTIATED partner rate`，才标 `price_kind=perks`（权益价）；明确 `public rate` 的标 `cash` + `price_basis=public_price`（公开价）。`bookable_now=false` 的会员专属行直接排除，不冒充公开/权益价。
   - 解析含税总价、均价（`/nt` 或总价 ÷ 晚数）、含税标识；外币行保留原币与原始总价，并读取 FlyBest 返回的 `≈ CNY … (Sabre conversion estimate)` 作为人民币估算标注；未返回换算时不猜汇率。
   - 房型/床型：`King Bedroom` 等房型名保留，`1x King Bed` 归为大床、`2x Twin Bed` 归为双床/两张单人床、`Double` 单列为双人床；床型缺失时只从明确描述里识别，不猜。
   - 权益：解析 `✨partner benefits` 与 `✅ included`，把双早、消费额度、延迟退房、升级、欢迎礼遇、WiFi 等逐条放入权益列；`WHAT'S INCLUDED` 这类标题不作为权益；权益未查询/未列明单独标注。
   - 取消：`cancel_now=free until …` → 可免费取消并给出截止时间；`no free cancellation now` / 罚金明确 `NON-REFUNDABLE` → 不可退款；`cancel 14 days before arrival` 这类没有具体截止时刻的保留原文并标“是否免费待核”；没写就标“取消条款未注明”，不猜。
   - 餐食：从 `meal Breakfast` 与权益原文识别早餐人数；`INCLUDES BREAKFAST FOR UP TO TWO REGISTERED GUESTS`、`DAILY FULL ENGLISH BREAKFAST FOR TWO` 等解析为双早，`meal Breakfast` 但没有人数时只写“含早餐”，不硬算双早。
   - 佣金：**不引用 FlyBest 返回的供应商佣金字段（文本和结构化 JSON 都忽略）**。游虾预计佣金由服务端按税前基础房费重算：担保/未全款默认 8%；供应商原文 `charge_at_booking` 金额等于含税总价（预订时付清全款）时 9%。税前基数：日本按含税总价 ÷ 1.265；其他地区优先用 `tax breakdown` 的税费与 `(already in the total … fees)` 的服务费从总价中拆出；缺税费构成时不出金额，只显示“按税前房费 × 8%/9% 预估，待核税前房费”，不用含税总价直接乘。订单草稿/文字摘要路径同步支持“全款 9%”。
4. **兜底**：SVAMI 查不到代码时返回 `not_found` 并说明已重试、已尝试中英文/加城市名，**不调用城市搜索、不猜代码、不拿别的酒店代替**；FlyBest 返回 0 条、只有会员专属行或全部不可订时如实说明。没有 `[N] 计划名` 块的纯文字返回仍保留 `reference_text` 兜底，不硬猜结构化价格。只有公开价时内部仍展示为公开价，模型被明确要求写“无权益价/仅公开价”；客户视图的 FlyBest 只允许 `price_kind=perks` 的权益价进入，公开价不会被包装成“高端权益价”。

### 10.5 渠道清理：移除 LiteAPI / Nuitée 与 Skiplagged（2027-01-01，第四轮）

负责人明确这两个接口“没什么意义”：查不到最便宜的价格，又经常受沙盒环境限制，要求全部清理掉。本轮执行了完整的渠道移除，而不是只关开关或隐藏按钮：

- 渠道目录：从 `travel-channels.ts` 删除 `liteapi`、`skiplagged` 两个定义，并删除 LiteAPI 沙盒状态判断；生产 `/admin-travel-channels` 列表现在返回 **8 个渠道**（道旅 RollingGo、Trivago、SVAMI/MyTour、FlyBest、Directrate、携程问道、Kiwi、Viator）。
- 服务端适配器：删除 `queryLiteApiHotel` 及全部 LiteAPI 金额/净价/多房/取消阶梯解析；删除 `querySkiplaggedHotel`、`querySkiplaggedFlights` 及 Skiplagged 机票/酒店解析。`travel-keyed-providers.ts`、`travel-keyless-providers.ts` 共减少约 800 行。
- 调度与定价：从 `travel-pricing.ts` 删除 LiteAPI 净价加价规则、Skiplagged 酒店/机票零加价规则及对客名称；从 `travel-comparison.ts` 删除渠道别名、酒店/机票适配分支；未知/已移除渠道现在按未知渠道拒绝，不再被选中或回退到其他供应商。
- 模型工具：`compare_travel_hotels` 与 `search_travel_flights` 的 enum、提示词、内部真实渠道名列表全部移除这两个渠道；页面提示不再显示它们。
- 管理端与前端：管理员试查样例、渠道连接测试映射、`round8-quote-model.js` / `app.js` / `travel-channels.js` 中的展示和名称映射已删除；客户品牌黑名单仍保留旧名称，仅用于清洗历史文本和防止模型幻觉回显，不构成可调用渠道。
- 生产数据：删除 `travel_channel_settings` 中的 `liteapi`、`skiplagged` 两行（脚本 `E:\hotelmanage-round7-evidence\round8\remove-channels-settings.sql`，日志 `remove-channels-settings.log`）；从 Supabase production secrets 移除未再使用的 `LITEAPI_API_KEY`（日志 `remove-channels-secret.log`）。
- 测试与文档：删除三个 LiteAPI 专用回归文件；其余回归中移除 LiteAPI/Skiplagged 用例，缓存/流式用例改用保留的 Trivago/FlyBest，频道选择断言改为只包含保留渠道；README 与相关交接单更新。旧 Round6/7/8 静态夹具和历史文档仍保留这两个名称的历史样例，用于历史脱敏回归和审计，不参与线上查询，也不会出现在渠道目录、模型工具枚举或新渠道管理中。
- 提交：`9799d41` `refactor: remove LiteAPI/Nuitée and Skiplagged channels`（31 个文件，删除约 2,865 行）。
- 验证：Node 全套 **69/69 通过**（`remove-channels-unit-final.log`），两套 typecheck exit 0；Round 8 浏览器回归通过（`remove-channels-browser-round8-2.log`）；Round 7 浏览器回归通过（`remove-channels-browser-round7-2.log`）。生产 `ai-accounting` v73、`admin-travel-channels` v12；Pages 已发布无这两个渠道的前端。

## 11. 相关文档

- [服务端复审交接](round8-review-handoff.md)
- [服务端分身自审记录](round8-self-review.md)
- [第八轮数据协议](round8-data-protocol.md)
- [UI 交接单](round8-ui-handoff.md)
- [UI 执行单](round8-ui-execution.md)
- [价格表 UI 交接（2027-01-01 最新）](round8-price-table-ui-handoff.md)
