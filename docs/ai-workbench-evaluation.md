# AI 工作台评估基线

日期：2026-12-16

这份记录是第四阶段“真实案例集与持续评估”的执行基线。评估集使用脱敏后的业务场景，不包含生产客户姓名、客户订单号或材料原文；生产数据只用于统计使用量和响应时间。

## 一、生产使用快照

统计时点：2026-12-16，本轮反馈入口上线前。

| 项目 | 数量 |
| --- | --- |
| 会话 | 5 |
| 消息 | 122（用户 61、助手 61） |
| 已完成的 assistant run | 92 |
| 带 `chat_route` 的新消息 | 0 |
| 带 `feedback` 的消息 | 0 |
| 已发布知识库条目 | 5（3 条 `operation_rule`、1 条 `hotel_product`、1 条 `hotel_policy`） |

旧版本助手消息 metadata 中的 `intent` 分布：

| intent | 数量 |
| --- | --- |
| `accounting_draft` | 54 |
| `general_assistance` | 4 |
| `business_query` | 3 |

历史工具调用数量：

| 工具 | 次数 |
| --- | --- |
| `get_order_detail` | 111 |
| `draft_accounting` | 79 |
| `find_duplicate_orders` | 13 |
| `search_knowledge` | 3 |
| `draft_data_change` | 2 |

这些数据是旧版本的使用基线：它说明过去材料/建单类调用占比很高，但查询、知识问答和改单也需要独立验证，不能只用“模型感觉”判断效果。

### 响应时间基线

92 次已完成运行的耗时（`completed_at - created_at`）：

| 指标 | 秒 |
| --- | --- |
| 平均 | 10.60 |
| P50 | 9.62 |
| P95 | 20.52 |

这是引入本轮意图路由与提示词压缩之前的基线。后续用相同统计口径比较，才能判断是否真正提速；不能用单次体验代替。

## 二、评估集

文件：[ai-workbench-eval-cases.json](../tests/fixtures/ai-workbench-eval-cases.json)

- 41 条路由案例，覆盖 10 类场景：
  - 材料建单 4 条；
  - 材料/来款记账 3 条；
  - 多轮改草稿 5 条；
  - 批量改单 4 条；
  - 经营查询 10 条（月度利润、待收款、待返佣、待开票、订单详情、城市排名、待付款、其它收入、重复订单、含旅行配置的订单查询）；
  - 知识问答 7 条；
  - 记忆 2 条；
  - 旅行 2 条；
  - 通用对话 2 条；
  - 歧义回退 2 条。
- 10 条知识检索查询，对应 10 条示例知识文档；其中一条旧文档已过期，用来验证不会返回过期知识。
- 3 条材料案例包含字段级期望值，覆盖正常字段、销售字段留空和缺失字段。
- 案例文本是业务场景的脱敏重写，不是用户原始材料。

## 三、本轮可重复结果

运行：

```powershell
npm test
```

`tests/ai-workbench-eval.mjs` 会同时执行以下回归。

### 1. 意图与工具路由

| 指标 | 结果 |
| --- | --- |
| 案例数 | 41 |
| 路由通过率 | 100% |
| 意图精确匹配 | 100% |
| 核心意图召回 | 100% |
| 无多余意图 | 100% |
| 必需工具覆盖 | 100% |
| 工具边界无越权 | 100% |
| 平均可用工具数 | 4.54 / 19 |
| 平均工具缩减比例 | 76.1% |

说明：这是“真实工作流场景、明确预期路由”的回归集合，不是随机抽样。它能防止路由退化，但不代表线上每一句口语都会命中；无法归类的请求仍会安全回退到全部工具。

### 2. 知识检索

| 指标 | 结果 |
| --- | --- |
| 查询数 | 10 |
| Hit@1 | 100% |
| Hit@3 | 100% |
| MRR | 1.000 |

当前词法检索在明确的政策、规则、产品关键词查询上表现稳定；自然语言长问句的命中率仍需用后续真实问答补充。

### 3. 字段识别与人工修改

- **字段识别正确率已获得首轮实测**：2026-12-17 用 3 条材料案例调用在线脚本：

| 指标 | 首轮结果 |
| --- | --- |
| 成功 | 3/3 |
| 字段总准确率 | 95.24%（60/63） |
| 应识别字段准确率 | 88.89% |
| 销售字段留空 | 100% |
| 缺失字段识别 | 100% |
| 路由命中 accounting | 100% |
| 平均响应时间 | 9.85 秒 |

  唯一失败字段是 3 条案例的 `guest_names`：原始 `draft_accounting` 入参中已有“张先生/李女士”，但 `normalizeAccountingDraftFromText` 在用户提示没有带标签的“入住人：…”时用空值覆盖了模型从材料提取的入住人。已修复为只在用户文本明确带标签时覆盖，并在无活动草稿的账务请求中去掉活动草稿工具以减少多余调用。**需要复跑同一组 3 条案例确认修复后的准确率**；95.24% 是本轮修复前基线，不改写成未实测的 100%。
- **人工修改字段数已开始采集**：点击“填入表单”时记录表单快照，订单保存成功时比较变化，并写回 `order_intake_drafts.applied_field_changes` 和 `applied_changed_fields`。只保存字段 ID 和数量，不保存材料原文；未修改直接保存时计数为 0。该指标是“表单字段变化数”，不等同于字段级语义正确率。
- 采集查询：

```sql
select id, applied_field_changes, applied_changed_fields, applied_at
from public.order_intake_drafts
where user_id = auth.uid()
  and status = 'applied'
order by applied_at desc;
```

#### 在线字段评估脚本

```powershell
$env:EVAL_ACCESS_TOKEN = '<当前登录用户的 Supabase access token>'
npm run eval:material
Remove-Item Env:EVAL_ACCESS_TOKEN
```

- 获取 token：在已登录的工作台浏览器控制台执行 `copy((await supabaseClient.auth.getSession()).data.session.access_token)`，只粘贴到本地环境变量；它是短期凭据，不要提交到仓库或聊天记录。
- 脚本会调用部署的 `ai-accounting`，对 3 条材料案例请求 draft，并按 `draftExpectation` 计算：字段命中率、present/blank/missing 分别准确率、销售字段是否保持空白、路由是否命中 accounting、是否调用 `draft_accounting`、响应时间。
- 评估请求使用 `conversation_id: null`，不会保存对话消息或草稿；仍会消耗当前账号的模型额度，并在 `assistant_runs`/tool calls 留下审计记录。
- 脚本在缺少 `EVAL_ACCESS_TOKEN` 时会直接提示，不会发出请求。

脚本入口：[ai-material-eval.mjs](../scripts/ai-material-eval.mjs)；计分函数：[ai-material-eval-lib.mjs](../scripts/ai-material-eval-lib.mjs)。

## 四、用户纠正与反馈入口

助手消息现在支持：

- “准确”：记录正向反馈；
- “需纠正”：弹出输入框记录纠正文本。

反馈保存在 `assistant_messages.metadata.feedback`，例如：

```json
{
  "rating": "incorrect",
  "correction": "入住日期应为 12 月 21 日",
  "created_at": "2026-12-16T..."
}
```

查询示例（仅限自己的记录，受现有 RLS 保护）：

```sql
select id, conversation_id, metadata->'feedback' as feedback
from public.assistant_messages
where user_id = auth.uid()
  and metadata ? 'feedback'
order by created_at desc;
```

反馈不会写入订单、不会自动变更知识库或记忆，也不进入其他用户上下文。

## 五、模型与提示词比较约定

后续变更模型或提示词时，使用同一评估集，按以下步骤记录：

1. 保持账号权限、材料、日期等条件一致；
2. 只改变一个变量（模型、提示词版本或检索配置）；
3. 记录路由通过率、工具数、字段差异、知识 Hit@1、响应时间和用户纠正；
4. 对同一批材料至少跑两轮，再比较结果，不以单次主观感受替换模型。

工具调用、路由和消息反馈都已带审计字段，便于回溯。评估集本身不包含真实客户数据，可以提交到仓库并长期回归。

## 六、剩余工作

- 修复 `guest_names` 覆盖问题后，用同一在线脚本复跑 3 条材料案例，确认字段识别正确率；首轮 95.24% 已记录，不提前改写成 100%；人工修改字段数遥测已部署，等待实际应用草稿后产生样本；
- 评估材料按页来源片段与扫描版 PDF/OCR 的必要性；其中按页来源片段需要先确认是否允许把材料原文或片段写入数据库；
- 只有在真实案例显示词法检索不足时，再评估 embedding / pgvector。
