# 第八轮服务端 + UI 集成交接

更新时间：2027-01-01（Asia/Shanghai）。

> **给 GPT/Codex 的提示**
> 这是在 GPT 额度恢复之前，由 DS 主代理把已完成的 UI 分身成果与后端自审修复合并后的状态。经负责人授权，本分支已推送并合入 `main`，用于更新 GitHub Pages 前端网站；2027-01-01 已部署线上 `ai-accounting` 函数 v60 并应用增量迁移，未重写生产数据、未改渠道开关或授权（详见第 8 节）。
> 工作目录为 `E:\hotelmanage-ui`；`round8-integration` 已合入 `main`，原 `round8-ui` 与 `round8-pricing` 分支保留不动。

## 1. 集成分支与提交

- 起点：`round8-ui@418dabb`（UI 交接文档提交；其父提交 `de174c7` 为第八轮界面实现）。
- 合入：`round8-pricing@c662ed4`（含后端实现、分身自审修复 `e07b9e5` 和服务端交接文档）。
- 合并提交：`6c9123f` `merge: combine round8 backend and UI for integration`（无冲突）。
- 本集成交接文档与后续协议适配的提交：`fix: integrate round8 UI with updated backend contract`（在 `round8-integration` 上）。
- **已推送到 `origin/round8-integration`，并经负责人授权合并到 `main` 并推送**，以更新 GitHub Pages 前端网站。`round8-ui` 已存在于 `origin/round8-ui`（`418dabb`）；`round8-pricing` 仍为本地分支，但其提交已包含在合入 `main` 的 `round8-integration` 中。**2027-01-01 已部署线上 `ai-accounting` v60 并应用增量迁移；11 条既有酒店资料保留、资格均默认 `unknown`，渠道开关和授权未改动。**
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
3. 两端已在 `round8-integration` 合并，70/70 单测、三套 typecheck、四组 SQL、三套浏览器回归全部通过；该分支已推送并合入 `main`，用于前端网站测试。
4. 新协议的客户 `match_summary`、`on_request` 参考标记、供应商截断提示已在 UI 侧适配并有测试。
5. 2027-01-01 线上测试后的补充修复：旧后端 400 文本校验响应会回退到旧 AI 对话；城市字段不再显示/不要求用户填写，新搜索由 AI 解析城市和酒店（详见第 7 节）。
6. 2027-01-01 生产部署：`ai-accounting` v60 已上线；`20261231120000_round8_hotel_intelligence.sql` 已应用并记录在生产迁移历史中（详见第 8 节）。

上线前仍需完成/确认：

1. **生产使能配置（测试前置）**：前端与后端均已上线。生产 `travel_channel_settings` 有 9 行，但 `preference_configured` 全为 `false`，因此当前生效状态按服务端环境默认值计算，而不是按行里的 `enabled=false`：默认现金渠道（RollingGo/Trivago/Skiplagged，受环境开关/凭据影响）可参与，FlyBest/LiteAPI/Directrate/Ctrip 默认不自动参与。11 条 `hotel_profiles` 的新资格字段全部 `unknown`、酒店代码为空，所以 FlyBest/Directrate 默认不会自动调用；要测它们，管理员需在渠道管理里启用并设为默认参与，同时按酒店补齐资格/代码与核验时间。部署未修改这些开关和授权。
2. **真实后端端到端联调**：`ai-accounting` v60 已部署，但尚未用真实账号完成 JWT/CORS、`travel_quote` SSE 在 Edge/Cloudflare 下的缓冲与断开、真实渠道调用次数、真实 OAuth/API Key、真实模型与历史消息隔离的验证。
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

## 8. 生产部署记录（2027-01-01）

- **项目**：`hotel-operations`（ref `onomizgpzhqrmiuqeikf`，Supabase 线上项目）。
- **函数**：用 Supabase CLI（`C:\Users\Administrator\AppData\Local\supabase\supabase.exe`，登录由负责人完成）执行 `functions deploy ai-accounting --use-api --remote=onomizgpzhqrmiuqeikf --yes`。结果 **ACTIVE v60**，更新时间 2026-12-31 16:15:43 UTC（北京时间 2027-01-01 00:15:43）。所有新模块（`travel-quote-stream.ts`、`travel-room-match.ts`、`travel-identity.ts`、`travel-query-cache.ts` 等）均随函数上传。
- **迁移**：`db push --dry-run` 的直连数据库失败（连接被中断），改用 `supabase db query --file supabase/migrations/20261231120000_round8_hotel_intelligence.sql --remote=onomizgpzhqrmiuqeikf --yes` 成功执行；随后把版本 `20261231120000`、名称 `round8_hotel_intelligence` 记录到 `supabase_migrations.schema_migrations`（`created_by=ds-agent`，`statements` 留空）。
- **迁移核对（只读查询）**：`hotel_profiles` 原有 12 列 + 新 9 列；`points_eligibility`/`perks_eligibility` 默认 `unknown`；两条 `confirmed` 必须有 `eligibility_verified_at` 的 CHECK 存在；`round8_hotel_profile_verification_guard` 触发器存在；已有 **11 条**资料全部保留且两条资格均为 `unknown`。
- **未改动**：没有改 9 个渠道的启用/默认状态或授权，没有补酒店资格/代码，没有写订单、流水、会话或历史消息。
- **当前线上配置现状**：`travel_channel_settings` 的 9 行 `preference_configured` 均为 `false`，生效状态使用服务端默认值：默认现金渠道（RollingGo/Trivago/Skiplagged，视环境开关与凭据）可参与，FlyBest/LiteAPI/Directrate/Ctrip 默认不自动参与。11 条 `hotel_profiles` 的新资格字段均为 `unknown`，因此 FlyBest/积分要按需由管理员补充资格并开启默认参与。
- **证据日志**：`E:\hotelmanage-round7-evidence\round8\deploy-ai-accounting.log`、`apply-round8-migration.log`、`db-push-dry-run.log`。

## 9. 相关文档

- [服务端复审交接](round8-review-handoff.md)
- [服务端分身自审记录](round8-self-review.md)
- [第八轮数据协议](round8-data-protocol.md)
- [UI 交接单](round8-ui-handoff.md)
- [UI 执行单](round8-ui-execution.md)
