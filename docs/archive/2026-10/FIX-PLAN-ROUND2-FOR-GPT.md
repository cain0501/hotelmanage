# 第二轮修改单 · 给实现方（GPT）

> 角色不变：**本文件作者只做 Review。** 你按本单修，我按「验收标准」逐条核对。
> 本轮结论：**方向对、执行到位，但有一项是新引入的功能性回归，不能直接上线。**

---

## 0. 先说已通过的部分（不要重做，也不要顺手改）

以下 6 项我逐行看过，**已通过验收**，本轮不要动：

| 任务 | 关键实现 |
|---|---|
| T1 密钥白名单 | `index.ts` 的 `allowedHosts` 精确匹配 + 私网拒绝 + `redirect:'error'` + 前端 `readOnly` |
| T2 输出转义 | `renderOrdersBase` / `renderLedger` / `renderOtherIncome` / `renderQueue` / `openDetails` 全部走 `escapeHtml` |
| T5 时区 | `dateKeyInChina` + `localDateKey`，`today` 与 `excelDate` 都已切换 |
| T6 应收口径 | `customerReceivableRecord` → `domainIsReceivable`，`unknown` 已从应收中剔除 |
| T7 单条写 | 表单走 `saveOrder`，清洗走 `saveOrdersSubset`，全量只留给导入 |
| T10 order_code | `IMP-{batch8}-{row}`，与 `ORD-*` 编码空间隔离 |

**T3（CSP）本身写得好，但它引入了一个回归**，见 B1。

---

## 1. 阻断项（上线前必须修完）

### B1【回归·最高优先】CSP 把金额计算器打死了

**位置**
- `public/index.html:7`（CSP）
- `public/app.js:969` `evaluateCalculation`

**根因**
CSP 是 `script-src 'self' https://cdn.jsdelivr.net https://cdn.sheetjs.com`，没有 `'unsafe-eval'`；而计算器仍在用：

```js
const result = Function(`"use strict"; return (${normalized})`)();
```

`Function()` 构造器受 `script-src` 的 eval 策略管辖 → 抛 `EvalError: Refused to evaluate a string as JavaScript`。
`calculateAndPreview()` 的 catch 会把它显示成"计算结果无效"，用户会以为是自己算式写错。

**这是本轮的净新增故障**，而且落在订单录入的高频路径上。

**做法**
用手写表达式求值器替换 `Function()`，支持：`+ - * / ( )`、一元负号、小数、任意空格。
入口已做全角归一化（`× → *`、`÷ → /`、`− → -`、`，→ ,`、去逗号），保持不动。
建议 shunting-yard（中缀转后缀 + 后缀求值），60 行内，可选 token 白名单校验。

**硬性禁止**
- ❌ 往 CSP 加 `'unsafe-eval'`
- ❌ 改成 `setTimeout('...')` / `eval` / 内联 `<script>` 等任何等价手段

**验收**
1. `grep -rn "Function(\|eval(" public/` → 0 处命中（注释除外）
2. 以下输入逐个截图或贴结果：

| 输入 | 期望 |
|---|---|
| `1680 × 2 − 100` | `3260` |
| `0.1 + 0.2` | `0.3`（不能是 `0.30000000000000004`） |
| `(1+2)*3` | `9` |
| `-5 + 10` | `5` |
| `10 / 0` | 抛「计算结果无效」 |
| `(1+2` | 抛「请输入有效的算式」 |
| 空输入 | 抛「请输入有效的算式」 |
| `1+abc` | 被白名单拦掉，不能抛 JS 原生错误 |

3. 浏览器 Console **零** CSP 报错；点"填入金额"后对应输入框值正确。

**回归风险**：`refreshFormPreview()` 依赖 calculator 的结果写回 `byId(calculatorTarget).value`，改完请确认八个 `data-calc-for` 目标都能正常回填。

---

### B2【P1】导入完成后，账号里其它订单从界面消失

**位置**：`public/app.js:1049`

```js
orders = prepared;      // ← 整个数组被替换成"本次导入的这批"
await saveOrdersBatch();
```

`renderAll()` 紧接着渲染 → 看板/台账/流水/待办只剩这批导入单，手工录入的与其它批次全部"消失"，直到用户手动刷新触发 `loadCloudData` 才回来。

对照：撤回批次时是老老实实 `await loadCloudData(...)` 的（`app.js:1066`），导入完成时反而漏了。

**做法**（二选一，推荐后者）
```js
// 方案 A：合并
const preparedIds = new Set(prepared.map(o => String(o.id)));
orders = [...prepared, ...orders.filter(o => !preparedIds.has(String(o.id)))];
// 方案 B：写完直接重载（更稳，能同时拿到服务端最终值）
await saveOrdersBatch();
await loadCloudData({ allowMigration:false, silent:true });
```

注意：无论哪个方案，`saveLocalOrders()` 写进 localStorage 的必须是**合并后**的集合，否则离线时会丢单。

**验收**（贴数量，不要截图就一句"已修复"）
1. 账号里先有 10 笔手工订单 → 导入 432 行 → 页脚显示「共 **442** 笔订单」。
2. 导入后立即打开一笔**手工订单**的详情 → 能正常打开，不是空抽屉。
3. 导入后「资金流水」页仍能看到手工订单的历史流水。
4. 断网（DevTools offline）刷新 → 手工订单仍在列表里（证明 localStorage 是合并后的）。

---

### B3【待确认·可能 P0】部署可能已经静默停止

**位置**：`.github/workflows/pages.yml:37`

```yaml
deploy:
  if: ${{ github.event.repository.visibility == 'public' }}
```

- 仓库**公开** → 这行是无害空操作，但会成为未来的陷阱（仓库一旦转私有，部署静默停更、CI 依旧绿）。
- 仓库**私有** → `deploy` 永不执行 → **站点不再更新**。

**请先回答**：仓库当前是 public 还是 private？此前版本 `20261023-51` 是怎么上线的（这个 workflow，还是别的方式）？

**做法**
- 若 public：删掉这个 `if:`，保持部署路径单一。
- 若 private：说明现有线上站点的真实来源，并把这个 workflow 的定位写清楚（只跑测试？还是根本不参与发布？）。

**验收**：一次 push 到 `main`，`deploy` job 变绿，且线上页脚版本号与仓库一致。贴 Actions run 链接。

---

## 2. 数据正确性（本周内修完）

### B4【P1】重复导入防线被「重新保存文件」绕过 → 资金流水翻倍

**位置**：`public/app.js:141`

```js
const importFingerprint = file => `${file.name}::${file.size}::${file.lastModified}`;
```

`lastModified` 是文件系统时间戳。同一个 Excel 另存一次（内容一字未改）指纹就变了 → 批次重复检查放行。

订单本身没事（`IM-xxxx` id 不变，upsert 覆盖），但 `app.js:1050` 会**再插一遍流水**：

```js
if(order.received) await saveLedgerTransaction({ kind:'customer_receipt', amount:order.received, ... });
```

→ 一笔 1000 元收款在 `ledger_transactions` 里变成两条 → **流水合计 ≠ 订单 `received`**，正好破坏 T8 的核心验收标准。

**做法（两层都要做）**
1. 指纹改成**内容哈希**：`crypto.subtle.digest('SHA-256', await file.arrayBuffer())` 取前 16 位十六进制。
2. 数据库兜底：给 `ledger_transactions` 加部分唯一索引，`saveLedgerTransaction` 在 `source='import'` 时用 `upsert(..., { onConflict, ignoreDuplicates:true })`：

```sql
create unique index if not exists ledger_transactions_import_unique_idx
  on public.ledger_transactions (user_id, order_id, kind, source)
  where source = 'import';
```

3. **附带清理**：如果线上已经产生过重复行，给一条可复核的清理 SQL（只删重，保留最早一条），**不要**在迁移里自动删。

**验收**
1. 导入一次 → 修改文件 `修改时间`（内容不变）→ 再导入 → 预览提示「该文件已导入过，请先撤回原批次」。
2. 直接对 `ledger_transactions` 重复 insert 同一组 `(user_id, order_id, kind, 'import')` → 被唯一索引拒绝（贴报错）。
3. 贴清理 SQL 与在测试库上的执行结果。

---

### B5【P2】删除订单不删流水，但提示文案说会删

**位置**：`public/app.js:956-965`

确认框写的是「订单、统计和**订单资金流水**都会移除」，实际只删了 `orders`：

```js
const { error } = await supabaseClient.from('orders').delete().eq('id',id);
```

`ledger_transactions.order_id` 是 text、无外键，流水原样留在库里。界面上因为 `app.js:630` 用 `visibleIds` 过滤了，看着像删干净了——**数据其实还在**。

**做法**：照抄 `revertImportBatch` 的写法（`app.js:1064`），先删流水再删订单，同一个 try 里：

```js
if (ledgerAvailable) {
  const r = await supabaseClient.from('ledger_transactions').delete().eq('order_id', id);
  if (r.error) throw r.error;
}
```

**验收**：删一笔有 2 条流水的订单 → `select count(*) from ledger_transactions where order_id='<id>'` 返回 0；资金流水页「已收款」合计相应减少。

---

## 3. 欠账（下一批，按此顺序）

### D1【P2】两份 domain 实现，且 AI 实际用的那份没有测试

现状：`public/shared/domain.js` 与 `supabase/functions/_shared/domain.ts` 是手抄的两份。重复本身可理解（Edge Function 打不进 `public/`），但**已经出现写法差异**：

- JS：`order?.customerPaymentStatus || order?.customer_payment_status || ...`
- TS：`order.customer_payment_status || order.customerPaymentStatus || ...`

当前两种数据形状下结果相同，但这就是漂移起点。而 `tests/domain-regression.mjs` **只测 JS 那份**——AI 真正调用的 TS 那份没有测试。

**做法**
1. 两处字段优先级改成完全一致（建议统一成「先 snake 后 camel」，因为 TS 侧实际拿到的是数据库行）。
2. 新增 `tests/domain-parity.mjs`：用 `node --experimental-strip-types`（Node 22）直接 import `.ts`，与 `.js` 跑同一批 fixture（含：返佣单、含 `profit_override` 的单、`cancelled`/`refunded`、`unknown` 收款、`received<gmv`、`no_funds`），对全部导出函数断言 deep equal。
3. 纳入 `npm test`。

**验收**：故意把 `domain.ts` 里某一行改错 → `npm test` 必须变红（贴改错→红→还原→绿的输出）。

### D2【P2】`.limit(10000)` 未落地

`index.ts:434 / 573 / 631 / 663 / 726 / 727` 仍是全表拉取。Supabase 默认 `max-rows=1000`，超过会**静默截断**。你在上一轮 Q2 答应的是「聚合走 RPC、明细走分页、AI 走服务端筛选」，这条没做。

**做法**：`summarize_business` 改成 RPC（`returns jsonb`，参数 `p_start/p_end/p_date_field/p_type`），在数据库里 `sum()/group by`；明细类工具改服务端筛选 + 分页，并在返回体里带 `truncated` 标记。

**验收**：造 1200 行测试数据 → AI 报的 GMV 与 `select sum(gmv) from orders where ...` 完全相等（贴两个数）。

### D3【P2】历史日期订正 + 口径变更告知

时区修好了，但历史上被 `toISOString()` 挪前一天的导入数据还错着。用户会发现"同一批订单，趋势图变了"。

**请给决策**：订正 / 不订正？依据什么（原 Excel 还在吗）？
**无论哪种，都要给用户一段变更说明**，讲清：哪一类订单的金额/日期会变、为什么变、变了多少。

### D4【P3】`tests/import-regression.mjs` 仍是源码正则

7 条断言全是 `assert.match(source, /.../)`，第 14 行那条正则跨度 240 字符——重构即碎。照 `tests/domain-regression.mjs`（`vm.runInContext` 跑真代码）重写。

### D5【P3】死代码与覆盖赋值

| 位置 | 内容 |
|---|---|
| `app.js:611-620` | `transactionRows` 原函数体，已被 `app.js:651` 覆盖，纯死代码 |
| `app.js:977` | 旧 `importExcel`，且引用不存在的 `mapExcelOrder` |
| `app.js:935 / 1414 / 1120 / 651` | 4 处 `x = function(){}` 覆盖赋值 |
| `index.html` | 8 段内联 `<style>` 未合并（T12 最后一步，可缓） |
| 仓库根 | `FIX-PLAN-FOR-GPT.md` 仍在（不影响发布，但属过程文件） |
| 文档 | `AI-OPERATIONS-CURRENT.md` 版本号已改，但「更新时间」仍是 2026-10-23 |

---

## 4. 需要你补的证据（我这边跑不了命令）

Review 环境的 shell 起不来（`0xC0000142`），下面这些我全是**读代码推断**，请逐条贴实测：

1. **`npm test` 全量输出**，且分两处跑：Linux CI（Actions 日志）与 Windows 本地（说明 `node --test tests/*.mjs` 的 glob 在 cmd 下是否展开）。
2. **Realtime 仍连通**：两个浏览器窗口登录同一账号，A 改一笔订单，B 自动刷新（截图 + Console 无 CSP/WebSocket 报错）。这是 CSP 上线后我最担心的回归。
3. **计算器**：Console 截图 + 一组计算结果。
4. **导入计数**：导入前后页脚数字、手工订单详情可达性。
5. **迁移幂等**：`20261023120000` 连续执行两次，贴第二次的完整输出（应无报错、无重复回填）。
6. **仓库可见性 + 最近一次成功的 deploy run 链接**。

---

## 5. 硬性约束

1. **不要动第 0 节那 6 项已通过的实现**，也不要顺手"优化"无关代码——我会对着 diff 逐行看，无关改动一律打回。
2. 不许加 `'unsafe-eval'`；不许引入 React/Vue/TS 编译/打包器。
3. 一个 commit 一件事，commit message 带上任务号（`B1:`、`B4:` …）。
4. 数据库变更必须幂等（`if not exists` / `drop policy if exists`），且不改变现有 RLS 语义。
5. 改前端后**统一升版本号**（`index.html` 里页脚 + 各资源 `?v=` 至少 3 处，改成 `20261025-XX`）。

---

## 6. 交付格式（每项）

```
B{n} {一句话}
改动文件：path:line
diff 摘要：（贴关键片段，不要整文件）
验收证据：
  - 命令 + 完整输出
  - 截图（UI 类必附）
回归自测：
  - 我另外验证了：…
待确认：…
```

---

## 7. 追加复核（第二轮反馈后）

### 7.1 代码状态：B1 / B2 / B4 / B5 全部未改动

逐条核对，与上一版**完全一致**：

| 项 | 位置 | 当前代码 |
|---|---|---|
| B1 | `public/app.js:969` | 仍是 `Function(\`"use strict"; return (${normalized})\`)()`；CSP 仍无 `'unsafe-eval'` |
| B2 | `public/app.js:1049` | 仍是 `orders=prepared;await saveOrdersBatch();` |
| B4 | `public/app.js:141` | 仍是 `name::size::lastModified` |
| B5 | `public/app.js:961` | 仍只删 `orders`，未删 `ledger_transactions` |

旁证：`public/app.js` 仍是 1686 行；`public/index.html` 三处版本号仍是 `20261024-61`。
→ **这一轮没有提交任何代码改动，Round2 尚未开始。**

### 7.2 关于「返佣平台展示修复已完成」：已落地，但建议回退重做

代码里确实有一处相关改动：

- `app.js:186` 新增 `platformName(order)`：返佣单取 `commissionPlatform`，否则取 `paymentPlatform`
- `app.js:208` 在 `settlementText()` 里：`if (mode === 'guest_pay_commission') return platformName(order);`
- `app.js:694` 付款平台分布图改用 `platformName(order)` 分组（**这一处是对的，保留**）

**问题**：`settlementText()` 的输出被当作「结算模式」在展示——
- `app.js:709` 订单表的 `settlement-badge`
- `app.js:931` 详情抽屉的「结算模式」行

改完之后：一笔返佣单在表格里显示 `携程`（原来是 `客人前台支付 · 平台返佣`），详情抽屉里出现「结算模式：携程」——**把平台名塞进了结算模式字段**，语义错了。而且详情抽屉本来就有独立的「返佣平台」一行（`app.js:931`），现在变成两处重复、其中一处标签是错的。

**正确做法（二选一）**
- A. 回退 `settlementText`，在订单表返佣分支单独加一行：
  `<small class="payment-platform">返佣平台：${escapeHtml(platformName(order))}</small>`
- B. 保留 `settlementText` 语义，另建 `platformBadge(order)` 专供展示。

无论哪种，**保留 694 行的分组改动**。

**验收**：返佣单在台账里能同时看到「客人前台支付 · 平台返佣」和「返佣平台：携程」；详情抽屉「结算模式」仍是结算模式、「返佣平台」仍是平台名。

### 7.3 B3

接受「不是线上阻断」的判断（仓库公开、Pages 正常）。仍建议删掉 `pages.yml:37` 的 `if:`，理由只有一条：仓库未来若转私有，部署会静默停更而 CI 依旧全绿。

### 7.4 执行顺序

同意 `B1 → B2 → B4 → B5 → 补证据 → D1/D2`。补充一条：§7.2 的返佣平台展示改动建议**并进 B2 同一批**提交——都在 orders 列表渲染路径上，避免两次改同一处产生冲突。

---

## 附：证据索引

```
public/index.html:7                 CSP（无 unsafe-eval）
public/app.js:969                   Function() ← B1
public/app.js:1049                  orders = prepared ← B2
.github/workflows/pages.yml:37      visibility 条件 ← B3
public/app.js:141                   fingerprint 含 lastModified ← B4
public/app.js:1050                  导入写流水（重复风险）← B4
public/app.js:956-965               deleteOrder 不删流水 ← B5
public/app.js:1064                  revertImportBatch（正确写法参照）
public/app.js:630                   visibleIds 过滤（掩盖了孤儿流水）
public/shared/domain.js             JS 版口径 ← D1
supabase/functions/_shared/domain.ts TS 版口径 ← D1
supabase/functions/ai-accounting/index.ts:434,573,631,663,726,727   limit(10000) ← D2
public/app.js:611-620, 977, 935, 1414, 1120, 651                   死代码 / 覆盖赋值 ← D5
```
