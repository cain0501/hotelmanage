# 经营总览改版 · 实施单（给实现方 GPT）

> 角色不变：**本文件作者只做 Review。** 你实施，我按每项「验收」逐条核对。
>
> **本单范围：只做 2D。** 3D（含 CSS 伪 3D、`/board` 展示页、`echarts-gl`）**已否决，不要做，也不要"顺手试试"**。

---

## 0. 前置

1. **不要和 B1–B5 混在同一个改动里。** `FIX-PLAN-ROUND2-FOR-GPT.md` 里的 5 个待修项（计算器 CSP、导入覆盖、指纹、删除流水、部署条件）仍然优先，本单排在它们之后或并行独立分支。
2. 本单**不改数据库、不改口径**。只动 `public/`。

---

## 1. 硬约束（违反任一条直接打回）

1. **不引入 3D 相关依赖**：不装 `echarts-gl`、`three.js`、`deck.gl`、`globe.gl`。
2. **只加一个依赖**：`echarts`。从 jsDelivr 加载，**锁精确版本**（如 `echarts@5.5.1`，动手前自己 `curl -I` 确认该版本存在，不要写 `@5`）。
   - 现有 CSP（`public/index.html:7`）已经允许 `https://cdn.jsdelivr.net` → **不需要改 CSP**。如果你发现需要改，说明你引入了别的东西，停下来。
3. **ECharts 实例必须复用**：`renderAll()` 每次 Realtime 事件都会跑，禁止在渲染函数里无脑 `echarts.init()`。
   ```js
   const chart = echarts.getInstanceByDom(el) || echarts.init(el);
   chart.setOption(option, { notMerge: false });
   ```
   页面销毁/视图切换时 `chart.dispose()`。
4. **`resize` 必须节流**（≥150ms），手机横竖屏 + 侧边栏动画会连发。
5. **新样式写进 `public/styles.css`**，不许再往 `index.html` 里加第 9 个 `<style>` 块。
6. **不许用"渲染完再补 DOM"的套路做新卡片**。项目里已经有 4 个这类函数（`decorateCommissionPlatformLabels` / `decorateGmvCostLabels` / `moveSupplierPaymentLabels` / `wrapPaymentStacks`，`app.js:724-779`），依赖 `rows[index]` 和 `cells[8]` 这种位置耦合，已经很难维护。新代码直接渲染到位。
7. 一个任务一个 commit，message 带任务号（`D3:` …）。改完统一升版本号（`index.html` 里页脚 + 各资源 `?v=`）。

---

## 2. 任务卡

### P0 · 不加依赖，先做这 4 项

#### D1 删掉重复指标，重排首屏
**现状**：`heroGmv`（`app.js:679`）和 `combinedNetProfit`（`app.js:682`）渲染的是同一个值 `combinedNet`，首屏出现两次。
**做法**
- `hero` 只保留：综合净收益 + 环比 + 一行拆分（订单利润 / 其它收入）。
- `earnings-grid` 三张卡压缩成**一条横向构成条**（订单利润 + 其它收入 = 综合），或整体移除、拆分信息并入 hero。
- 被删掉的 DOM id 要同步清理：`renderDashboard` 里的赋值、`index.html` 里的节点、`tests/dashboard-regression.mjs` 里的断言。

**验收**
1. 1440×900 首屏不滚动能看到：综合净收益 + 环比、3 个待办金额、趋势图顶部。
2. 页面上同一个数字不再出现两次（截图圈出来给我看）。

---

#### D2 全量加环比
**做法**
- 新增 `periodWindow(period, month)` → `{ start, end }`，以及 `previousWindow`（同一 `dashboardDateField` 口径）。
- 首屏 4 个数字（净收益 / 待收款 / 待付款 / 待返佣）各显示：`↑ 12.4%`、`↓ 8.2%`，或 `—`。
- `period === 'all'` 时**一律显示 `—`**，不要拿半个月跟整月比。
- 配色按业务语义，不是简单的涨绿跌红：

| 指标 | 上升 | 下降 |
|---|---|---|
| 综合净收益 | 绿（好） | 红 |
| 待收款 / 待付款 / 待返佣 | 红（恶化） | 绿 |

**验收**
1. 造上月数据，验证 4 个数字的百分比方向与数值（贴截图）。
2. 切到「全部数据」→ 4 个位置都显示 `—`。
3. 切「指定月份」→ 对比的是它的上一个自然月，不是"本月"。

**回归风险**：环比必须用和卡片本身**同一个日期字段**（`dashboardDateField`），否则又造出第三套口径。

---

#### D3 KPI 点击下钻
**做法**
- 卡片加 `data-drill="receivable|payable|commission|hotel|flight"`。
- 点击 → `showView('orders')` + 设置对应筛选（`paymentFilter='unpaid'|'partial'`、`supplierPaymentFilter`、`typeSelect`）+ `updateStatusOptions()` + `renderOrders()`。
- 订单页顶部显示一条可关闭的提示：`已从经营总览下钻：未收款订单（18 笔）`。
- 用户点「重置」时清除下钻状态。

**验收（关键）**
1. 卡片显示「18 笔需跟进」→ 下钻后页脚必须显示 **共 18 笔订单**。**数字不一致就是口径分裂，直接打回。**
2. 下钻后点「重置」→ 恢复正常列表，提示条消失。
3. 移动端卡片同样可点。

**回归风险**：`applyFilters` / `clearFilters` 已有监听（`app.js` 里有两处重复绑定），别再加第三处。

---

#### D4 环图 → 横条列表
**现状**：`renderPaymentPlatformDistribution`（`app.js:712-717`）和 `renderCityDistribution`（`app.js:718-721`）各写一遍 8 色数组 + `conic-gradient`，两个环图占掉整行 1/3。
**做法**
- 改成 `Top5 + 其他` 横条：名称 / 金额 / 占比条 / 百分比。
- 8 色数组收敛为：**1 个强调色（金 `#bd843b`，给第一名）+ 1 个中性色（其余）**。
- 色板定义放 `styles.css` 的 `:root` 变量里，不要在 JS 里硬编码两份。

**验收**
1. 375px 宽不横向滚动、文字不换行成三行。
2. 两个图区块高度合计比现在减少 ≥ 50%（截图对比）。
3. 颜色只在第一名上有强调。

---

### P1 · 引入 ECharts（D5–D8）

> 先完成 D0：`<script src="https://cdn.jsdelivr.net/npm/echarts@5.x.x/dist/echarts.min.js"></script>`，放在 `shared/domain.js` 之前，锁精确版本。
> 验收：`echarts.version` 打出来；Console 无 CSP 报错；页面传输体积增量 ≤ 400KB gzip。

#### D5 趋势图换 ECharts
**现状**：`renderTrend`（`app.js:692-697`）手写 div 柱，`slice(-6)` 只显示 6 个月，GMV 与利润同轴，利润被压扁。
**做法**
- 12 个月；柱 = 月 GMV（左轴），折线 = 利润率 %（右轴）；`tooltip: { trigger:'axis' }`；`dataZoom` 只在桌面端开。
- 点击柱子 → 下钻到该月订单（复用 D3 的下钻机制 + 设置 `periodMonth`）。
- 空数据时显示 ECharts 的空状态，不要画一个 0 高度的柱子。

**验收**
1. 连续触发 50 次实时更新后，`document.querySelectorAll('canvas').length` 不增长（贴脚本输出）。
2. 点击 8 月柱子 → 跳订单页且筛选为该月，笔数与图上一致。
3. 375px 下不渲染 `dataZoom`，图表仍可读。

---

#### D6 利润瀑布图（新增）
**做法**：堆叠柱 + 透明底座，5 段：`GMV → −成本 → −直接费用 → +其它收入 → 净收益`。
**验收（财务图，算错就是事故）**
1. 五段之和 **必须严格等于**首屏综合净收益（贴两个数字）。
2. 负向段用红色系、正向段用绿色系，图例文案与账目口径一致（不要出现"毛利"这类没定义过的词）。

---

#### D7 酒店气泡图（替换现排行）
**做法**：x = GMV，y = 利润率，气泡大小 = 房晚数，Top 15；tooltip 三项都给数值；点击 → 下钻该酒店订单。
- 酒店数 < 3 时自动降级为横条排行（散点少于 3 个点没法看）。

**验收**
1. 一屏能看出"GMV 高但利润率低"的酒店（截图标注一家真实数据）。
2. 点击气泡 → 台账筛选到该酒店。
3. 2 家酒店时自动降级（贴截图）。

---

#### D8 应收账龄（新增）
**口径必须先写清楚再实现**：账龄 = 从**业务日期**（入住/出发，缺则取下单日期）到**今天**的天数；未到业务日期的订单不计入账龄。
- 分桶：`0–30 / 31–60 / 61–90 / 90+`
- UI 上标注口径（hover 提示或标题下文），不要让用户猜。

**验收**
1. 四个桶之和 **严格等于** 首屏「待收款」金额（贴数字）。
2. 未来日期的订单不落进 0–30 桶（造一条下月入住的未收款单验证）。

---

### P0 收尾

#### D9 移动端降级 + 空状态
- `≤720px`：只保留趋势图 canvas，其余图表降级为 CSS 条。
- 空状态区分「没有数据」与「有数据但为 0」：前者显示引导文案，后者显示 `¥0`。

**验收**
1. 375px 宽：无横向滚动；`canvas` 数量 ≤ 1。
2. 清空订单后：看板显示"本月暂无订单"，而不是一排 `¥0`。

---

## 3. 口径红线（不许动）

以下都不属于"展示效果"，**一个字都不许改**：

- `hotelDomain.orderProfit` / `isReceivable` / `isPayable` / `roomNights`（`public/shared/domain.js`）
- `dashboardOrders()` / `dashboardOtherIncomes()` 的筛选语义
- `sums()` 的累加方式
- 订单是否排除取消/退款订单

如果你认为某个展示需求**必须**改口径，先在交付说明里单独列出来、说明影响哪些数字，我确认后再动。

---

## 4. 现有测试怎么处理

`tests/dashboard-regression.mjs` 现在有 12 条 `assert.match(source, /…/)` 源码正则断言，其中 3 条会因为本单改动而失效（`roomNightAvgGmv` 保留、其余指标 id 可能被删）。

- **允许**更新断言以匹配新结构；
- **不允许**为了让测试过而把断言删掉不补。
- 顺带：D2/D5/D8 建议各补一条**真跑逻辑**的单元测试（照 `tests/domain-regression.mjs` 的 `vm.runInContext` 写法），而不是继续加正则。

---

## 5. 交付格式（每项）

```
D{n} {一句话}
改动文件：path:line
diff 摘要：（贴关键片段）
验收证据：
  - 命令 + 输出 / 截图
  - 数字对比（如"四桶之和 82,000 = 待收款 82,000"）
回归自测：
  - 我另外验证了：…
待确认：…
```

---

## 6. 我需要你贴的证据

我这边的 shell 起不来，全部靠你给实测：

1. `echarts.version` 输出 + Console 无 CSP 报错截图。
2. canvas 泄漏测试的脚本与输出（50 次刷新后数量不变）。
3. 下钻一致性：卡片笔数 vs 台账笔数（D3）、瀑布五段之和 vs 净收益（D6）、账龄四桶之和 vs 待收款（D8）。
4. 375px 与 1440px 两张截图（同一账号同一月份）。
5. Lighthouse 前后对比（首屏可交互时间不超过原来的 1.5 倍）。

---

## 7. 不要做

- ❌ 3D（含伪 3D、展示页、`echarts-gl`）
- ❌ 数字滚动动画
- ❌ 自动轮播面板
- ❌ 彩虹色板（8 色渐变那种）
- ❌ 把同一份数据做成"列表 + 环图 + 柱图"三种形态
- ❌ 为了好看去改 `domain.js` 的口径

---

## 附：位置索引

```
public/index.html:7                CSP（已允许 cdn.jsdelivr，本单不需改）
public/index.html:358-410          看板 DOM 结构
public/index.html:337              版本号（本单需升）
public/app.js:672                  renderDashboard（重复指标在 679 / 682）
public/app.js:692                  renderTrend（slice(-6) 在 695）
public/app.js:702                  renderRanking（703 行 `ranked` 是死变量，顺手删）
public/app.js:712                  renderPaymentPlatformDistribution（715 行 8 色）
public/app.js:718                  renderCityDistribution（720 行 8 色，与 715 重复）
public/app.js:724-779              4 个"渲染后补 DOM"函数（不要再模仿）
public/shared/domain.js            口径（红线，不许动）
tests/dashboard-regression.mjs     需要更新断言
```
