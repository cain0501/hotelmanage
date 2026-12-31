# 第八轮 DS 服务端分身自审记录

时间：2026-12-31（Asia/Shanghai）。
分支：`round8-pricing`。
自审对象：`b4547d4..cf78ecd`（初版交付），修复提交 `e07b9e5`。

## 0. 方法与结论

为避免 Codex/GPT 暂时无法复审时空档，DS 启动了两个只读复审分身并行检查，分身没有修改文件、没有提交：

- `review-pricing`：查价逻辑、渠道计划、房型/早餐/取消匹配、FlyBest/积分、客户严格组、SSE、缓存与取消、输入校验。
- `review-guard`：权限与客户隔离、协议/样例与实现一致性、迁移、旧测试调整、文档与日志真实性。

两个分身都独立运行了测试并做了只读探针。结论是：**初版存在 1 个 Blocker 和若干 High，不能按当时状态直接合并上线；修复后 Blocker 与各项 High 均已采取修复（其中供应商上游截断为部分修复，残留已列明），可以交 GPT/Codex 复审联调**。本记录由主代理逐条核实后整合，能保留的限制见文末和[复审交接](round8-review-handoff.md#6-未完成--部分完成--需要协同)。

## 1. 发现与处置

状态说明：**已修复** = 有代码和新增/更新测试；**部分修复** = 主要风险已处理但仍有明确残留；**已确认并文档化** = 不属于本轮代码范围或属于未验证项，已在交接中写明。

| # | 级别 | 来源 | 发现 | 处置 |
|---|---|---|---|---|
| 1 | Blocker | pricing | 默认查询只看“启用 + 资格确认”，忽略管理员 `isDefault`；未设为默认参与的 FlyBest/Directrate 也会被自动调用。 | **已修复**。默认模式下权益/积分必须同时满足“已确认资格 + 管理员默认参与”；明确点名仍可查（`not_applicable` 除外），`all` 仍按资格/开启范围。更新了 planner 测试，增加非默认 `not_default` 与旧工具门控断言。 |
| 2 | High | guard | `hotel_profiles` 新资格/代码字段可由账号主人通过 REST 自助写入，却据此自动发起付费查询；`eligibility_verified_at` 从未参与判断。 | **已修复**。迁移新增 `confirmed` 必须带 `eligibility_verified_at` 的 CHECK，并新增 BEFORE INSERT/UPDATE 触发器：`authenticated`/`anon` 不能新增或修改资格、核验时间或供应商代码字段，普通资料字段仍可改；`service_role`/后台可写。PGlite 测试覆盖账号自写拒绝、伪造时间戳拒绝、service-role 更新、既有行保留与迁移重放。同步更新了 `supabase/pending/20261230130000_hotel_profiles.sql`，修正空库“migrations 先于 pending 建表”时新列不存在的隐患。 |
| 3 | High | guard/pricing | 各渠道任务内没有边界级 try/catch，`Promise.all` 会因某一渠道的后处理异常整体失败；协议要求的最终 `query_completed` 可能变成 `query_error`。A09 交接把静态 fixture 中的抛错写成已由真实流测试验证。 | **已修复**。每个渠道任务包裹异常处理并生成安全失败行，收尾改用 `Promise.allSettled`；新增真实 `createTravelQuoteStream` + 注入渠道处理异常测试，断言另一个渠道保留、失败行 `QUERY_FAILED`、最后仍为 `query_completed`。交接中对静态样例与实现回归的区分已改正。 |
| 4 | High | guard/pricing | `travel_quote`/模型工具在构建请求时先把 rooms/adults/children/child_ages/channels/currency 夹到上限或截断，再校验，导致静默减少人数、间数或丢渠道；旧版 RollingGo 还会把 >10 成人夹成 10。 | **已修复**。新增原始参数校验 `validateHotelComparisonQueryInput`，越界/非整数/超长渠道/非法币种直接拒绝；酒店比价请求构建前调用；旧版酒店搜索/房型工具也加入 `assertStrictLegacyHotelOccupancy`。RollingGo 适配器对 >10 成人返回 `needs_input`，provider 的搜索/详情构建也拒绝越界而不 clamp。测试覆盖 rooms=11/0、adults=17、children=9、age=18/8.5、渠道>10、货币截断、RollingGo 11 成人零网络调用。 |
| 5 | High | pricing/guard | 模型工具路径 `ttlMs: 0` 仍会读取直接询价写入的 10 分钟缓存，旧价会进入聊天上下文。 | **已修复**。`TravelQueryCache.getOrLoad` 在 `ttlMs <= 0` 时跳过持久缓存读取，只保留并发 `pending` 合并；新增真实 runner 对照（直接入口写入缓存后，ttl=0 仍重新调用供应商、`cache_hit=false`）及缓存类单测。 |
| 6 | High | pricing/guard | 客户行没有 `channel_id`，`findComparableOfferGroups` 直接跳过，客户版严格 `comparable_groups` 恒为空；协议却承诺两者都有。 | **已修复**。严格组与参考组使用内部渠道 ID 或安全渠道名作为“不同渠道”去重键；客户版按安全名形成严格组，组输出不返回 `channel_id`。新增客户版非空严格组正例和 `offer_id`/`row_id` 断言；客户组现在在产出函数内就已去掉内部字段，不再只依赖外层二次裁剪。 |
| 7 | High | pricing | FlyBest 税前基数没有要求与报价同币种（CNY 报价 + USD 基数也会估出 USD 金额）；供应商只返回费率、无金额时会抑制默认 8% 预估。 | **已修复**。只有税前基数与报价同币种才输出金额；币种不一致时保留 8% 百分比和“待核税前房费（币种不一致）”提示，不出金额；`commissionKnown !== true` 时默认 8% 预估仍生效，供应商费率作为独立字段保留。新增“仅费率”“CNY/USD 错配”测试，并更新旧 reference_text 测试使其显式声明币种。 |
| 8 | High | pricing/guard | LiteAPI 仍在供应商侧 `maxRatesPerHotel: 5`、FlyBest 仍在 `max_rows: 6`，会在本地关键词/分组匹配前截断，重现 RollingGo 8 条同类漏查。 | **部分修复**。LiteAPI 提升到 100（供应商默认值），FlyBest 提升到 400（工具允许的上限，默认 60），测试断言请求参数。两个适配器会把供应商返回的 `truncated: true` 透出为 `metadata.upstream_truncated`，最终进入 `match_summary.upstream_truncated`。残留：LiteAPI 对 50+ 酒店搜索可能被供应商强制降到 5；供应商若没有截断标志则无法判断；还没有分页/继续查看接口。 |
| 9 | Medium | pricing | 明确点名 Directrate 只要求集团、不要求酒店代码，适配器会用城市调用 `hotels` 再查积分，消耗 credits。 | **已修复**。规划器在默认与明确点名两种情况下都要求集团 + 已验证酒店代码；明确点名缺代码返回 `missing_points_code`；Directrate 适配器不再按城市解析，缺代码直接 `needs_input`，删除了无用的解析辅助函数与导入。旧适配器测试改为显式传 `hotelCode` 并断言不调用 `hotels`；Round 6 的 Directrate 用例补了酒店代码；工具描述更新为“不会凭城市自动解析并消耗 credits”。 |
| 10 | Medium | guard/pricing | 未知渠道（尤其 `["all","bogus"]`）会在 SSE 开始后才抛错，返回 200 + `query_error`；`all + unknown` 甚至被静默当作全部渠道。 | **已修复**。`selectChannelsForKind` 遇到未知名称一律返回 `unknown`，不再因含有 `all` 忽略；`travel_quote` 在创建流之前重新构建有效渠道视图并做选择，未知渠道返回 400 JSON。规划回归新增 `all + bogus` 无网络任务/抛 `未知渠道` 测试。未做真实 Deno HTTP 端到端测试，HTTP 层验证仍是残留。 |
| 11 | Medium | pricing/guard | 严格组仍用旧早餐解析（4 份被当未知）；混合句“免费取消到某时点、之后不可退”被误判不可退；不可退组丢失不同罚金条款。 | **已修复（主要）**。严格组统一使用共享早餐解析（0/1/2/4，mealAmount=3 等协议外值归 `null`）；取消分类先判断真实免费取消窗口并排除“不可免费取消”等否定形式；strict 分组键纳入自由取消/条件取消的完整条款文本，不可退方案中带罚金/比例/金额的文本也纳入键，纯同义“不可取消”仍可去重。比较路径提取截止时间时保留 ISO offset；`cancel_penalty` 仍没有为所有适配器做结构化填充，保留为残留。 |
| 12 | Medium | pricing | 共享早餐解析与严格组解析不一致，`Breakfast for 4`、中文“早餐1份”两种理解不同；`breakfast_count` 可能输出协议外的 3。 | **已修复**。`travelBreakfastCount` 是唯一实现，数值只接受 {0,1,2,4}，增加“早餐N份/早餐 x N”支持；`breakfastCount` 兼容导出也委托共享实现；严格组使用 `breakfast_count` 或共享解析；新增 4 份严格组正例和中文变体。 |
| 13 | Medium | pricing | 关键词缺口：“双卧”匹配不到“两间卧室”，“双人床”匹配不到 `1 Double Bed`。 | **已修复**。补中文别名、双卧正则、king intent 的“双人床”映射；`travelBedClass` 保持 `Double` 不误判双卧的保守语义。新增单渠道/比较路径相关用例与断言。 |
| 14 | Medium | pricing | 套餐分组键不含权益/套餐名，可能把“更贵但权益更多”的 FlyBest 方案当重复项丢掉；同条件同价不同权益可能得到相同 offer_id。 | **已修复（权益）**。分组键加入排序后的权益集合；`travelOfferSourceKey` 加入权益、取消罚金字段。套餐名单独不进入分组键，原因是同名条件重复的营销套餐名会破坏“先去重”；若供应商的不同套餐只在名称上体现条款差异，应在适配器映射到字段后参与分组。未改变既有“同房型/早餐/取消/权益最低价去重”的规则。 |
| 15 | Medium | pricing | 参考组对已知库存不足或 `is_on_request: true` 不标注；已知 `inventory_status=known` 但余量为 null 时也没有 inventory_unknown。 | **已修复**。参考组排除已知余量低于本次间数的方案；库存 status=known 但余量非整数时标 `inventory_unknown`；`is_on_request: true` 标 `on_request`；未知仍标 `on_request_unknown`。严格组原有限制保留。新增 on_request 与库存不足用例。 |
| 16 | Medium | pricing | 严格/参考组基于展示截断后的 12 条计算，12 条之外的同条件最低方案不参与比较。 | **已修复（实现）**。`summarizeHotelOffers` 额外保留全部匹配并按条件分组的方案；严格/参考组使用完整集合，`rows[].offers` 仍只展示前 12；组内 offer 带 `offer_id` 与 `row_id`，允许组内对象不在首屏数组里；协议已明确要求 Codex 按组内对象展示或展开、不能以首屏未出现判断最低。残留：没有专门构造 >12 个条件组的端到端回归，当前仅由实现路径与现有组函数测试覆盖。 |
| 17 | Medium | guard | 携程客户摘要的品牌/敏感词枚举不全，飞猪、去哪儿、返现等会透传。 | **已修复（主要）**。扩展品牌替换和 `CUSTOMER_TEXT_UNSAFE`（返现/回扣/返款/结算价/直销价等），并扩大客户文本品牌黑名单；新增未列品牌客户摘要测试。残留：自然语言摘要仍可能保留普通金额文本（不生成结构化价格）；若产品要求“任何金额都不得出现”，需要进一步收紧并同步协议。 |
| 18 | Medium | pricing | 旧版单渠道工具 `get_travel_hotel_rates/search_travel_hotels/...` 只要 RollingGo 启用就可用，绕过默认参与规则，可能在“启用但非默认”时仍发请求。 | **部分修复**。新增 `legacyDefaultHotelChannelAvailable`，旧工具仅在主渠道启用、可用且管理员设为默认参与时暴露；`travel_quote`/比较路径继续用共享规划器。明确点名其他渠道时仍依赖模型按工具说明选择 `compare_travel_hotels`（旧工具没有 channels 参数），没有在服务端从原始对话文本解析点名范围；这是旧单渠道兼容的残留边界，已写入交接。 |
| 19 | Low | pricing | 空/失败响应带关键词时仍被标成“关键词未命中、已回退”，并追加“保留全部返回方案”的文案。 | **已修复**。单渠道摘要与多渠道 `summarizeHotelOffers` 仅在原始返回非空时才计算关键词回退；空结果 `keyword_matched=null/undefined`、`fallback_used=false`、不追加误导文案。新增空房型响应的真实适配器路径测试与空摘要单测。 |
| 20 | Low | pricing | 酒店资料只填 `sabre_code` 时仍被判为无已验证编码，会调用 MyTour 或放弃 FlyBest。 | **已修复**。新增 `sabreCodesForProfile`，优先使用显式 chain/hotel，缺失时从 `sabre_code` 解析 `chain hotel`；规划器判断已验证编码和 FlyBest 适配器输入都使用它。新增解析单测；无法解析的模糊编码仍走 MyTour 或 `needs_input`，不猜测。 |
| 21 | Low | guard | `row_id` 是固定 FNV(channel_id)，不是真正不透明，客户可枚举/跨请求关联。 | **已修复**。每次酒店查询生成随机 `idSalt`，`row_id`/`offer_id` 以随机盐参与哈希；同一次请求内事件、结果行、`customer_quotes` 保持一致，跨请求 ID 不同。内部/客户构建函数在测试中不传盐时保留旧的确定性行为；真实 runner 始终传盐。新增两次相同查询 ID 不同测试。 |
| 22 | Low | guard | 交接文档列出的 `round8-final-tsconfig.round7.log`、`round8-final-tsconfig.round6.log`、`round8-final-typecheck-edge.log` 实际不存在（tsc 无输出时未创建文件）。 | **已修复**。重新运行三套 typecheck，并写入带显式 `exit=0` 与内容的 `round8-selfreview-typecheck-*.log`；交接测试表已改引实际文件。 |
| 23 | Low | pricing | `round8-contract-fixtures` 只验证静态 JSON，没有运行真实实现；交接却把 A01/A02/A05/A09 的实现证据主要归给它。 | **已确认并文档化**。保留它作为样例/协议契约测试；交接明确它只证明“样例自洽与客户隔离”，真实实现由 round8 行为回归和新增的 runtime 测试举证。A09 现在有真实流异常测试。 |
| 24 | Low/Guard | guard | 空库先跑 migrations（round8 表不存在 no-op）再跑 pending 建 `hotel_profiles`，新列和触发器之后不会补上。 | **已修复**。同步修改 `supabase/pending/20261230130000_hotel_profiles.sql`，在建表定义中直接包含新列、CHECK 和触发器；`scripts/check-round2-sql.mjs` 的空库路径已运行通过。生产已有表仍由 round8 迁移增量补列。 |

## 2. 修复后验证

日志目录：`E:\hotelmanage-round7-evidence\round8\`。

- `node --experimental-strip-types --test 'tests/*.mjs'`：**69 tests / 69 pass / 0 fail**（同一测试文件数，新增了断言与场景）。日志：`round8-selfreview-unit-final.log`。
- `tsc -p tsconfig.round7.json`、`tsc -p tsconfig.round6.json`、Edge shim：均 exit 0。日志：`round8-selfreview-typecheck-{round7,round6,edge}.log`。
- `check-reconcile-sql`、`check-round2-sql`、`check-round3-audit-sql`、`check-round7-channel-sql`：均 exit 0。日志：`round8-selfreview-final-check-*.log`。
- 样例重新生成与契约校验：exit 0，样例内容无变化。日志：`round8-selfreview-final-fixtures-*.log`。
- 既有浏览器回归：`check-round7-browser.mjs`、`check-round2-browser.mjs`：均 exit 0。日志：`round8-selfreview-browser-round7.log`、`round8-selfreview-browser-existing.log`。
- `node --check` 检查了 `index.ts`、`travel-comparison.ts`、`travel-keyed-providers.ts`、`public/app.js`、`public/travel-channels.js` 等：exit 0。
- `git diff --check`：exit 0；`git status --short -- public`：无改动。

## 3. 仍需 GPT/Codex 关注

1. 先看修复提交 `e07b9e5` 与最新 `git log`；本记录和交接文档本身是 docs-only 提交。
2. 生产迁移会新增触发器与 CHECK；上线前核实生产 `hotel_profiles` 的存在、现有 RLS/角色权限。任何直接由浏览器写资格/代码字段的编辑 UI 都会失败，必须走管理员 service-role 接口。
3. 第 1 节第 8、11、16、17、18 条是明确残留；第 6 节交接列出了完整未完成/未验证项。
4. 重新评估 `A09`：真实异常隔离测试已有，但真实供应商超时/Cloudflare 缓冲、SSE 断线重放仍未验证。
5. 现有浏览器回归只覆盖旧 UI；第 8 轮新 UI 的 A11/A12 仍由 Codex 负责。
