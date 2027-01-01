# 第八轮 UI 替换：按渠道价格表（2027-01-01）

更新时间：2027-01-01（Asia/Shanghai）。

> **2027-01-02 补充**：VIP 客户现在可以在同一张渠道价格表中看到 Directrate 的“积分兑换”行，详情只显示安全积分数、积分计划、现金补款和库存/退改说明，不显示内部积分估值、基准或同条件现金对比；VIP 的 FlyBest“高端权益价”详情还会显示服务端预计佣金及说明。普通用户仍不显示任何积分行，也不显示 FlyBest 佣金。账号等级、接口字段和验证见[VIP 积分分层交接](round9-vip-points-handoff.md)。

## 0. 当前状态

- 代码提交：`d11494c` `refactor: replace hotel quote cards with channel price table`，已推送 `main`。
- 生产函数：`ai-accounting` **v74**（UPDATED_AT `2026-12-31T19:18:12Z`），`admin-travel-channels` **v12** 未变；本轮没有数据库迁移。
- GitHub Pages：首次自动部署 run `53024026042` 的 test job 通过，但 `Deploy to Pages` 因 GitHub Actions artifact 服务临时错误失败（`No artifacts named "github-pages" were found for this workflow run`）；随后文档提交 `fafd4d0` 触发的 run `53025775165` **成功**。页面 `Last-Modified` 已更新为 `Thu, 31 Dec 2026 19:31:41 GMT`，并已通过 HTTP 确认 `index.html` 引用新的 CSS/JS，`round8-price-table.css` 与 `round8-quote-ui.js` 均已包含价格表实现。
- 这次替换的是酒店查价结果区域：原卡片视图不再由正常渲染路径产出，改为**按渠道分区、按房型分组的表格**。AI 对话、酒店头部、筛选、价格单位切换、选择栏、服务端客户报价、参考/严格比较、失败渠道、查询范围说明都保留。

## 1. 这次补的四点

负责人逐一确认过原型后要求：

1. **不要“道旅参考价”这类虚构方案名**：只显示上游真正返回的 `rate_plan_name`。没有返回时，房型单元格只显示房型名与权益摘要。
2. **能免费取消时直接显示取消时间**：表格取消规则列优先显示 `cancel_policy`（包含截止日期/时间），非退款类显示“不可退”，未知类没有政策时才显示“—”。
3. **详情在点击行下方内嵌展开**：新增紧跟在原行后的 `<tr class="r8-rate-detail-row">`，占满整行宽度；不再把内容放到整张表底部，也不依赖点击后跳到别的区块。原行“详情/收起”按钮、详情面板右上角“收起”和客户视图整行点击都可切换。
4. **加一行权益摘要**：FlyBest 等方案从 `perks` 生成：
   - 同时有双早和消费额度：`双早 + $100` 或 `双早 + ¥100`（保留上游币种）。
   - 只有双早：`双早`。
   - 都没有：不显示这一行。
   - 完整权益仍在详情面板展示，如“每日双早”“酒店消费额度 CNY 100”。

负责人最新分页口径：**每个渠道默认展示前 5 个方案，其他折叠；展开后最多显示 20 个方案**（按方案数，不按房型数）。按钮显示 `展开其余 N 个方案`，N 是该渠道在 20 个上限内尚未展示的方案数；收起时显示 `收起其余方案`。按钮底部提示同时显示“当前共 X 个方案 · Y 个房型”，超过 20 个时注明“最多展示 20 个方案”。展开只在前端进行，不调用供应商。

## 2. 实现位置

| 文件 | 改动 |
|---|---|
| `public/round8-quote-ui.js` | 新增 `buildRateChannelGroups`、`renderRateGroups`、`renderRateBlock`、`renderRateRow`、`renderRateDetail`、积分测算与权益摘要 helpers；`renderDynamic` 改用按渠道表格；新增点击/关闭行内详情处理；`renderBoard` 不再传旧 room card 分组。 |
| `public/round8-price-table.css` | 新增生产表格样式：桌面表格、容器查询触发的卡片布局、行内详情面板、积分测算、对比结论、移动端触控尺寸。 |
| `public/index.html` | 引入 `round8-price-table.css?v=20270101-0315`；`round8-quote-ui.css` 与 `round8-quote-ui.js` 版本号同步刷新。 |
| `supabase/functions/ai-accounting/travel-comparison.ts` | 积分参考基准改为万豪 **410**、凯悦 **1,000**、洲际 **330**、新增希尔顿 **250** CNY/万分。 |
| `scripts/check-round8-browser.mjs` | 旧卡片断言迁到新表格；新增房型翻页场景和积分测算断言；更新样例基准说明。 |
| `tests/fixtures/round8/events-points-hotel-internal.json` | 万豪基准 400 → 410。 |
| `tests/round8-flybest-points-regression.mjs` | 基准期望 410；新增希尔顿 250 的估算/基准对照断言。 |
| `tests/round8-contract-fixtures.mjs` | 万豪基准期望 410。 |
| `output/round8-ui/` | 重新生成 Round 8 浏览器回归截图和 `round8-browser-results.json`；新增 `16-desktop-rate-table-room-paging.png`、`16b-desktop-rate-table-room-paging-expanded.png`。 |

旧卡片函数（如 `renderOffer`、`renderRoomGroup`）仍留在 `round8-quote-ui.js` 里，但当前 `renderDynamic` 不再调用它们。旧卡片 CSS 也仍在 `round8-quote-ui.css` 中，靠新 CSS 覆盖与隔离。后续可清理死代码，但本轮未做，避免影响既有回归。

## 3. 积分测算

负责人给出的口径：

| 积分计划 | 估值基准 |
|---|---:|
| 万豪 | 每万分 ¥410 |
| 凯悦 | 每万分 ¥1,000 |
| 洲际 | 每万分 ¥330 |
| 希尔顿 | 每万分 ¥250 |

实现：

- 后端 `points_benchmark_per_10k` / `points_benchmark_currency` 继续只在内部分析结果中返回；`points_advantage` 仍由同条件现金折算的 `points_value_per_10k` 与该基准比较。
- 新详情面板的“积分测算”展示：每晚积分、全程积分、积分计划、积分估值（每万分基准）、测算价格（全程）。
- “同条件现金对比”展示：同条件现金、现金补款、额外费用、差额、倍数结论；保留服务端原始指标作为“按同条件现金折算：每万分 ¥X”。
- 计算符号为内部成本参考；缺基准、缺补款/费用、缺现金对照时只展示可展示项，不强行下结论。
- 现有 `points_value_per_10k` 仍是“同条件现金总价扣除补款与额外费用后除以全程积分，再折算每万分”；新基准是固定估值，二者不是同一个数。测试样例中前者为 ¥332，万豪基准为 ¥410，53,500 分按 ¥410/万分测算为 ¥2,193.5；同条件现金 ¥1,776.2；差额 ¥417.3（积分高），约 1.23 倍，结论同条件现金更划算。

## 4. 客户视图与数据边界

- Directrate 积分行仍只在内部结果中出现；客户结果不会带积分、内部佣金、税前基数、积分估值或渠道真名。
- 客户版房型表格不显示“选择/操作”列，也不显示内部口径；点击整行展开详情。
- 生产客户安全 `buildCustomerHotelOffer` 目前仍**不透传 `rate_plan_name`**（既有 allow-list 没有该字段，`round8-quote-model.js` 的客户裁剪也清空 `ratePlanName`）。因此原型里客户视图能看到的 FlyBest 英文方案名，生产客户视图目前仍不显示；内部视图正常显示上游真实方案名。若负责人要求客户也看到方案名，需要同时扩展后端客户 allow-list 和前端客户白名单，不应直接放开内部字段。
- FlyBest 公开价行、Directrate 积分行等内部数据继续按既有规则处理；FlyBest 客户视图只保留权益价。
- 价格表仍保留服务端客户报价链路（选择 → 服务端报价 → 既有 `travelQuoteDialog`）。生产报价对话框里的编辑对客价、保存图片、导出、转订单草稿等现有动作本轮未改动。

## 5. 验证

- Node 单测：**69/69 通过**（日志 `E:\hotelmanage-round7-evidence\round8\price-table-unit-final.log`）。
- TypeScript：`tsconfig.round7.json`、`tsconfig.round6.json` 均 exit 0。
- Round 8 浏览器：通过（日志 `E:\hotelmanage-round7-evidence\round8\price-table-browser-final.log`），覆盖：
  - 内部桌面表格、客户隔离、平板多房/长酒店名、移动端积分与筛选、360px 直连查价/SSE/超时；
  - 同名多酒店、严格/参考组、佣金、沙盒、失败与单报价边界、A/B 并发、会话切换、旧后端回退；
  - **新增**：每渠道默认 5 个方案、展开最多 20 个方案、`展开其余 N 个方案` 按方案数折叠、收起/展开、超过 20 个的方案不展示、零供应商调用。
- Round 7 浏览器：通过（日志 `E:\hotelmanage-round7-evidence\round8\price-table-browser-round7-final.log`），管理端、密钥弹窗、保存/测试/OAuth 移交、响应式与多源比较卡片未受影响。
- 注意：浏览器回归均使用 `tests/fixtures/round8` 的脱敏协议夹具，没有新增真实供应商调用；生产函数版本已通过 `supabase functions list` 确认，Pages 线上资源也已确认更新。**本轮未额外发起真实供应商查价**，因此线上真实回包仍以自动化协议夹具和后续人工查询为准。

## 6. 已知边界和还需负责人决定的事

1. **每渠道 20 个方案的后端上限**（`HOTEL_OFFER_DISPLAY_LIMIT = 20`）已按负责人要求调整。前端每渠道默认展示 5 个，展开最多 20 个；超过 20 个的上游方案不在价格表展示。
2. **客户是否显示 FlyBest 方案名**：当前客户安全结果不带 `rate_plan_name`；这是既有 allow-list 行为。若需要展示，单独做数据边界评审，不要直接复制内部字段。
3. 旧卡片函数与旧 CSS 是否在下一次清理中删除。
4. 视觉终审（由负责人或 GPT/Codex 复核）。

## 7. 相关文档

- [集成交接](round8-integration-handoff.md)
- [服务端复审交接](round8-review-handoff.md)
- [数据协议](round8-data-protocol.md)
- [UI 原始交接单（历史）](round8-ui-handoff.md)
