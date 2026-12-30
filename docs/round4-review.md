# 第四轮独立复审与 DS 返工单

**最新结论为第四轮本地验收通过，R4-01 已关闭。可以进入第五轮性能专项。** 本次未发布，也未操作生产数据库。

## 返工后独立复审

- 重新执行上次独立复现脚本 `tmp/codex-review-round4-race.mjs`。同一账号完整刷新后，内存、缓存、订单列表均无该行。释放延迟的旧响应后，三处仍为 false，模拟后端该账号订单数为 0。下方历史表格保留修复前的失败结果。
- 订单、其它收入、流水分别验证。删除后开始的新加载确认记录缺失，旧单条响应均被拒绝。反向时序中先加载再删除，旧快照包含该行或不含该行两种情况均未自行恢复记录，随后有效单条确认均可恢复。共 6 个反向场景。
- 核对新增浏览器断言，J4 先固定查询内容，再延迟发送响应，等待响应完成后再次核对状态。原有换号隔离、确认失败后的刷新恢复、分页及批量渲染回归通过。
- 独立重跑三份脚本语法检查、41 项 Node 测试、Edge 模拟浏览器测试、三组本地 SQL 检查及 git diff --check，全部通过。第三组 SQL 只验证空结构可执行。
- 一轮独立本地基准中，461 笔模拟订单的工作台单次渲染中位数 33.9 ms，切页 80.2 ms，当前回调 42.2 ms。未包含真实网络延迟。
- 发布前检查静态资源版本。返工前后同步脚本的 URL 均为 `shared/realtime-sync.js?v=20261230-118`。若旧版曾提供给浏览器，发布时更新缓存版本，验证实际加载修复后的脚本。另安排真实 Supabase 双设备验证。原报告第 7 节四项业务口径差异仍单列。

## 首次复审记录（下方返工要求已完成）

## R4-01　高优先级 · 迟到的单条查询会恢复完整刷新已确认不存在的订单

在本机 Edge 的模拟后端独立复现。同一账号、同一会话，不需要切换账号。服务端最终仍为 0 笔，客户端会把旧行重新写入内存、列表和本地缓存。没有证据表明该路径会把记录写回数据库。

| 观察点 | 内存 | 账号缓存 | 订单表格 |
|---|---|---|---|
| 新的完整查询成功，订单不存在 | 无 | 无 | 无 |
| 更早发起的单条查询返回旧行 | 有 | 有 | 有 |

独立模块测试中，orders、other_income、ledger_transactions 都返回 staleConfirmationApplied=true。浏览器端实际复现的是订单。

### 复现顺序

1. 复用 scripts/check-round2-browser.mjs 的 J3 夹具，账号 A 已载入 HT-A-LATE-CONFIRM。保持 A 登录。
2. 收到只含主键的删除通知，触发单条确认请求。模拟端先查到旧行并固定返回内容，延迟发送响应。原有 holdSingleSelect 在读取数据之前等待，需另设延迟响应开关，放在查询结果生成之后、route.fulfill 之前。
3. 从模拟端移除该订单。调用 loadCloudData({ allowMigration:false }) 并等到成功结束，确认内存、缓存及页面均无此单。
4. 释放第 2 步的旧响应，等实际请求结束并让批量刷新执行。三处都应继续为空。现有版本三处全部恢复旧行。

### 定位与修复边界

- public/shared/realtime-sync.js 第 210–224 行将快照中缺失的行标记为 confirmedAbsent，但保留之前的 seq。第 265–278 行仍接受 deleted、versionUnknown 与 seq 匹配的旧请求。public/app.js 第 819–828 行把返回行重新合入数组，再触发批量刷新。
- 区分「有待确认的删除」与「成功快照已确认不存在」。当删除之后发起的完整加载成功且该行缺失时，作废更早的未完成查询。对三张表统一检查。不能靠延时、忽略所有确认或关闭实时同步解决。
- 保留相反时序的正确行为。加载先开始、删除后发生时，旧快照不能裁决后来的删除。加载失败、分页不完整和流水查询失败不能用作不存在的证明。有效查询确实查到仍存在的行时仍应恢复。已经确认缺失的行可由后续新的有效快照重新引入。
- 该问题与拆分前的旧逻辑有关，本次未认定由 DS 新引入。由于直接影响本轮同步验收，需要在本轮关闭。

### 最小回归用例

从项目根目录用 Node ES 模块执行以下逻辑，合入 tests/realtime-sync-regression.mjs。当前版本三张表的 applied 都为 true。

```js
import './public/shared/realtime-sync.js'
import assert from 'node:assert/strict'
for (const table of ['orders', 'other_income', 'ledger_transactions']) {
  const sync = globalThis.HotelOperationsRealtimeSync.createRealtimeSync()
  const old = { id: 'probe', version: 7, updated_at: '2026-12-01', created_at: '2026-12-01' }
  const del = sync.receiveEvent({ table, eventType: 'DELETE', rawRow: { id: old.id }, list: [old] })
  const { loadId } = sync.beginLoad({ userId: 'A', epoch: 1 })
  const after = sync.mergeSnapshot({ table, rawRows: [], currentRows: del.list, loadId })
  sync.finishLoad(loadId)
  assert.equal(after.length, 0)
  const late = sync.acceptDeleteConfirmation({ table, id: old.id, seq: del.seq, rawRow: old })
  assert.equal(late.applied, false, table)
}
```

## 验收与交付

1. 增加上述三表回归及相反时序用例，浏览器补同账号旧响应晚到的断言。原 J3 跨账号用例保留。禁止只断言网络响应之前的空状态。
2. 确认查询失败的现有 J1 用例由测试直接再次调用确认函数。报告应区分手动调用、用户刷新恢复和自动重试。若以完整刷新作为恢复路径，补测这条真实入口即可。
3. 重新执行任务书第 4 节，记录修改前失败和修改后成功的结果，在 docs/round4-results.md 追加返工记录，列出改动文件。

## 本次独立核验

- 按第四轮备份对比 public/app.js，增加 99 行、删除 339 行。新增 dashboard-core 与 realtime-sync 两个模块，入口先于主脚本加载。保留 DS 报告第 7 节四项既有报表口径差异，后续单独处理。
- 主程序及两个新增模块语法检查通过，Node 测试 41 通过、0 失败、0 跳过。三组 PGlite SQL 检查通过，第三组只在空结构上执行。git diff --check 通过。
- 现有 Edge 模拟浏览器测试通过。5 条通知合并为 1 次订单渲染、0 次工作台渲染、1 次缓存写入。分页压力测试 1201 笔成功。上述额外乱序用例失败。
- 461 笔模拟订单的一轮独立基准中，当前回调中位数 43.4 ms，工作台单次渲染 35.6 ms，订单切回工作台 82.6 ms。仅反映本机同步执行时间，不能据此认定真实卡顿已解决。
- 本次未操作线上 Supabase，未执行真实双设备测试。
