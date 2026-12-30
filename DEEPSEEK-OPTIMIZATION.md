# 奢隐旅业助手优化执行单 v2

依据 hotel-operations 生产库只读审查和本地代码复核编写，替代上一版。执行人是 DeepSeek。本文是实施任务单，所有复选框初始均为未完成。

## 从这里开始

**第一轮只做 00、01、02、03 的本地实现和隔离测试。** 先交付对账工具、停止读时删账、修复导入覆盖和付款状态误判。不要为等待历史账务确认而停下独立的代码修复。完成后汇报测试证据、未决事项和下一轮计划，不自动发布。

| 轮次 | 交付物 | 进入下一轮的条件 |
|---|---|---|
| 第一轮 | 00–03 对账、流水保留、导入保护 | 能复现旧问题，新测试通过，历史差异有单独核对清单 |
| 第二轮 | 04–07 迁移核对、权限、事务、导入撤回 | 权限矩阵完成评审，测试库通过失败回滚和并发用例 |
| 第三轮 | 08–10 分页、性能、模块拆分 | 新旧报表对照一致，给出前后实测，桌面和手机回归通过 |

### 操作边界

- 先看 `git status --short` 和现有修改。保留中文界面、移动布局、原生 JS、Supabase 和已有业务入口。不换框架，不整理个人文件，不重置工作区。
- 本任务授权范围是本地代码、测试、待审 SQL 和文档。使用合成数据、隔离测试库。**禁止在线上执行写入、部署临时函数、使用 service_role 绕过权限、补记迁移、改账号、删索引或自动平账。** 没有只读权限就记录缺口，不能通过额外部署获取访问。
- 当前旧版网页加载云端数据可能删除流水。不要用生产账号打开旧版页面做回归。禁止把生产密钥、客户资料、订单明细或数据库备份放入仓库、日志或聊天。
- 变更按任务分组，先写失败用例，再改实现。未经确认的业务规则做成提案或阻止不确定的写入，不擅自调整历史账务和现有员工授权。
- 任何上线都须另行授权。上线前由有权限的负责人确认可恢复的备份、隔离环境恢复演练、发布顺序和回退方案。当前没有完成这些操作。

## 审查基线与证据边界

以下是上次生产只读查询的快照。数据会变化，验收看差异和业务不变量，不把这些数量硬编码进应用或测试。

| 项目 | 已核实 | 不能据此推断 |
|---|---|---|
| 数据规模 | public 下 20 张普通表，2 个有订单的账号，461 笔订单，520 条流水，38 条其他收入 | 账号总数或业务峰值 |
| 对账 | 460 笔非取消及退款订单四类金额匹配。1 笔取消订单供应商已付字段为 1,300 元，对应付款流水缺失 | 钱是否付过、是否退回、流水是否被删除 |
| 导入 | 375 笔使用 IM- 数字编号，关联导入批次的订单为 0，批次表为空 | 过去一定覆盖过订单，或从未覆盖 |
| 重复与关联 | 同账号非空订单编号重复组为 0，带订单号但找不到所属订单的流水为 0。相同账号、供应商、确认号、服务日期有 4 组共 8 笔，进一步比较均有字段差异 | 这 8 笔应合并或删除 |
| 数据库 | 本地 16 份迁移，线上登记 13 份。两类流水防重索引存在，订单、其他收入、流水已加入实时同步 | 本地 SQL 与线上定义完全一致 |
| 云端函数 | 清单仅见 admin-users v1、ai-accounting v48，均为 ACTIVE | 部署源码已与本地逐行比对，或过去从未有临时函数 |

## 第一轮 · 先阻止新增差异

### 00 交付可复跑的只读对账和人工核对单

在 `scripts/supabase-readonly-check.sql` 现有结构检查基础上，单独新增汇总对账 SQL 和测试样本。先在隔离库运行。SQL 使用只读事务、超时限制和显式结束，输出汇总及差异分类，不导出旅客信息。

1. 按 `user_id + order_id` 预聚合流水，再关联订单。客户实收、平台返佣按流水原符号，供应商已付、直接费用对流水求和后取反。按分比较，同时区分“无流水”和“净额为零”。单列退款、无订单关联流水和孤立流水。今后加入退款后分开显示原始额、退款额和净额。
2. 分组报告正常、取消、退款订单的差异笔数和差额。按账号检查重复编号、疑似重复业务组合、批次声明行数与实际行数。识别旧编号时不推断来源批次。不得把线上快照写进开发样本。
3. **1,300 元差异交负责人核对**。核对供应商付款凭证、退款凭证、结算单和历史备份。记录实际付款、已退金额、日期、依据和审核结论。凭证不足保留“待核实”，不清零、不补流水、不改订单状态。只有负责人确认后才另拟更正方案。
4. 4 组疑似重复记录仅列复核原因。按产品、客人、金额、拆单关系人工辨别，禁止自动合并。历史覆盖只能结合原表和备份判断。

**验收**：合成样本覆盖两账号同订单号、一笔取消单缺付款流水、两笔互抵流水、部分退款和正常拆单。对账不跨账号抵消，不把无流水当作已冲销，不修改任何业务表。

### 01 停止读取时删账，分开处理取消和退款

定位 `loadCloudData` 约 790 行、`purgeFailedOrderLedgers`、`removeLedgerTransactionsForOrder`、订单提交约 1605 行、`deleteOrder`、`revertImportBatch`、`orderLedgerSnapshot` 和 `transactionRows`。

1. 移除登录、刷新、同步时对取消或退款订单的流水删除。保存取消状态也不得抹除历史收付款。检查订单删除、导入撤回及数据库级联行为，防止从其他入口误删。
2. 订单取消仅改变履约状态。实际退款须有明确金额、日期、关联订单和唯一操作标识。使用冲销或退款记录保留原流水。金额不明时进入待核对，不自动产生现金变动。恢复订单时按已存在的事实计算，避免从零再次入账。
3. 区分经营看板的有效订单、现金流水和待退款金额。当前有从订单快照生成流水的逻辑，逐项列出哪些类型取真实流水、哪些历史记录需要快照兜底。同一笔钱只计算一次。不能因取消订单而隐藏真实资金变动。
4. `tests/ledger-regression.mjs` 当前明确断言必须删除流水和从零恢复。用新行为测试替换这些冲突断言，保留其他防重复保障。同步更新相关说明。

**验收**：收 10000，取消后仍能看到收款，确认退 8000 后保留两笔记录，客户侧净流入 2000。该差额不自动记作利润。重复提交退款、刷新、恢复订单均不重复入账。仅加载页面不会写入或删除资金记录。

### 02 修复跨文件订单覆盖

定位 `mapExcelRow`、`importExcelPreview`、`commitPendingImport`、`syncOrderRows`，约在 app.js 1541、1613–1697、158–167 行。

已复现：两个不同酒店分别作为两个文件的首条记录，都会生成 `IM-0002`。确认导入时只改了展示编号，随后按 ID 合并并按 `user_id,id` 更新。文件指纹只能识别相同文件。

第一轮若暂未具备原子批量写入能力，先完成解析、预览和冲突检查，保留预览并阻止不安全提交。第 07 项完成后再开放新版正式导入。

1. 先提取可独立测试的行映射函数。解析时在过滤空行之前保留工作表原始行号。区分内部 ID、展示编号、文件指纹、批次 ID 和来源行。
2. 新导入订单使用独立 UUID 字符串，兼容已有文本 ID。保留旧 ID 及关联记录。用用户、批次、工作表和原始行号识别同一次导入的重试，确保不会仅靠每次随机生成 ID 来防重。撤回后重导须区分新一轮导入。
3. 仅插入当前批次的新记录。发现意外主键冲突时中止并提示，禁止覆盖其他批次。去掉导入路径中对全部缓存订单的 `saveOrdersBatch()` 调用。云端成功后再更新页面和本地缓存。
4. 给出只读核对清单：旧 IM- 编号、批次声明行数与实际行数差异、找不到所属订单的流水。列出需要原 Excel 或备份复核的记录。不得自动恢复、重编号或推断历史金额。

**验收**：A、B 两个文件各两条不同订单，导入后共四条，A 的字段和流水不变。重复提交 B 不增加订单或流水。表头前有说明、表内有空行时来源行号仍准确。另一个账号导入同一文件互不影响。

### 03 让付款状态与实收金额一致

定位 `mapExcelRow` 的付款状态兜底和 `received` 赋值，追踪到表单、数据库约束、统计、筛选、数据待办和 AI 查询。

- 已复现空状态、金额 100 会产生 paid 和实收 100。改为未确认，不能自动推定已收、未收或退款。第一版可在预览中拦截此类行，展示行号和原因，要求明确后再提交。若持久化新状态，先同步全部读写端及约束。
- 明确区分订单总额和实际收款。部分收款缺少实际金额时提示补录。未知文本、退款、零金额和负数分别测试，不得统一回落到 paid。不得批量改写老订单。

**验收**：空白或未知状态不会生成实收流水。总额 100、确认已收 40 时实收 40、待收 60。确认已收全款的正常样本金额保持不变。

## 第二轮 · 核对生产差异，再改写入流程

### 04 核对迁移与部署清单

| 未登记的本地版本 | 已看到的线上证据 | 仍需比对 |
|---|---|---|
| 20261113090000 | 10 个订单扩展字段、附件表、3 个索引、6 条相关策略、私有附件桶 | 类型、默认值、约束、索引条件、附件路径与归属规则 |
| 20261114110000 | 批量替换函数含渠道更新和 __ANY__ 分支 | 函数完整定义、作用范围、确认与授权条件 |
| 20261229130000 | travel.raw_price 已存在，默认关闭 | 目录字段、实际授权逻辑及报价展示行为 |

- 逐项输出“相同、部分相同、缺失、未验证”对照表。先用空白测试库按 README 初始化，再用模拟现网状态的测试库演练升级。检查根目录建表脚本及迁移目录外的 SQL 依赖。
- 缺登记不代表未执行。不得整体重放、直接推送全部迁移或编辑已应用的历史文件。定义不一致时，提供新的增量迁移、影响范围和回退步骤。完全一致的登记修复单独交负责人审核。
- 核对两个已部署函数的版本与本地来源，无法获取部署源码时明确标注。保留 AI 草稿确认、报价默认关闭和预订入口限制。

### 05 先评审权限矩阵，再在测试库验证

生产 20 张普通表都启用了 RLS。现有订单及流水策略限制用户归属，但资金流水查看或 AI 工作台权限也被用于放行本人流水增删改，AI 权限还可用于新增和修改本人订单。此处描述策略条件，未以真实员工身份执行写操作。

| 仅具有的能力 | 建议允许 | 验收时必须验证 |
|---|---|---|
| 看板或流水查看 | 业务所需的本人数据读取 | 无法通过界面、直接数据请求或 AI 确认写账 |
| AI 工作台 | 查询获准范围、生成草稿 | 确认时重新校验订单和资金权限 |
| 订单编辑 | 修改获准的非资金字段 | 不得借修改订单金额绕过收付款授权 |
| 收付款、退款与冲销 | 按明确授权分别登记 | 保留原始事实、操作者和操作标识 |

以上为待确认的目标矩阵。先列出当前角色与工作流的影响，尤其是兼任财务的操作员，未经确认不改变现有账号。检查前端、数据库表权限、RLS、RPC 和后台函数。用两个合成账号分别覆盖正常操作、越权拒绝、撤销权限后重试、返回零行时禁止误报成功。测试同时检查数据未被改变。

官方诊断有 1 个函数搜索路径告警、匿名和登录角色各 6 条高权限函数执行告警、1 项泄露密码保护告警。按函数去重，核对必要调用方和授权边界，保留必要的业务入口。配置项单独交负责人处理。告警数量不能当作独立漏洞数量。

### 06 订单、流水和关联草稿一次提交

当前代码先写订单，再更新草稿，再逐条写流水。失败时仅回滚页面变量。流水不可用时还可能静默跳过写入。

- 新增 Postgres 事务函数，通过 Supabase RPC 调用。一次校验并保存订单、资金变动和可选 AI 草稿应用状态及差异记录。没有关联草稿时正常保存。检查所有收付款入口，避免绕过统一逻辑。
- 服务端按用户和订单读取旧值并处理并发，使用版本校验或等效冲突检测。过期编辑提示重新核对。金额使用精确小数，统一正负方向与舍入规则。
- 复用现有 `transaction_key` 唯一约束。一次用户操作保留稳定请求 ID，超时重试同一请求返回原结果。同一键携带不同内容应报冲突。不得吞掉所有唯一约束错误。
- 区分“提交失败”“结果未知”“已保存但刷新失败”。失败保留表单和草稿，未确认成功前不清除重试标识。需要写流水但依赖不可用时明确阻止云端成功提示。检查其它收入提交失败后的本地状态恢复。

**验收**：分别模拟流水失败、草稿更新失败、提交成功后响应丢失、两台设备同时编辑。前两种数据库无部分提交，第三种重试只入账一次，第四种不会静默覆盖。手工订单、AI 订单、返佣订单均测试。

### 07 批量导入和撤回

- 将建批次、写本批订单、写流水合并成一次数据库事务。大文件若需分块，先暂存后统一提交，未完成批次不得参与报表。避免逐条网络请求和失败后遗留 active 批次。
- 在数据库端处理同一用户同一文件并发提交。检查既有 `import_key` 约束与批次状态约束。预览查重只用于提示。撤回后重导保留原批次历史并区分新一轮流水键。
- 撤回按数据库中的用户和批次定位全部订单，不能依赖浏览器当前页的 ID。提交前显示影响笔数、金额和后续手工变动。存在后续收付款或人工修改时阻止自动撤回，列出需人工核对的订单。纯导入错误采用可追溯作废或冲销，保留审计信息。

**验收**：第 50 行错误时没有半批数据或不可重试的批次。并发双击仅一批生效。撤回 B 不影响 A，重导 B 仅一份有效数据。模拟 1000 行，记录请求数和耗时，写请求数不随流水笔数逐条增长。

## 第三轮 · 数据完整性和性能

### 08 分页和统计

- `loadCloudData` 约 775 行对三张表全量查询，未验证返回是否完整。先以稳定排序、唯一 ID 作次排序和分批读取修复截断。失败不得用半份缓存覆盖完整数据。
- 再将看板聚合移到数据库，列表按需分页。保持日期口径、筛选、导出、其他收入、客户实收、供应商已付、返佣和直接费用一致。所有全局统计独立于当前页。
- 验收用超过测试库单次返回上限的记录，包含同日订单、跨月退款、零成本、取消和返佣。逐项核对数据库总数、看板、筛选结果和导出金额。首尾页无遗漏或重复。

### 09 减少重复渲染和首屏负担

- 检查 `applyRealtime*Change` 和 `renderAll`。按 ID 合并事件和保存响应，批量刷新当前可见区域，隐藏模块切换进入时再更新。换账号清理旧订阅、旧请求和缓存。
- 检查 index.html 971–978 行。按首次使用加载 XLSX、Mammoth，图表库按看板实际需要加载。保留本地 vendor 文件，加载失败允许重试，避免重复绑定。
- 验收对比同一数据集下的初始下载量、单笔变动渲染次数、批量导入耗时。手机端验证切页、筛选、弹窗输入、图表和文件导入。

### 10 依据实测处理索引和策略

- 上次诊断列出 17 项外键缺配套索引、39 项 RLS 身份计算、16 项统计期未使用索引、5 项多条宽松策略、2 组重复索引。健康诊断无告警。只选择真实查询受影响的项目做对照测试。
- 对照 orders_pkey 与 orders_user_id_id_key、other_income_pkey 与 other_income_user_id_id_key。先核实主键、唯一约束、外键依赖及写入冲突目标。禁止直接删除约束或按“未使用”批量清理。
- 在测试库比较相同数据规模、同一权限身份下的执行计划、耗时和写入开销。修改 RLS 前后跑同一套授权矩阵。数据库耗时与网络、前端渲染分开报告。

#### 业务模块和样式整理

1. 清点 `importExcel`、`importExcelFixed`、`importExcelPreview` 和约 1697 行的运行时覆盖。核对所有事件入口后只保留预览、确认这一条链路。一次选文件只解析一次。
2. 按导入、资金计算、订单存取、实时同步、页面渲染、AI 会话逐个提取模块。复用 shared 下的纯函数。保持现有静态部署和脚本加载顺序可用。每拆一块运行测试，避免一次重写整个 app.js。
3. 分拆 `supabase/functions/ai-accounting/index.ts` 的请求路由、工具执行、材料解析和模型调用。复用已有模块，保持响应格式、权限、价格展示、草稿确认流程和错误处理。用固定样本验证，无需真实付费调用。
4. 梳理 HTML 内联样式与 styles.css、ai-workbench.css、data-pages.css、dusk.css 的覆盖关系。仅移除已验证无效的规则。对比桌面和手机的看板、订单、流水、AI 页面截图。
5. 对根目录无关文件仅给整理建议，不移动或删除。不要把生成资料和私有文件加入提交。

## 交付、验证与回退

- 在仓库根目录运行 `node --experimental-strip-types --test tests/*.mjs`。前次 Node 24 基线为 31 项通过，其中部分只检查代码文本。同步更新 tests 下的 ledger、import、order-draft 和 dashboard 回归用例。原导入测试要求按旧 ID 合并订单，原流水测试要求取消后清理记录，须以新的行为断言替换冲突项并保留防重覆盖。
- 每项交付改动文件、复现步骤、修复前后结果、完整测试输出摘要和 `git diff --check` 结果。区分纯函数、模拟请求、隔离数据库和浏览器实际验证。无法运行时写明缺口，不能用正则测试替代事务或权限验证。
- 发布方案需列出数据库、后台函数、前端及缓存版本的顺序，确认旧客户端无法继续删除流水。新写入路径异常时先暂停相关写入并保留查询。不得回退至自动删账的旧客户端，不得通过恢复旧快照覆盖上线后新交易。
- 发布前后用相同统计口径对账，记录期间合法新增变动。出现无法解释的差异、跨账号访问、重复写账或部分提交时停止发布并报告。仅审查通过的任务可勾选。每轮结束追加已验证内容、未决事项和下一步。

## 进度

- [ ] 00 只读对账工具与核对单已交付（历史金额结论另记）
- [ ] 01 取消、退款与读取流程保留历史
- [ ] 02 跨文件导入隔离与防覆盖
- [ ] 03 未确认收款不自动入账
- [ ] 04 三份迁移与部署差异核对
- [ ] 05 业务权限矩阵与隔离测试
- [ ] 06 订单、流水和草稿原子提交
- [ ] 07 批量导入、重试和撤回
- [ ] 08 分页和汇总对照
- [ ] 09 按需渲染与加载
- [ ] 10 数据库性能实测、模块整理与最终回归

**单独记录的人工事项**：1,300 元差异待核实，4 组疑似重复业务待辨别，员工授权矩阵待确认。以上事项不因代码测试通过而自动关闭。

---

## DeepSeek 第一轮执行记录（待 Codex 复审）

执行范围：仅 00、01、02、03 的本地代码、测试、待审 SQL 和文档；本轮未提交、未推送、未部署，未连接生产库，未改写任何历史账务。以上复选框按“仅审查通过的任务可勾选”保持未勾选，待复审后由审查方更新。

### 00 只读对账工具与人工核对单（本地已交付）

- 新增 `scripts/supabase-reconcile-readonly.sql`：只读事务、`statement_timeout`/`lock_timeout`、`rollback`，输出汇总、差异/例外明细、取消与退款现金、孤立/无关联流水、重复编号、疑似重复业务、批次声明/实际行数、旧 `IM-` 编号共 8 段结果；按分比较、按账号隔离、不跨账号抵消，不输出旅客信息，区分 `no_flow`、`missing_flow`、`net_zero_match`、`net_zero_difference`、`amount_mismatch`。
- 新增 `tests/sql/00-reconcile-sample.sql`：合成样本覆盖两账号同订单号、取消单缺付款流水、两笔互抵流水、部分退款、取整差异、正常拆单、疑似重复、批次行数差异、旧编号与孤立流水等。
- 新增 `scripts/check-reconcile-sql.mjs`、`tests/reconcile-sql-contract-regression.mjs`：在隔离 PGlite 中实际执行 fixture 与对账 SQL 并断言结果，另有静态契约检查；`package.json` 增加 `test:sql` 与 `@electric-sql/pglite@0.6.4` 开发依赖，生成 `pnpm-lock.yaml`。
- 新增 `docs/reconciliation-manual-review.md`：人工核对单模板；1,300 元供应商付款差异保持“待核实”，4 组疑似重复只列复核项、禁止自动合并。

### 01 停止读取时删账与取消/退款处理

- 新增 `public/shared/ledger-core.js`，并接入 `public/app.js`、`public/index.html`、`public/styles.css`、`public/dusk.css`。
- 移除 `removeLedgerTransactionsForOrder`、`purgeFailedOrderLedgers`、`loadCloudData` 中的取消/退款流水清理、保存取消单时的删账、`deleteOrder` 与旧 `revertImportBatch` 的删账路径；读取、同步、保存取消状态都不再删除历史收付款。
- `ledgerAvailable` 时以真实流水展示（含取消/退款订单及孤立/无关联流水），仅在流水不可用时用订单快照兜底；取消只改履约状态。收 10000 后取消仍保留收款，显式退款 8000 产生独立负数记录，客户净流入 2000，不自动记作利润；流水页新增“待退款 / 待核对”卡片。
- 订单保存的收付款变动统一走 `ledgerCore.buildOrderLedgerChanges`，保留 `mutationKey` 幂等重试；新增“登记退款”（金额、日期、备注、独立操作标识，且不超过客户已收净额）。已有资金事实或流水的订单禁止删除；批次撤回暂时禁用并提示。
- 新增 `tests/ledger-cash-regression.mjs`，重写 `tests/ledger-regression.mjs`（替换旧“必须删账/从零恢复”断言，保留防重复覆盖）。

### 02 跨文件导入隔离与防覆盖（第一轮先阻止不安全提交）

- 新增 `public/shared/import-core.js`，提取 `findImportHeader`、`extractImportOrders`、`mapExcelRow`、`planImportBatch` 等纯函数；在过滤空行前保留工作表原始行号；新订单使用 UUID，展示编号为 `IMP-{批次前8位}-{行号}`，不再生成 `IM-` 或按旧 ID 覆盖其他批次；用用户、批次、工作表、来源行识别同轮重试，新批次 ID 代表新一轮。
- 预览改为只读查重 `findExistingImportBatch`，不再写入 `import_batches`；移除 `saveOrdersBatch` 与旧导入入口。按任务单要求，第一轮正式提交 `commitPendingImport` 仅提示“暂未开放”，不会写订单、批次或流水；`planImportBatch` 尚未接入真正原子写入，留待 07。
- 新增 `tests/import-planning-regression.mjs`，重写 `tests/import-regression.mjs`。

### 03 付款状态与实收金额一致（导入预览范围）

- 空白/未知付款状态归为 `unknown`、实收 0，并在预览列出原始行号与原因；退款状态要求补录退款金额、日期、唯一操作标识；零金额、负数不落为 `paid`。
- 已收款且无显式实收金额时按 GMV；显式实收 40、GMV 100 得到 `partial`、实收 40（待收 60）；显式实收金额无效时不回落到 `paid`。未批量改写任何历史订单。

### 本轮测试证据

- `node --check public/app.js`：通过（exit 0）。
- `node --experimental-strip-types --test tests/*.mjs`：34 tests，34 pass，0 fail。
- `node scripts/check-reconcile-sql.mjs`：`Reconciliation SQL isolated PGlite test passed`（隔离库，非生产库）。
- `git diff --check -- public scripts tests docs package.json pnpm-lock.yaml`：exit 0（仅有 CRLF 换行提示）。
- 工作区基线：HEAD `b793138`，所有改动未提交、未推送；`.gitignore` 的既有修改与既有未跟踪文件未处理。

### 未决事项

1. 生产库本轮零访问：未执行生产对账、未部署、未改账；1,300 元差异与 4 组疑似重复仍需负责人核实。
2. 02 正式导入仍停用，只有纯函数与源码契约测试；`import_batches` 现有唯一指纹与“撤回后重导”的轮次语义需在 07 设计新批次/迁移；未做真实浏览器与后端导入 E2E。
3. 03 仅覆盖导入预览；手动订单表单仍保留 `paymentStatus==='paid'` 时 `received=gmv` 及供应商状态强制赋值逻辑，是否本轮一并收紧待复审确认。
4. `saveLedgerTransaction` 在流水不可用时静默返回，统一的原子提交与失败提示属 06 范围；退款入口已额外检查 `ledgerAvailable`。
5. 未做真实浏览器/视觉回归，流水卡片 5 列布局仅静态修改。
6. `deleteOrder` 收紧为仅可删除无资金事实订单、批次撤回暂时禁用，属行为变更，需复审确认。

### 下一步

暂停在 00–03，等待 Codex 复审第一轮；不开启 04–10。复审通过并另行授权后再进入第二轮。

---

## DeepSeek 第一轮返工执行记录（Codex 复审意见，待再次复审）

Codex 第一轮复审结论：暂不通过验收。本轮只处理复审列出的 1–6 项，保留已完成的模块拆分、只读对账和停止自动删除流水的改动；不进入第二轮，不部署，不修改生产数据库，未提交、未推送。复选框继续保持未勾选。

### 1. Excel 付款状态改用明确白名单

- `public/shared/import-core.js` 新增 `IMPORT_PAYMENT_STATUS_ALIASES`，先去除空白、下划线、连字符和常见标点，再按精确白名单匹配；只有明确的“已收 / 已收款 / 已结清 / 已付清”等才映射为 `paid`。
- “未结清”映射为 `unpaid`；“是否已收待核对”“已收待确认”“已收待核对”“是否已收”等映射为 `unknown`；未命中白名单的文本保持未识别并进入 `unknown`。不再使用“包含已收即全额已收”的子串规则。
- `tests/import-planning-regression.mjs` 新增上述文本的行为用例，验证不会自动生成全额实收、预览显示待核对问题；原有“已收款”“已结清”正常样本仍为 `paid`。

### 2. 数据库原子校验完成前暂停正式退款写入

- `public/app.js` 的 `registerOrderRefund` 不再弹金额、日期、备注，不再调用 `saveLedgerTransaction`，不写入退款流水，也不修改订单；入口仅提示“登记退款暂未开放：多设备并发退款需要数据库在同一事务中原子校验可退金额。当前版本仅保留计算与测试，不会写入退款流水或修改订单”。
- 退款按钮文案改为“登记退款（待数据库校验）”。`public/shared/ledger-core.js` 中 `customerCashForOrder`、`assertRefundWithinNet`、`buildRefundLedgerRecord` 的计算与校验逻辑保留，供数据库原子校验接入后复用。
- `tests/ledger-cash-regression.mjs` 新增两个不同操作编号的并发退款场景：原始收款 100 元，两个独立设备分别使用 `refund:device-a-operation-1` 和 `refund:device-b-operation-2` 各退 80 元；两者基于同一旧缓存都能通过前端校验，生成两条不同 `mutationKey` 的退款记录，合并后客户净额为 -60 元。测试明确证明仅靠前端缓存校验无法防止并发超额退款；同时提取并执行现有的 `registerOrderRefund`，验证只出现暂停提示、没有任何写入。相同操作编号的重复提交仍由既有幂等测试覆盖。

### 3. 区分历史兼容数据与流水加载异常

- `public/shared/ledger-core.js` 新增 `LEDGER_DATA_MODES`、`resolveLedgerDataMode`、`ledgerDataNotice`。`orderCashRows` 仅 `ready` 使用真实流水（含退款），`legacy` 才使用订单快照并标记不完整，`error` 返回空结果；`customerCashForOrder` 在 `error` 时返回 `available:false`、`netCents:null`；`pendingRefundAmount` 在 `error` 时返回 `null`；`assertRefundWithinNet` 在流水不可用时抛错。
- `public/app.js` 的 `loadCloudData` 明确区分：查询成功为 `ready`；资金流水表缺失（`42P01`/`PGRST205`/404）为历史兼容 `legacy`；其他查询或网络错误为 `error`。流水页新增 `#ledgerDataNotice` 提示区域，`error` 时汇总和明细显示“—”及加载失败说明，不使用订单快照；`legacy` 时显示“历史兼容模式…可能遗漏退款”。最近流水与订单详情同步显示不完整提示。订单表单若在 `error` 状态下产生收付款变动，保存被阻止；登记收款/返佣在 `error` 状态下也被阻止。
- `tests/ledger-cash-regression.mjs` 新增行为测试：`ready` 保留收款和退款两行且待退款 2000；`legacy` 才回退快照且 `complete:false`；`error` 返回空流水、待退款 `null`、退款校验抛错，提示包含“加载失败”“未使用订单快照替代”“可能遗漏退款”。`tests/ledger-regression.mjs` 增加状态区分和页面提示的源码契约检查。

### 4. 删除订单必须依赖流水可用性与服务端一致性保证

- `public/shared/ledger-core.js` 新增 `orderDeletionGuard`：流水不可用、加载失败或处于 `legacy` 快照兼容时返回 `ledger_unavailable`；订单存在资金事实返回 `cash_facts_present`；本地缓存存在流水行返回 `ledger_rows_present`；即使本地缓存为空，没有服务端一致性保证仍返回 `server_consistency_required`。
- `public/app.js` 的 `deleteOrder` 不再直接依本地缓存判断后调用客户端 `orders.delete()`，改为统一调用上述守卫并传入 `serverConsistencyAvailable:false`；当前所有删除路径都保持阻止，直到服务端提供在同一事务中校验无流水并删除的原子入口。删除按钮文案改为“删除订单（暂未开放）”。
- `tests/ledger-cash-regression.mjs` 新增删除守卫行为测试：`error`、`legacy`、`ledgerAvailable=false` 均拒绝；存在现金事实或流水行拒绝；`ready` 但本地缓存为空且无服务端保证仍拒绝；仅显式提供 `serverConsistencyAvailable:true` 时理论上允许。`tests/ledger-regression.mjs` 校验客户端已无 `from('orders').delete()`。

### 5. 修复登记收款和返佣的金额校验

- `public/shared/ledger-core.js` 新增 `validateRegisterAmount` 与 `planRegisterEntry`：空值、非数字、非有限数字、`NaN`、`Infinity`、`1e999`、0、负数（含用负数收款代替退款）以及超过可登记金额的输入全部拒绝；金额按分计算。收款可登记额为 GMV 减已收，返佣可登记额为预计返佣减已收返佣；等于可登记金额的边界允许。
- `public/app.js` 的 `addPayment` 入口改用 `planRegisterEntry`，校验通过后才更新订单并写入正数流水；移除了原来的 `Math.min(...)` 静默截断和仅判断 `Number.isNaN` 的逻辑。返佣和收款均使用同一校验。
- `tests/ledger-cash-regression.mjs` 新增行为测试：GMV 100、已收 40 时登记 60 得到 100/`paid`；登记 60.01 被拒；`0`、`-100`、空值、`abc`、`NaN`、`Infinity`、`1e999` 被拒且不修改订单；返佣登记 200/300 成功，超额、0、负数被拒且不修改订单。`tests/ledger-regression.mjs` 校验应用入口使用 `planRegisterEntry`，不再出现旧的静默截断分支。

### 6. 本轮测试实测

- `node --check public/app.js`：通过（exit 0）。
- `node --experimental-strip-types --test tests/*.mjs`：**34 tests，34 pass，0 fail**。
- `node scripts/check-reconcile-sql.mjs`：`Reconciliation SQL isolated PGlite test passed`（隔离 PGlite，非生产库）。
- `git diff --check -- public scripts tests docs package.json pnpm-lock.yaml`：exit 0，仅 CRLF 换行提示。
- 主要新增/扩展测试：`tests/import-planning-regression.mjs`（付款状态白名单行为）、`tests/ledger-cash-regression.mjs`（不同操作编号并发退款、加载状态、删除守卫、登记金额校验、退款入口暂停行为）、`tests/ledger-regression.mjs`（加载状态、删除与登记入口源码契约）。

### 仍待处理与边界

1. 正式退款、删除订单、正式导入提交仍保持暂停，等待服务端事务校验/统一提交能力；本轮没有部署数据库函数、没有修改生产库、没有执行生产环境验证。
2. 前端缓存上的退款余额校验只保留为计算与测试逻辑，不能作为最终并发控制；数据库原子校验和事务提交在后续轮次实现后再开放入口。
3. 未做真实浏览器或真实数据库并发写端到端测试；测试属于纯函数行为、执行片段和源码契约测试。
4. 1,300 元差异与 4 组疑似重复仍是人工待核实事项，未关闭。

等待 Codex 再次复审；不进入第二轮，不开启 04–10。

---

## DeepSeek 第一轮最终返工记录（第二次复审的四项问题）

第二次独立复审结论：现有 34 项测试和隔离数据库对账测试通过，大部分返工已认可，但需先解决四项问题。本节记录最终返工；完成并验证后，按用户授权在本地进入第二轮 04–07，仍不部署、不修改生产数据库。复选框继续保持未勾选，等待 Codex 再次复审后更新。

### 1. 实时通知不能恢复资金流水「完整加载」状态

- `public/app.js` 的 `applyRealtimeLedgerChange` 移除了 `ledgerAvailable=true; ledgerDataMode='ready';`，实时 INSERT/UPDATE/DELETE 只更新单条本地缓存并触发渲染，不再代表完整加载成功；只有 `loadCloudData` 中资金流水完整查询成功才能恢复 `ready`。
- `tests/ledger-cash-regression.mjs` 新增真实函数行为测试：初始 `ledgerAvailable=false`、`ledgerDataMode='error'`、保留加载失败提示，分别执行 INSERT、UPDATE、DELETE 的载荷；验证对应缓存行仍按事件新增/更新/删除，但 `ledgerAvailable` 保持 false、`ledgerDataMode` 保持 error、加载失败提示不变、仍触发一次渲染。`tests/ledger-regression.mjs` 同时禁止实时函数中出现恢复 ready 的赋值。

### 2. Excel 付款状态与金额矛盾一律标记待核对

- `public/shared/import-core.js` 将“未结清”“未结算”移入 `unknown`，不再视为完全未收；`resolveImportPayment` 按状态与显式实收金额交叉校验：
  - 未收款 + 实收大于 0（例如 100）、未结清 + 实收 100、部分收款 + 实收 100 或 0、已收款 + 实收 40（不足）均标记 `unknown`、`received=0`、`paymentStatusConflict=true`，并给出矛盾说明。
  - 空白、未知或待核对状态即使带显式实收金额，也保持 `unknown` 且 `received=0`；原始状态文本和原始实收文本分别保存在 `rawPaymentStatus`、`rawReceived`，问题列表也保留原始值说明，不自动确认入账。
  - 正常一致样本保留：已收款且无显式金额按 GMV；部分收款 + 实收 40（GMV 100）为 partial/40；未收款无实收金额为 unpaid/0。
- `tests/import-planning-regression.mjs` 新增上述矛盾矩阵、空白/未知状态带实收金额、原始值保留等行为断言。

### 3. 普通订单编辑禁止直接减少已登记资金事实

- `public/shared/ledger-core.js` 新增 `orderCashFactReductions`、`assertNoCashFactReduction`，统一检查 `received`（客户已收）、`supplierPaid`（供应商已付）、`commissionReceived`（已收返佣）、`directCost`（直接费用）是否比编辑前减少。
- `public/app.js` 的普通订单保存路径在形成最终订单后、写入订单与流水前调用 `assertNoCashFactReduction({before:previous,after:order})`；任何减少都会中止保存并保留原订单，提示金额录入更正、实际退款或冲销须使用专门的财务调整流程。暂不开放普通编辑直接减少；退款入口仍处于暂停状态。
- `tests/ledger-cash-regression.mjs` 新增行为测试：实收 100→40 被拒并报告减少 60；供应商已付、已收返佣、直接费用分别减少均被拒；增加或保持不变允许；新订单没有历史事实。`tests/ledger-regression.mjs` 校验普通订单入口已接入该守卫。

### 4. 财务输入统一为普通十进制、最多两位小数

- `public/shared/domain.js` 新增 `parseFinancialAmount`：只接受 `^\d+(?:\.\d{1,2})?$` 的十进制文本；拒绝十六进制（如 `0x10`）、科学计数法（如 `1e2`）、超过两位小数（如 `100.555`）、正负号、千分位、`NaN`/`Infinity` 等，不做静默舍入；按整数分返回精确值。`allowZero` 用于允许 0 的业务字段，登记收款/返佣/退款要求大于 0。
- `public/shared/ledger-core.js` 的登记金额校验、退款净额校验、退款记录构建均改用该解析器；退款计算与测试逻辑保留但正式入口仍暂停。
- `public/app.js` 的订单表单 GMV、成本、客户已收、供应商已付、预计佣金、已收佣金、直接费用，以及其它收入/支出，保存时均先使用该解析器校验；订单表单改用解析后的 `financialValues`，不再直接用 `Number(...)` 接收金额。Excel 导入的收款金额、成本金额、实收金额、利润也使用同一解析器，非法格式进入问题清单且不会转为 0 元有效金额。
- `tests/domain-regression.mjs` 新增解析器行为测试（合法两位小数、0 策略、十六进制/科学计数法/三位小数等拒绝）；`tests/import-planning-regression.mjs` 新增导入金额非法格式测试；`tests/ledger-cash-regression.mjs` 新增登记与退款金额格式测试。

### 本轮测试实测

- `node --check public/app.js`、`domain.js`、`ledger-core.js`、`import-core.js`：全部通过（exit 0）。
- `node --experimental-strip-types --test tests/*.mjs`：**34 tests，34 pass，0 fail**。
- `node scripts/check-reconcile-sql.mjs`：`Reconciliation SQL isolated PGlite test passed`（隔离 PGlite，非生产库）。
- `git diff --check -- public scripts tests docs package.json pnpm-lock.yaml`：exit 0，仅 CRLF 换行提示。
- 本轮新增的行为场景主要分布在：`tests/domain-regression.mjs`、`tests/import-planning-regression.mjs`、`tests/ledger-cash-regression.mjs`，以及源码契约断言 `tests/ledger-regression.mjs`。

第一轮四项复审问题已本地修复并通过上述测试；下一步按用户授权进入第二轮 04–07 的本地开发与隔离验证，完成后暂停等待 Codex 独立复审。

---

## 第二轮执行记录（04–07，待 Codex 独立复审）

按用户授权进入第二轮本地开发。本轮未连接或修改生产数据库，未部署任何函数、迁移或前端，未修改现有员工权限，未处理 1,300 元历史差异。所有新数据库变更都放在 `supabase/pending/`，只生成待审 SQL；复选框继续保持未勾选。

### 04 迁移与部署差异核对

- 新增 `docs/round2-migration-review.md`：记录本地 16 个迁移、线上已登记 13 个、缺登记 3 个版本；逐项列出 20261113090000、20261114110000、20261229130000 的本地定义与线上可见证据。三份均保守标注为“部分相同/未验证”，未把数量一致当作定义一致。
- 新增 `scripts/supabase-round2-schema-audit-readonly.sql`：只读事务、超时、显式回滚；读取迁移登记、订单扩展列、约束、索引、附件表、6 条策略、私有桶、批量替换函数定义/属主/ACL、旅行原始报价功能目录及三个版本的登记状态；不查询订单或旅客明细。
- 本轮没有确认任何线上定义差异，因此没有生成重放迁移、自动补登记 SQL 或直接推送命令。是否做登记修复或增量迁移，须负责人运行只读审计后单独审核。
- 隔离验证：`node scripts/check-round2-sql.mjs` 先按 README 用当前基础 schema 初始化空白库，再应用本地迁移和待审 SQL；另用历史基线 `tests/sql/fixtures/schema-35eec6b.sql` 加全部 16 个本地迁移模拟现网状态（其中三份未登记版本的效果已存在），在隔离库重复执行这三份本地版本后应用待审 05–07 SQL，均成功。此结果只证明隔离库可执行，不代表生产可重放。

### 05 权限矩阵与待审策略

- 新增 `docs/round2-permissions-review.md`：列出当前策略中“查看/订单编辑/AI 权限可写流水”等具体问题、目标能力矩阵、对现有账号的影响和待审核事项。
- 新增 `scripts/supabase-round2-permissions-readonly.sql`：只读列出功能目录、账号角色与已启用功能、受影响账号数量、相关 RLS 策略和 AI 确认函数授权；不导出员工邮箱。
- 新增待审迁移 `supabase/pending/20261230100000_round2_permission_and_order_guards.sql`：
  - 新增默认关闭的 `ledger.record`、`ledger.adjust` 功能目录项；不写入任何现有账号的功能授权；
  - 为 `orders` 增加版本号和版本触发器；增加订单保存请求日志表和金融字段写保护触发器；
  - 删除 `ledger_transactions` 的客户端增删改策略，保留本人只读；删除 `orders_delete_own` 和 `import_batches` 的客户端写策略；
  - `orders` 写入只允许 `orders.edit`，不再是 `ai.use`；`other_income` 写入只允许 `other_income.manage`；
  - `confirm_assistant_batch_replace` 在确认时重新校验 `ai.use` 和 `orders.edit`，字段白名单仍不含金额/收付款/结算字段。
- 隔离行为验证：只有 `ledger.view` 的账号能读本人流水但直接增删改被拒；只有 `orders.edit` 的账号能改非资金字段但无法直接改收付款字段；只有 `ai.use` 的账号不能直接建订单/其它收入，AI 批量确认因缺少 `orders.edit` 被拒；管理员/增授权用户走 RPC 成功；跨账号读取被隔离；直接删除订单返回 0 行。

### 06 订单、流水与 AI 草稿原子提交

- 新增待审迁移 `supabase/pending/20261230110000_round2_order_atomic_save.sql`：`save_order_with_ledger` 在一个事务内创建/更新订单、按服务端旧值计算资金差、写入流水、更新可选 AI 草稿应用状态和人工字段改动计数，并写入 `order_save_requests` 请求结果。
- 并发与幂等：按用户+请求编号加事务级 advisory lock；同一请求编号同内容返回原结果、不同内容报冲突；按订单版本检查过期编辑；保留 `transaction_key` 唯一索引。普通保存拒绝任何减少已登记收付款事实的请求；需要写资金流水时必须同时有 `ledger.record`。
- `public/app.js`：新增 `saveOrderAtomically` 并调用 `save_order_with_ledger`；普通订单表单、登记收款/返佣以及本地数据上传均改用该 RPC；移除旧的客户端 `saveOrder`、`saveLedgerTransaction`、`markOrderDraftApplied` 直接写入路径。普通订单表单区分确定失败、结果未知、已保存但刷新失败；失败保留表单和保存请求编号。其它收入保存失败时恢复保存前的内存列表和 localStorage。
- 退款录入继续暂停，保留 `customerCashForOrder`/`assertRefundWithinNet`/`buildRefundLedgerRecord` 计算与测试；退款/冲销专门 RPC 尚未实现，`ledger.adjust` 仅作为待审核功能项预留。
- 隔离行为验证：手工订单首次保存、重复请求、同请求不同内容冲突、版本过期拒绝、金额增加生成正确流水、供应商付款符号、减少实收拒绝、返佣订单与直接费用、AI 草稿同事务应用、草稿失败回滚、流水键冲突回滚、已保存请求结果复用均通过。

### 07 批量导入、事务提交与可追溯撤回

- 新增待审迁移 `supabase/pending/20261230120000_round2_import_transaction.sql`：
  - 用“仅 active 批次”的部分唯一索引替换旧的全局文件指纹唯一索引，允许撤回后新批次重导并保留旧批次；
  - 新增导入批次订单快照表 `import_batch_items`，保存订单快照和导入流水键，供撤回校验与审计；
  - 新增 `commit_import_batch`：按用户+文件指纹加锁，一次事务创建批次、本批 UUID 订单、按订单事实生成导入流水和快照；拒绝非 UUID 订单、重复来源行、已存在订单/展示编号、重复活动指纹、待核对/退款/状态金额不一致的付款数据；重复提交同一批次同内容返回 `already_committed`；
  - 新增只读 `preview_import_batch_revert` 与 `revert_import_batch`：按数据库中的用户+批次定位订单，逐笔对比导入快照及流水；有手工修改或后续收付款时返回 `blocked` 和需核对订单；纯导入错误才删除导入订单/导入流水，并保留批次和快照审计。撤回需要 `orders.import`+`orders.delete`，涉及流水时还需 `ledger.adjust`；含资金事实的导入提交还需要 `ledger.record`。
- `public/app.js`：导入预览现在计算文件指纹和新批次 UUID、调用共享 `planImportBatch`、列出付款问题行并仅在无重复批次/问题/冲突时启用确认；确认调用 `commit_import_batch` 并显示批次撤回按钮；撤回前调用 `preview_import_batch_revert` 显示影响订单数、流水数、客户收款合计，存在手工修改时列出订单编码并阻止；确认后调用 `revert_import_batch`。提交结果未知时提示保留当前预览并重试同一批次，不生成新批次。
- 隔离行为验证：A/B 两批各 2 笔导入后共 4 笔，A 不被 B 改变；重复提交 B 不增加订单/流水；同批次不同内容冲突；同账号同文件活跃批次重复被拒；另一账号可独立导入同文件；第 50 行状态/金额矛盾导致整批回滚，修正后同批次重试成功；纯导入批次撤回后订单和导入流水删除、批次与快照保留；存在后续手工收款时撤回被阻止并列出订单；撤回后使用新批次 ID 重导成功；1000 行批次通过 1 次 RPC 调用完成，PGlite 实测约 374 ms（耗时随环境变化）。

### 本轮测试实测

- `node --check public/app.js`、`domain.js`、`ledger-core.js`、`import-core.js`：全部通过（exit 0）。
- `node --experimental-strip-types --test tests/*.mjs`：**35 tests，35 pass，0 fail**（新增 `tests/round2-sql-contract-regression.mjs`，并更新 ledger/import/order-draft 契约测试）。
- `node scripts/check-reconcile-sql.mjs`：`Reconciliation SQL isolated PGlite test passed`。
- `node scripts/check-round2-sql.mjs`：README 空白初始化、模拟现网升级、05 权限矩阵、06 原子保存/回滚、07 导入/撤回/重导、1000 行批次全部通过。
- 隔离数据库测试使用合成账号和合成订单；未做真实浏览器/真实 Supabase 并发写入验证。

### 未决事项与发布边界

1. **生产未验证**：04 的三份迁移只到“部分相同/未验证”，需负责人运行只读审计 SQL 后确认定义；未重放任何本地迁移，未自动补登记。
2. **权限未调整**：05 新增功能默认关闭、未授予任何现有账号；上线前需列出受影响账号并审批，尤其是同时负责订单和财务的员工。旧客户端在数据库收紧后不能直接改金融字段/写流水，必须按“数据库待审 SQL → 权限确认 → 前端同版本发布”的顺序安排维护窗口；不得回退到自动删账客户端。
3. **待审 SQL 未部署**：当前前端已调用尚不存在的 RPC，属于本地待发布代码；发布前必须先在隔离/测试环境完成升级与回退演练，并由负责人另行授权。本轮没有部署。
4. **退款/冲销 RPC 未实现**：退款入口继续暂停，`ledger.adjust` 仅为后续财务调整预留；未自动处理 1,300 元差异或 4 组疑似重复。
5. **并发验证边界**：advisory lock、活动批次唯一索引和请求日志在隔离单连接库中验证了顺序重试/冲突；未在真实 Supabase 多连接并发执行验证。

第二轮完成后暂停，等待 Codex 独立复审；不进入第三轮，不部署生产环境。

---

## 第二轮返工执行记录（Codex 第三轮复审意见，待再次复审）

本轮只处理复审列出的问题，不进入第三轮，不修改生产数据库，不推送正式部署，不自动修正历史账务。复选框继续保持未勾选。

### 1. Excel 导入 UUID 生成器调用绑定

- **复现**：`planImportBatch` 的 `nextId()` 以普通函数调用；如果调用方直接传入未绑定的 `globalThis.crypto?.randomUUID`，浏览器/Node 的 Web Crypto 会抛 `Value of "this" must be of type Crypto`。
- **修改**：`public/app.js` 导入预览不再传 `idGenerator: globalThis.crypto?.randomUUID`，改用 `public/shared/import-core.js` 内部的 `newImportOrderId()`，以 `global.crypto?.randomUUID?.()` 方法调用保持正确接收者。
- **测试**：`tests/import-planning-regression.mjs` 在带真实 Web Crypto 的 VM 环境中不传 `idGenerator`，验证真实默认路径能生成合规 UUID；浏览器 E2E 通过真实文件选择触发预览并成功提交，覆盖该路径。`tests/import-regression.mjs` 禁止再次出现未绑定的 `idGenerator:globalThis.crypto?.randomUUID`。

### 2. 流水日期区分下单、业务与实际资金发生日期

- **复现**：`save_order_with_ledger` 原先生成流水时使用 `coalesce(v_saved.order_date, v_saved.service_date, current_date)`，导致 2025-01-01 的订单在 2026-12-29 补收 40 元时流水日期仍是 2025-01-01。
- **修改**：订单 RPC 新增 `p_financial_dates jsonb`，按 `customer_receipt`、`supplier_payment`、`commission_receipt`、`direct_cost` 分项传入明确的资金发生日期；缺少日期、格式错误或同请求不同日期均报错/冲突，不再回落到历史订单日期。前端 `saveOrderAtomically` 发送 `p_financial_dates`；订单表单登记收款/供应商付款/直接费用使用当前操作日，佣金优先使用本次明确填写的到账日期（未改动旧日期时使用当前操作日）；登记收款/返佣使用当天；本地数据上传使用上传当天。导入批次流水日期改为导入事务当天，不再使用历史下单日期。
- **测试**：`scripts/check-round2-sql.mjs` 新增 2025-01-01 订单在 2026-12-29/2026-12-31 补收和供应商付款的跨年测试、同日重试、不同日期冲突、缺少日期时整笔回滚、2024-12-31 佣金订单跨年佣金/直接费用日期断言；导入批次也断言流水使用导入日而非 2025 历史订单日。`scripts/check-round2-browser.mjs` 实际点击“登记收款”，验证 RPC 的 `p_financial_dates.customer_receipt` 为亚洲/上海当天日期且不等于订单日 2025-01-01。

### 3. 编辑订单版本号在打开编辑窗口时固定

- **复现**：原提交路径读取最新内存 `previous.version`；编辑期间收到实时更新后，旧表单会拿到新版本号并覆盖其他设备修改。
- **修改**：`openEditOrder` 打开窗口时写入 `form.dataset.editVersion`，整个编辑会话不变；提交时只读取该值作为 `p_expected_version`，不再读取最新内存版本；缺少打开时版本号时直接阻止保存并提示重新打开。新建订单与成功保存后清除该值。
- **测试**：`tests/ledger-regression.mjs` 校验版本捕获和提交参数；`scripts/check-round2-browser.mjs` 实际打开编辑对话框，调用真实 `window.applyRealtimeOrderChange` 注入版本 1 的实时更新，再提交旧表单，验证 RPC 发送版本 0、模拟服务端返回冲突、页面保留编辑表单和保存请求编号。

### 4. 导入失败保留预览、批次与同批次重试入口

- **复现**：失败分支原使用 `status.textContent` 覆盖整个预览 DOM，确认/重试按钮消失。
- **修改**：`commitPendingImport` 失败时把错误写入 `pendingImport.errorMessage` 并调用 `renderImportPreview()`，重新渲染原文件、订单行预览、问题列表和可操作的“确认导入”重试按钮；批次 ID、计划订单和请求 ID 保持不变。刷新失败与提交失败分开显示。
- **测试**：`scripts/check-round2-browser.mjs` 用真实 Excel 文件触发预览，第一次提交由模拟后端返回失败，断言预览文件信息仍存在、重试按钮可用、第二次调用复用同一批次 ID；第二次提交成功后出现撤回本批次按钮。

### 5. 撤回并发一致性与历史保留策略

- **修改**：`supabase/pending/20261230120000_round2_import_transaction.sql` 的 `revert_import_batch` 在批次锁之后，先按固定 `order by id` 对全部关联订单 `for update` 加锁，再按固定顺序锁已有流水行，之后才调用 `import_batch_revert_assessment` 重新核对快照和流水；核对通过后只删除本批次订单以及 `source='import'` 且流水键属于快照的导入流水。
- **历史策略**：保留 `import_batches` 原始行（仅改状态、撤回人、时间和摘要）与 `import_batch_items` 快照/流水键，不删除审计快照；有手工修改、额外流水或快照缺失时返回 `blocked` 并列订单，不扩大物理删除范围。
- **验证方案**：新增 `docs/round2-import-revert-concurrency.md`，给出两会话测试步骤：会话 B 先持订单锁、会话 A 撤回应锁等待/`55P03`，B 提交后 A 重新核对应 `blocked`；撤回先锁订单时保存 RPC 应等待或失败。`tests/round2-sql-contract-regression.mjs` 校验固定顺序订单锁、流水锁和核对发生在加锁之后。
- **未验证**：本地 PGlite 单连接不能执行真实多会话锁竞争；本轮尚未取得真实测试库 `55P03`、提交后 `blocked`、并发双击的实测记录，需负责人批准测试环境后按方案补充。已自动验证顺序撤回、后续手工收款阻止撤回、快照保留和重导隔离。

### 6. 真实前端调用链测试

- 新增 `scripts/check-round2-browser.mjs`，使用本地 Edge（`playwright-core`，无浏览器下载）和 Node 本地静态服务器，模拟 Supabase Auth/REST/RPC 后端；没有使用真实生产密钥或生产数据。
- 覆盖：真实登录 → 订单台账 → Excel 文件选择（`tests/fixtures/round2-import.xlsx`）→ 预览 → 首次提交失败 → 同批次重试成功 → 撤回按钮出现；编辑窗口打开后注入实时更新并提交 → 版本冲突提示且表单保留；登记收款 → 检查 RPC 资金日期为亚洲/上海当天且不是 2025 订单日期。
- 本地运行结果：`Browser E2E (Edge + mocked Supabase backend) passed`；观察到 2 次 `commit_import_batch`（失败+重试）和 2 次 `save_order_with_ledger`（冲突提交+收款登记）。

### 7. 待审 SQL 与前端参数、发布与回退方案

- 参数逐项核对（由 `tests/round2-sql-contract-regression.mjs` 固定断言）：
  - `save_order_with_ledger` 客户端参数 `p_order`、`p_expected_version`、`p_request_id`、`p_draft_id`、`p_draft_field_changes`、`p_draft_changed_fields`、`p_financial_dates` 与 SQL 声明逐项一致；
  - `commit_import_batch` 参数 `p_batch`、`p_orders`、`p_request_id` 一致；
  - `preview_import_batch_revert`、`revert_import_batch` 参数 `p_batch_id` 一致；
  - 订单 RPC 函数签名更新为 7 个参数，并同步更新 revoke/grant 签名；
  - 撤销了未绑定 UUID 生成器、直接订单 upsert、直接流水写入和客户端批次写入路径。
- 新增 `docs/round2-release-plan.md`：生产升级顺序（备份/审批 → 写入冻结 → 按 05/06/07 顺序执行 → 按账号审批开通权限 → 发布缓存版本 `20261229-112` → 冒烟 → 恢复写入）；旧客户端在 05 后为只读/fail-closed，不能恢复旧自动删账路径；权限开通清单按角色逐项列明；失败回退明确禁止恢复 `ledger_transactions` 的 DELETE 策略，数据库回退须先导出新数据并经负责人批准，不能无准备删除审计表。
- 已将 `public/index.html` 全站资源缓存版本从 `20261229-111` 更新为 `20261229-112`，并同步更新相关回归断言。

### 本轮实测结果

- `node --check public/app.js`、`public/shared/domain.js`、`public/shared/ledger-core.js`、`public/shared/import-core.js`、`scripts/check-round2-sql.mjs`、`scripts/check-round2-browser.mjs`：全部通过（exit 0）。
- `node --experimental-strip-types --test tests/*.mjs`：**35 tests，35 pass，0 fail**。
- `node scripts/check-reconcile-sql.mjs`：`Reconciliation SQL isolated PGlite test passed`。
- `node scripts/check-round2-sql.mjs`：README 空白初始化、模拟现网升级、权限矩阵、原子保存/回滚、导入/撤回/重导全部通过；1000 行批次 1 次 RPC 调用，PGlite 最近一次约 381 ms（环境相关）。
- `node scripts/check-round2-browser.mjs`：真实 Edge + 模拟后端链路通过。
- `git diff --check -- public scripts tests docs package.json pnpm-lock.yaml`：exit 0，仅 CRLF 换行提示。

### 修改文件

- 前端：`public/app.js`、`public/index.html`（缓存版本 112）。
- 测试与命令：`package.json`、`pnpm-lock.yaml`、`tests/import-planning-regression.mjs`、`tests/import-regression.mjs`、`tests/ledger-regression.mjs`、`tests/order-draft-regression.mjs`、`tests/ai-draft-telemetry-regression.mjs`、`tests/round2-sql-contract-regression.mjs`、`tests/admin-user-provisioning-regression.mjs`、`tests/travel-customer-pricing-regression.mjs`、新增 `scripts/check-round2-browser.mjs`、新增 `tests/fixtures/round2-import.xlsx`；更新 `scripts/check-round2-sql.mjs`。
- 待审 SQL：更新 `supabase/pending/20261230110000_round2_order_atomic_save.sql`、`supabase/pending/20261230120000_round2_import_transaction.sql`。
- 文档：新增 `docs/round2-import-revert-concurrency.md`、`docs/round2-release-plan.md`，更新本文件。

### 未验证与未决事项

1. 真实生产库仍未访问；04 的定义核对、现有员工账号清单和权限开通仍需负责人只读审计与审批；未自动补迁移登记、未重放迁移。
2. 真实多会话并发撤回与 `55P03` 锁等待只给出可执行验证方案，未在 Supabase/PostgreSQL 测试库运行；本地单连接 PGlite 的锁行为不作为并发证明。
3. 真实 Supabase 后端、真实 Excel 模板和生产浏览器兼容性未验证；浏览器测试使用模拟后端和合成 Excel。
4. 退款/冲销专门 RPC 仍未实现，`ledger.adjust` 只作为预留权限；不自动处理 1,300 元差异或 4 组疑似重复。
5. 所有改动未提交、未推送、未部署；生产升级与回退必须另行授权。本轮禁止进入第三轮，完成后暂停等待 Codex 再次复审。

## 第二轮最终返工执行记录（Codex 第三轮复审的三项问题，待复审）

本轮只处理三项复审返工：跨午夜日期、数据库财务一致性、账号切换临时数据隔离。未访问或修改生产数据库，未部署，未推送，未调整真实员工权限，未自动修正历史账务。三项返工的自动化验证通过后才进入第三轮 08–10 本地性能与维护性改造；复选框继续保持未勾选。

### 1. 跨午夜使用动态北京时间

- **复现**：应用用 `const today = hotelDomain.dateKeyInChina()` 在页面加载时固定日期。订单编号、新订单默认日期、其它收入日期、看板/其它收入“本月”筛选、逾期判断、收款/返佣资金日期和本地数据上传日期都会停在打开页面那一天；保存失败后跨午夜重试还可能换日期。
- **修改**：
  - `public/app.js` 改为 `const chinaToday = () => hotelDomain.dateKeyInChina()`，逐处替换原 `today` 引用；看板月选择和“本月”其它收入筛选在渲染时重新取北京时间月份。
  - 订单表单首次保存尝试把本次每类流水的明确日期写入 `form.dataset.saveFinancialDates`，同一 `saveMutationId` 重试复用原日期；打开新订单/编辑订单和成功保存后清除。
  - 登记收款/返佣使用 `pendingPaymentOperations` 按 `订单:类型` 保存金额、版本签名、请求 ID 和资金日期；相同签名重试复用原请求 ID 与原资金日期，成功后删除。
  - 导入预览记录 `ownerUserId`；第一次提交为批次写入 `financial_date=chinaToday()`，失败重试复用该日期。
  - 资金日期不再从历史 `order_date`、`service_date` 或 `current_date` 回落。`save_order_with_ledger` 改 7 参数并逐类校验 `p_financial_dates`；`import_batches` 新增 `financial_date`，`commit_import_batch` 要求明确的批次资金日期。
- **测试**：
  - `scripts/check-round2-sql.mjs` 覆盖跨年补收/供应商付款、同日重试、不同日期冲突、缺少日期整笔回滚、佣金与直接费用跨年日期、导入流水使用批次资金日期。
  - `scripts/check-round2-browser.mjs` 使用真实 Edge 和可控的固定北京时间：2026-12-31 23:59 首次保存新订单失败，跨到 2027-01-01 00:01 重试，RPC 仍复用原请求 ID、草稿 ID 和 `2026-12-31` 资金日期；2027-01-01 23:59 导入首次失败，跨到 2027-01-02 00:01 重试，批次仍为 `2027-01-01`；2027-01-02 23:59 收款失败，跨到 2027-01-03 00:01 重试，仍使用 `2027-01-02`。同时验证看板/其它收入月份随页面内时间跨年更新，以及新订单默认日期从 `2026-12-31` 变为 `2027-01-01`。
  - `tests/ledger-regression.mjs` 固定断言动态北京时间函数、重试请求 ID 和资金日期复用；`tests/round2-sql-contract-regression.mjs` 固定断言 7 参数签名与 `p_financial_dates`。

### 2. 数据库统一财务一致性

- **修改**：
  - `supabase/pending/20261230100000_round2_permission_and_order_guards.sql` 新增 `assert_order_financial_consistency(p_order)`：校验结算模式、客户/供应商/佣金状态白名单、金额非负与 `supplier_paid <= cost`，并校验客户状态与 `received`、供应商状态与 `supplier_paid`、返佣/无需资金模式与成本/佣金/直接费用之间的对应关系。
  - `guard_order_financial_writes` 的 INSERT 现在必须存在 `app.finance_write` 或 `app.import_write` 上下文，随后执行一致性校验；UPDATE 仅在有效财务字段变化时强制要求 RPC 上下文、禁止减少已登记资金事实并执行一致性校验。
  - 仅修改旧兼容 `payment_status`、`commission_received_date`、`profit_override` 等非金额字段不触发财务一致性校验，保留对历史异常订单的非财务维护能力；一旦修改财务金额/状态，仍必须满足统一规则。
  - 导入提交复用同一订单触发器；异常导入整批回滚。测试 seed 直接插入 AI 订单时显式设置 `app.finance_write`。
- **测试**：
  - `scripts/check-round2-sql.mjs` 新增 18 组异常新订单（未收却有实收、部分/已收金额矛盾、供应商已付/状态矛盾、负数、无效状态/模式、无需资金模式仍有成本/佣金等），断言订单、流水、请求日志均无残留；无效草稿场景断言草稿仍为 `pending`。
  - 合法 `no_funds`、合法供应商已付、历史异常订单的非财务编辑成功、随后财务修改被拒且版本/流水/请求日志回滚、异常导入整批回滚、`ai.use` 不能直接插入订单等场景均通过。

### 3. 账号切换临时数据隔离与旧异步防污染

- **修改**：
  - `public/app.js` 新增 `sessionEpoch`、`sessionUserId()`、`isSessionCurrent(userId, epoch)`；`handleSession` 每次切换账号都递增 epoch 并调用 `clearSessionScopedState()`。
  - 清理范围包括导入预览/状态与导入按钮忙碌状态、订单表单的编辑版本/草稿/保存请求/资金日期、收款返佣重试 Map、AI 草稿/会话/材料/上下文/记忆、其它收入临时编辑、质量操作、临时选中订单、已打开弹窗、管理员内存列表/审计表/权限面板和文件选择。
  - `loadAccessProfile`、`loadCloudData`、`loadQualityActions`、`loadAiSettings`、AI 会话/工作区/记忆/会话数据加载、订单保存、收款返佣登记、导入预览与提交、本地数据上传、其它收入保存均捕获发起时的账号和 epoch，在每次 await 后确认仍是当前会话再更新状态或 DOM。
  - 导入预览记录并校验 `ownerUserId`；旧账号的导入查重在切换账号后返回时不得设置 `pendingImport` 或渲染预览。导入解析的 `finally` 只在仍是原会话时复位按钮。
  - 实时订单/其它收入/流水回调校验 `row.user_id` 与当前用户一致；跨账号事件直接忽略。
- **测试**：
  - `scripts/check-round2-browser.mjs` 改为双账号 A/B：REST 按 token 用户隔离、Auth 按邮箱返回各自 session；A 预览并退出后 B 登录，断言 B 看不到 A 的订单、预览、确认/撤回按钮，B 本地缓存不含 A 订单。
  - A 的导入查重请求被延迟到切换 B 之后才返回，断言 B 的 `pendingImport` 状态、导入按钮、预览与订单均不被旧响应污染；A 退出时导入按钮忙碌状态被复位。
  - `tests/ledger-cash-regression.mjs` 新增跨账号实时事件忽略行为测试；`tests/round2-sql-contract-regression.mjs` 固定断言会话清理、预览 owner 校验、异步 finally 保护和管理员数据清理。

### 本轮实测结果

- `node --check public/app.js`、`scripts/check-round2-browser.mjs`：exit 0。
- `node --experimental-strip-types --test tests/*.mjs`：**35 tests，35 pass，0 fail**。
- `node scripts/check-reconcile-sql.mjs`：`Reconciliation SQL isolated PGlite test passed`。
- `node scripts/check-round2-sql.mjs`：README 空白初始化、模拟现网升级、权限矩阵、原子保存/回滚、统一财务校验、导入/撤回/重导全部通过；1000 行批次 1 次 RPC，最近一次约 377 ms（单连接 PGlite，环境相关，不作为生产性能证明）。
- `node scripts/check-round2-browser.mjs`：`Browser E2E (Edge + mocked multi-account Supabase backend + fake Beijing clock) passed`；观察到 8 次 RPC：3 次 `save_order_with_ledger`（版本冲突、新订单失败、跨日重试）、2 次 `commit_import_batch`（失败、跨日重试）、3 次 `save_order_with_ledger`（收款失败、跨日重试、返佣）。
- `git diff --check -- public scripts tests docs package.json pnpm-lock.yaml`：通过（仅换行提示，若有）。

### 修改文件

- 前端：`public/app.js`、`public/index.html`（缓存版本更新为 `20261230-113`）。
- 待审 SQL：`supabase/pending/20261230100000_round2_permission_and_order_guards.sql`、`supabase/pending/20261230110000_round2_order_atomic_save.sql`、`supabase/pending/20261230120000_round2_import_transaction.sql`。
- SQL 测试：`scripts/check-round2-sql.mjs`。
- 前端与浏览器测试：`scripts/check-round2-browser.mjs`、`tests/ledger-cash-regression.mjs`、`tests/ledger-regression.mjs`、`tests/round2-sql-contract-regression.mjs`、`tests/admin-user-provisioning-regression.mjs`、`tests/travel-customer-pricing-regression.mjs`。
- 文档：`docs/round2-release-plan.md`、本文件。

### 未验证与未决事项

1. 真实生产数据库仍未访问；统一财务校验只在本机 PGlite 隔离库和合成历史数据上验证，未对生产历史订单做审计，也不会自动修正历史异常数据。历史异常订单在财务字段变更时会被拒绝，上线前需负责人另行只读核对并决定业务处理方式。
2. 真实 Supabase Auth/RLS 多账号会话未运行；双账号与延迟响应测试使用本机 Edge、模拟 Auth/REST/RPC 后端和固定浏览器时钟，不能替代真实网络、真实 JWT 过期/刷新和真实 Realtime 多会话验证。
3. 真实多会话并发撤回、`55P03` 锁等待和真实 PostgreSQL 触发器行为仍未在测试库运行；PGlite 单连接结果不作为并发证明。真实 Edge Functions/生产后端也未调用。
4. 退款/冲销专门 RPC 仍未实现；本轮不处理 1,300 元差异或 4 组疑似重复，不自动改历史账务。
5. 所有改动未提交、未推送、未部署。第三轮 08–10 仅做本机代码层面的分页/性能、按需加载和模块维护性改造；本轮返工验证完成后再进入，最终暂停等待 Codex 复审。

## 第三轮执行记录（08–10 本地性能、按需加载与维护性改造，待 Codex 复审）

三项返工全部验证通过后进入本轮。只在本地代码、模拟请求、PGlite 隔离库和本机 Edge 上工作；未修改生产数据库、未部署、未推送、未调整真实员工权限、未自动修正历史账务。08 的数据库聚合/服务端列表分页与 10 的真实索引/RLS 对照尚未完成，本轮不勾选任何复选框。

### 08 分页和统计（客户端游标完整性已修复；数据库聚合/服务端列表分页未完成）

- **复现**：`loadCloudData` 原对 `orders`、`other_income`、`ledger_transactions` 各做一次无分页的全量查询，排序只有日期字段，没有唯一 ID 次排序，也没有校验返回是否因单次上限被截断。上一版虽增加 `range`，仍仅在 `data.length < pageSize` 时判定结束：请求 1000 条而服务端最多返回 500 条时只读到 500 条；分页期间删除或新增还会使页偏移变化，留下已删除记录或漏掉真实记录。Codex 已用 2501 笔模拟订单实际复现。
- **修改**：
  - 重写 `public/shared/cloud-paging.js`：按不可变主键 `id` 做升序游标分页（`order(id.asc).limit(pageSize)` 加 `gt(id, cursor)`），不再依赖 `data.length < pageSize` 判断结束，只有读到空页才结束主读取。首页请求 `count=exact` 精确总数，读取完成后再次读取精确总数核对；过程遇到重复/缺失 ID、缺少总数、超过最大页数或读取错误一律失败，不返回部分结果。
  - 为发现分页期间的新增、删除和排序字段变化，主读取完成后再按同一 `id` 游标读取一次 `id + 排序字段 + 版本/核对字段` 摘要并逐行比较；订单核对 `order_date`、`updated_at`，其它收入核对 `income_date`、`updated_at`，流水核对 `occurred_at`、金额、订单、类型、备注和来源。任何不一致最多重试 3 次（每次从头完整读取），持续变化则失败关闭。最终结果再按业务日期降序、`id` 升序在客户端稳定排序。
  - `public/app.js` 的 `loadCloudData` 使用该模块读取三张表并传入各自的核对字段，流水查询提前并行发起；订单/其它收入全部读取成功后才提交新缓存并清理流水状态，流水失败仍保持显式 `error` 或历史兼容 `legacy`，不静默回退订单快照。
  - 现有订单列表保留每页 50 条的客户端分页。**没有**把看板聚合迁移到数据库，也没有实现服务端按页返回订单；当前仍需把完整订单集读入前端做统计和筛选，这是 08 的未完成部分。
- **测试**：
  - 重写 `tests/cloud-paging-regression.mjs`：2501 行、请求 1000 但服务端单页上限 500 时完整读取（5 个满页、1 个 1 行页和 1 个空页）；2000 行精确边界需要空页证明结束；分页期间新增、删除、已读行排序字段变化均触发重试并得到最终完整数据；第 2 页读取失败抛错且不替换完整旧缓存；缺少精确总数、服务端忽略游标产生重复、最大页数上限、持续变化超过重试次数、非法参数均失败关闭。
  - `scripts/check-round2-browser.mjs` 增加浏览器级压力场景：1201 笔合成订单、模拟服务端单次上限 500，页面实际读取到 1201 笔且无重复；随后让订单游标页失败，确认内存和 localStorage 仍保留 1201 笔完整旧缓存，恢复后重新完整读取。
  - 既有 SQL 隔离测试仍验证 1000 行导入批次单事务提交；该结果只证明数据库批量写入，不等同于前端读取分页或看板聚合验收。
- **未验证**：未在真实 Supabase 单次返回上限（1000 行）的库上用超过上限订单做首尾页、同日订单、跨月退款、零成本、取消、返佣逐项对账；游标与摘要校验只在本机模拟客户端和模拟 Edge 后端验证。两次读取是客户端有界一致性校验，不是数据库 MVCC 快照或服务端快照 RPC；若变化发生在最后一次总数核对之后，仍依赖实时通知或下一次刷新收敛。

### 09 按需加载、按视图渲染和首屏减负

- **修改**：
  - 新增 `public/shared/view-render.js`：`createViewRenderScheduler` 用数据版本标记视图是否过期。`renderAll` 只渲染当前可见视图，隐藏视图在 `showView` 进入时补渲染；同一数据版本内重复进入不重复完整渲染；账号切换由 `viewRender.reset()` 强制失效。
  - `public/app.js` 的 `renderAll` 改用该调度器，`showView` 进入时按需渲染；切换账号仍清理临时状态并销毁旧图表实例。实时订单/其它收入/流水按 ID 合并单条缓存，不再顺带重绘全部隐藏模块。
  - 新增 `public/shared/realtime-batch.js`：实时事件先更新内存并标记脏缓存，再由 16ms 窗口批量调度器合并；flush 时每个本地缓存只写一次，`renderAll` 只渲染当前可见视图。账号切换会取消待处理批次并清空脏标记，失败会在 flush 中报告而不吞掉。
  - 经营总览的 ECharts 异步就绪后不再调用完整 `renderDashboard()`，改为只调用 `renderDashboardCharts()` 重绘趋势、酒店气泡和利润瀑布图；增加加载中标记，避免加载期间多次 `renderAll`/`showView` 重复挂载图表回调。
  - 新增 `public/shared/vendor-loader.js`：本地 vendor 首次使用时动态插入 `<script>`，并发请求复用同一 Promise，加载失败移除失败脚本并允许重试，已初始化或已加载不重复插入。
  - `public/index.html` 移除 XLSX、Mammoth、ECharts 三个静态阻塞脚本；`importExcelPreview` 首次导入才加载 XLSX，Word 知识导入才加载 Mammoth，进入看板后才加载 ECharts。加载失败仍可通过再次操作重试。`public/vendor/` 下的完整本地文件保留。
  - 知识库 PDF 导入原先动态 `import` jsDelivr CDN，改为与材料解析一致的本地 `./vendor/pdfjs/pdf.min.mjs` 和本地 worker，避免 CSP 阻断和外部 CDN 依赖。
  - 四个新共享模块在 `app.js` 之前加载，保持静态部署和现有脚本顺序；缓存版本更新为 `20261230-117`。
- **首屏体积对照（未压缩文件大小）**：改前静态脚本约 3,159.3 KB（含 XLSX 923.4 KB、Mammoth 627.1 KB、ECharts 1,006.7 KB、Supabase 218.5 KB 等）；改后静态脚本约 608.6 KB，XLSX/Mammoth/ECharts 共约 2,557.3 KB 改为按需，其中默认看板仍会异步加载 ECharts。阻塞型静态脚本减少约 2,550.7 KB。
- **测试**：
  - 新增 `tests/lazy-vendor-regression.mjs`：并发加载只插入一个脚本、加载后复用、失败后可重试、脚本未初始化全局时拒绝并允许再次重试、未知组件拒绝；并检查 XLSX/Mammoth/ECharts 不再阻塞首屏、PDF 不再引用 CDN。
  - 新增 `tests/view-render-regression.mjs`：隐藏视图不随数据变动渲染、切页首次渲染、同一版本不重复、失效后重渲染、账号重置强制重渲染、渲染抛错不误标记已完成。
  - 新增 `tests/realtime-batch-regression.mjs`：连续请求只调度一个批次、批次触发只渲染一次、`flushNow`/取消后旧计时器不重复执行、flush 错误回调、非法参数拒绝，并静态校验订单实时事件不再同步写缓存和渲染。
  - `scripts/check-round2-browser.mjs` 在真实 Edge 中新增断言：默认看板加载 ECharts 后图表 canvas 存在；首次导入前无 XLSX 脚本，首次导入后只插入一次 XLSX；重复导入和账号切换不重复插入；未使用 Word 时 Mammoth 保持在未加载状态。切回看板时北京时间月份按需更新。
  - 浏览器测试新增 5 条连续订单实时通知：实际观测 **1 次订单视图渲染、0 次隐藏看板渲染、1 次订单本地缓存写入**，最终合并值保留最后一条通知；旧实现会对每条通知分别写缓存和刷新。
  - 新增 `scripts/benchmark-round3-dashboard.mjs`，使用本机 Edge、模拟后端和 461 笔合成订单、38 条其它收入、520 条流水。ECharts 已就绪时按相同调用序列比较：旧回调路径（`renderDashboard()+renderDashboard()`，对应旧代码就绪后再次全量渲染）为 **72.9–86.0 ms，中位 76.9 ms**；新路径（`renderDashboard()+renderDashboardCharts()`）为 **39.1–49.7 ms，中位 45.5 ms**。单次 `renderDashboard()` 为 **32.0–43.5 ms，中位 34.9 ms**；从订单页切回经营总览（一次渲染并切换视图）为 76.3–98.1 ms，中位 91.1 ms，含视图切换的 DOM/样式处理，不等同于纯看板渲染。以上均为无头 Edge 同步 JavaScript/DOM 时间，不含真实网络延迟；基准可重复运行但受本机环境影响。
- **未验证**：未在真实手机/窄屏视口完整复测切页、筛选、弹窗输入、图表和文件导入；未对真实生产数据集做改动前后初始下载、批量导入耗时对照；实时通知只在模拟 Edge 页面验证，未接真实 Realtime 多会话网络。保存响应仍通过完整刷新收敛，未实现批量保存响应合并。

### 10 数据库实测与模块整理（只完成只读体检工具和部分模块拆分）

- **新增**：`scripts/supabase-round3-performance-audit-readonly.sql`，只读事务中输出 public 表规模、索引定义与使用、约束/外键、疑似缺少配套索引的外键、使用 `auth.uid()` 的 RLS 策略、同表/命令/角色多条宽松策略、疑似重复索引；结束时 `rollback`。`scripts/check-round3-audit-sql.mjs` 验证该文件只含只读查询并在空 PGlite 上执行通过；`package.json` 增加 `test:round3`。
- **未做**：没有新增、删除或修改任何索引、约束、RLS 策略，没有恢复 `ledger_transactions` DELETE 策略；没有在真实测试库比较 `orders_pkey` 与 `orders_user_id_id_key`、`other_income_pkey` 与 `other_income_user_id_id_key` 的执行计划/耗时/写入开销，也没有真实健康诊断或生产外键/策略数量核对。上一轮诊断的具体告警数量未在本轮本地环境重跑，不能视为已关闭。
- **业务模块整理**：
  - 清点发现旧的 `importExcel`、`importExcelFixed` 定义和运行时覆盖已不存在，当前只有 `importExcelPreview` 预览/确认链路；浏览器测试通过真实文件选择覆盖该链路。
  - 已拆出并接入 `cloud-paging.js`（游标分页与一致性核对）、`vendor-loader.js`（本地组件按需加载与重试）、`view-render.js`（可见视图渲染调度）、`realtime-batch.js`（实时通知合并）；复用既有 `domain.js`、`ledger-core.js`、`import-core.js` 纯函数。订单存取、AI 会话的更大规模模块提取未在本轮完成。
  - `supabase/functions/ai-accounting/index.ts` 的请求路由、工具执行、材料解析、模型调用尚未拆分。按 Codex 要求，**CSS 大规模整理和视觉改版暂缓，后续由 Codex 单独设计**；本轮未修改样式表、页面布局或视觉模板，也未做桌面/手机截图对照。
- **未验证**：以上性能体检脚本未在真实生产或测试库运行；没有执行任何性能优化 DDL。模块拆分只保证当前本地静态加载顺序和现有测试通过。

### 本轮实测结果

- `node --experimental-strip-types --test tests/*.mjs`：**39 tests，39 pass，0 fail**（新增 `cloud-paging-regression.mjs`、`lazy-vendor-regression.mjs`、`view-render-regression.mjs`、`realtime-batch-regression.mjs`）。
- `node scripts/check-reconcile-sql.mjs`：`Reconciliation SQL isolated PGlite test passed`。
- `node scripts/check-round2-sql.mjs`：README 空白初始化、模拟现网升级、权限矩阵、原子保存/回滚、统一财务校验、导入/撤回/重导全部通过；1000 行批次 1 次 RPC，最近一次约 384 ms（单连接 PGlite，环境相关）。
- `node scripts/check-round3-audit-sql.mjs`：只读体检 SQL 在空 PGlite schema 上执行通过。
- `node scripts/check-round2-browser.mjs`：`Browser E2E (Edge + mocked multi-account Supabase backend + fake Beijing clock) passed`；继续覆盖 8 次 RPC、跨午夜重试、双账号隔离和延迟异步响应，并新增 XLSX/ECharts 按需加载、5 条实时通知合并（1 次可见订单渲染、0 次隐藏看板渲染、1 次缓存写入）、1201 笔订单在服务端上限 500 下完整读取及游标失败保留完整旧缓存等断言。
- `node scripts/benchmark-round3-dashboard.mjs`：461 笔订单下，旧重复全量回调路径 72.9–86.0 ms（中位 76.9 ms），新仅图表回调路径 39.1–49.7 ms（中位 45.5 ms）；单次 renderDashboard 32.0–43.5 ms（中位 34.9 ms）。
- `git diff --check -- public scripts tests docs package.json pnpm-lock.yaml`：exit 0，仅 CRLF 提示。

### 修改文件（第三轮）

- 前端：`public/app.js`、`public/index.html`（缓存版本 `20261230-117`）、`public/shared/domain.js`（新增前端财务一致性校验）；新增/重写 `public/shared/cloud-paging.js`，新增 `public/shared/vendor-loader.js`、`public/shared/view-render.js`、`public/shared/realtime-batch.js`。
- 浏览器测试：`scripts/check-round2-browser.mjs`（新增按需加载/重复脚本/未使用组件断言、实时通知合并计数、前端返佣校验、1201 笔低上限分页及缓存完整性断言）；新增 `scripts/benchmark-round3-dashboard.mjs`。
- 数据库只读工具：新增 `scripts/supabase-round3-performance-audit-readonly.sql`、`scripts/check-round3-audit-sql.mjs`。
- 回归测试：重写 `tests/cloud-paging-regression.mjs`，新增 `tests/lazy-vendor-regression.mjs`、`tests/view-render-regression.mjs`、`tests/realtime-batch-regression.mjs`；更新 `tests/domain-regression.mjs`（返佣/付款/供应商 unknown 规则与历史非财务编辑）、`tests/ledger-cash-regression.mjs`、`tests/dashboard-regression.mjs`、`tests/vendor-runtime-regression.mjs`、`tests/round2-sql-contract-regression.mjs`，并同步 `tests/admin-user-provisioning-regression.mjs`、`tests/travel-customer-pricing-regression.mjs` 的缓存版本断言。
- 待审 SQL 与 SQL 测试：更新 `supabase/pending/20261230100000_round2_permission_and_order_guards.sql`（统一返佣、旧新付款状态、供应商 unknown 与已付款规则）；更新 `scripts/check-round2-sql.mjs`（新增异常与合法返佣、缺失匹配、历史异常返佣非财务编辑等场景）。
- 命令：`package.json`。
- 文档：`docs/round2-release-plan.md`、本文件。

### 未验证与未决事项（第三轮）

1. 08 尚未完成数据库聚合、服务端列表分页和真实超上限数据对账；当前仍全量读入订单/其它收入/流水后在前端分页和统计，不能声称已达到数据库统计性能目标。
2. 09 未做真实生产初始下载网络测量、批量导入前后耗时和手机端完整验证；首屏体积只按本地 vendor 文件大小统计，未计 gzip/缓存/CDN 差异。实时通知合并只在本机 Edge 模拟后端验证，真实 Realtime 网络、重连和多标签页未验证；461 笔基准为无头 Edge 同步渲染时间，不是生产端到端耗时。
3. 10 只有只读体检 SQL 和空库执行验证；未访问生产库，未运行真实 EXPLAIN/耗时/写入开销对照，未改索引和 RLS。任何索引或策略变更都必须另获批准并以真实测试库结果为准。
4. AI 会话函数拆分、订单存取进一步模块化尚未完成；按 Codex 要求，CSS 大规模整理和视觉改版暂缓并由 Codex 单独设计，本轮未修改布局/样式，也未做截图对照；不移动或删除根目录无关文件。
5. 全部改动仍未提交、未推送、未部署；真实 Supabase Auth/RLS、Realtime、多会话并发、Edge Functions 和手机实机均未验证。完成后暂停，等待 Codex 复审；复选框仍全部未勾选。

## 第三轮独立复审后的收尾修复记录（待 Codex 复审）

本轮只处理 Codex 列出的五项收尾修复，并完成对应回归；未修改生产数据库、未调整真实员工权限、未推送上线、未自动修正历史财务数据。未改变当前视觉布局，未增加新业务功能；CSS 大规模整理和视觉改版按要求暂缓。

1. **分页完整性（高优先级）**：`cloud-paging.js` 从“按请求长度判断结束”改为按不可变 `id` 游标读取；使用精确总数、空页结束、二次字段摘要、最终总数核对和最多 3 次从头重试，任何读取错误或持续不一致都失败关闭且不提交部分缓存。`loadCloudData` 对订单/其它收入核对业务日期与 `updated_at`，对流水核对日期、金额、订单、类型、备注、来源。新增低服务端上限（500）、分页期间新增/删除/排序字段变化、读取失败、缺少总数、重复游标、持续变化与缓存完整性测试；浏览器用 1201 笔订单和服务端上限 500 实际验证完整加载及失败刷新保留旧完整缓存。
2. **返佣与付款一致性（高优先级）**：数据库统一校验返佣状态与预计/到账金额（`pending` 不得有到账、`partial` 必须 `0<到账<预计`、`received` 必须到账等于预计且预计大于 0、`none` 不得有预计或到账、超额返佣明确拒绝），并要求新旧付款状态一致；供应商 `unknown` 不得填写非零已付款。前端共享 `domain.js` 同步相同规则，订单表单仅对新增或财务字段实际变化的编辑执行校验，历史异常订单的非财务编辑仍保留旧字段并通过。SQL 测试新增 6 组异常新订单和 5 组合法返佣/零预计场景，以及历史异常返佣订单非财务编辑成功、后续财务变化被拒的验证；浏览器新增返佣状态与到账金额矛盾时在 RPC 前阻止保存的断言。
3. **实时通知合并**：新增 `public/shared/realtime-batch.js`，16ms 窗口合并通知；订单/其它收入脏缓存各只写一次，可见视图只渲染一次，账号切换取消待处理批次。真实 Edge 连续 5 条订单通知观测为 **1 次订单视图渲染、0 次隐藏看板渲染、1 次本地订单缓存写入**，并保留最后一条通知的值。
4. **经营总览重复渲染**：ECharts 加载完成后只调用 `renderDashboardCharts()`（趋势、酒店气泡、利润瀑布），不再第二次完整 `renderDashboard()`；加载中标记避免多次页面切换/数据刷新重复挂载图表回调。461 笔模拟订单下最终基准：旧重复全量回调路径 72.9–86.0 ms（中位 76.9 ms），新仅图表回调路径 39.1–49.7 ms（中位 45.5 ms），单次 `renderDashboard()` 32.0–43.5 ms（中位 34.9 ms）。均为无头 Edge 模拟后端的同步 JavaScript/DOM 时间，不含真实网络。
5. **第三轮真实完成情况**：已完成客户端游标分页完整性、前端视口渲染调度、按需 vendor 加载、实时通知合并、共享纯函数/模块拆分（domain、cloud-paging、vendor-loader、view-render、realtime-batch）及只读性能体检 SQL；**未完成**服务端列表分页、数据库汇总 RPC、真实数据库执行计划/耗时/写入开销测试、索引与 RLS 调整、AI 模块拆分；CSS 与视觉改版按要求暂缓。详细边界见上文 08–10 与“未验证与未决事项（第三轮）”，不将模拟测试等同于真实数据库或生产验证。

### 收尾实测结果

- `node --experimental-strip-types --test tests/*.mjs`：**39 tests，39 pass，0 fail**。
- `node scripts/check-reconcile-sql.mjs`：通过。
- `node scripts/check-round2-sql.mjs`：通过；1000 行批次 1 次 RPC，约 384 ms（单连接 PGlite，环境相关）。
- `node scripts/check-round3-audit-sql.mjs`：通过（空 PGlite schema）。
- `node scripts/check-round2-browser.mjs`：通过；输出 `Realtime burst: 5 notifications -> 1 orders render, 0 dashboard render, 1 cache write` 与 `Pagination stress: 1201 orders with server cap 500 -> loaded 1201; failed cursor page preserved memory/local cache 1201`。
- `node scripts/benchmark-round3-dashboard.mjs`：通过；上述 461 笔订单基准。
- `git diff --check -- public scripts tests docs package.json pnpm-lock.yaml`：exit 0，仅既有 CRLF 提示。

### 收尾修改文件

- 前端与共享模块：`public/app.js`、`public/index.html`（缓存版本 `20261230-117`）、`public/shared/domain.js`、`public/shared/cloud-paging.js`、新增 `public/shared/realtime-batch.js`。
- 待审 SQL：`supabase/pending/20261230100000_round2_permission_and_order_guards.sql`。
- 测试：`tests/cloud-paging-regression.mjs`、`tests/realtime-batch-regression.mjs`、`tests/domain-regression.mjs`、`tests/ledger-cash-regression.mjs`、`tests/round2-sql-contract-regression.mjs`、`tests/view-render-regression.mjs`、`tests/ledger-regression.mjs` 及缓存版本相关断言；`scripts/check-round2-sql.mjs`、`scripts/check-round2-browser.mjs`。
- 基准与文档：新增 `scripts/benchmark-round3-dashboard.mjs`；更新 `docs/round2-release-plan.md`、本文件与 `package.json`。

### 收尾未验证与后续工作

1. 分页一致性依赖客户端游标+精确总数+二次摘要，仍不是数据库 MVCC 快照或服务端快照游标；真正的服务端列表分页、数据库汇总 RPC、真实 Supabase 返回上限与大数据量对账仍未完成，需后续单独实现和测试。
2. 真实数据库性能、执行计划、索引/RLS 对照、AI 模块拆分未做；只读体检 SQL 只在空 PGlite 上执行过，不能代表生产结果。
3. 真实 Realtime 网络、多标签页、断线重连，以及手机端和真实生产后端未验证；基准为无头 Edge + 模拟后端同步时间。
4. 全部改动未提交、未推送、未部署；本轮完成后暂停，等待 Codex 复审。复选框继续保持未勾选。

## 最终专项同步修复记录（Codex 独立复审后，待复审）

本轮只修复同账号云端加载与实时通知的覆盖/乱序问题，不扩大重构范围，不修改 UI 视觉、生产数据库、真实权限、历史账务或执行部署。UI 已由用户确认采用 Codex 的 D 方案，本轮未修改 `ui-lab/`，后续另行安排实施。

### 复现

Codex 用真实 Edge 和模拟后端复现：

1. `loadCloudData` 中订单请求先完成，资金流水响应被延迟；期间订单实时更新到 `version=7`，内存先变为 7。延迟流水结束后旧订单快照被整体赋值，最终版本回退为 0（实际输出 `during 7`、`after 0`）。
2. 实时通知先收到 `version=8`，再收到 `version=7`，旧版本覆盖新版本，最终页面记录为 7。

### 修复

- 为同账号云端加载增加独立全局序号 `cloudLoadSequence` 和 `latestCloudLoadByUser`：每次 `loadCloudData` 开始时登记最新请求；只有仍是当前会话、且是该账号最新加载的请求才允许提交快照，旧请求完成或失败都不会覆盖新请求状态。
- 增加加载期间实时事件日志：回调先按版本/删除墓碑合并内存，再在存在活动加载时记录 `{seq, table, eventType, row}`。加载提交时以查询快照为基线，叠加该次加载开始后的事件；新增、修改、删除均按顺序重放。
- 订单使用数值 `version` 做单调合并：`DELETE` 记录删除墓碑，旧版本更新不得覆盖新版本，旧版本删除不得删除新版本行，新版本可以向前推进。实时回调遇到旧版本直接忽略，不写缓存、不触发批量渲染。
- 其它收入使用 `updated_at`、资金流水使用 `created_at` 作为管理时间戳，并维护删除墓碑；加载快照若比当前实时状态旧，则保留当前较新记录；快照中已被删除墓碑覆盖的记录不再恢复。`loadCloudData` 的流水查询补充读取 `created_at`，只作为内部同步元数据，不改变页面展示。
- 账号切换继续清理事件日志、活动加载、加载序号映射、三张表的同步元数据和待处理实时批次；旧会话加载仍由 `sessionEpoch` 拒绝。
- 保留现有分页完整性校验、加载失败不提交半份缓存、账号隔离、实时 16ms 批量合并以及本地缓存保护机制。

### 浏览器行为验证

`scripts/check-round2-browser.mjs` 在真实本机 Edge、模拟 Supabase 后端中新增并运行通过：

- **延迟响应覆盖**：挂起流水响应，订单查询完成后实时更新订单到 v7，同时收到其它收入更新、流水删除、流水新增和订单新增；释放延迟响应后，内存、订单页面、其它收入页面、流水页面和 localStorage 均保持合并后的结果（订单 v7、其它收入新值、流水删除+新增、订单新增存在）。
- **乱序消息**：先 `version=8` 再 `version=7`，最终内存、页面和本地缓存均为 v8，v7 未覆盖。
- **加载期间删除**：旧订单快照包含待删除订单，加载期间收到 DELETE；加载完成后内存、页面和本地缓存均不存在该订单。
- **同账号重叠刷新**：旧加载读取 v0 后挂起，随后新加载读取 v1 并提交；最后释放旧加载，最终内存、页面和本地缓存仍为 v1，旧加载不得回退。
- **输出**：`Same-account sync: delayed v7 preserved, v8 beat v7, delete during load stayed deleted, overlapping refresh kept newer v1`。

### 实测结果

- `node --experimental-strip-types --test tests/*.mjs`：**39 tests，39 pass，0 fail**。
- `node scripts/check-reconcile-sql.mjs`：通过。
- `node scripts/check-round2-sql.mjs`：通过；1000 行批次 1 次 RPC，最近一次约 388 ms（单连接 PGlite，环境相关）。
- `node scripts/check-round2-browser.mjs`：完整通过；保留跨午夜、账号切换、分页压力、按需加载与实时批量断言，并增加上述同账号同步场景。
- 缓存版本更新为 `20261230-117`。

### 边界与未验证

1. 这是客户端快照+实时事件重放的有界一致性修复，不是数据库 MVCC 长事务或服务端快照 RPC。若数据在最后一次加载提交之后才变化，仍通过后续实时通知或下一次刷新收敛；若事件在网络中丢失，仍依赖重新加载。
2. 订单以 `version` 为强版本依据；其它收入以 `updated_at`、流水以 `created_at` 作为可用时间戳。资金流水没有独立更新版本字段，极端同时间戳的乱序插入/删除仍缺少服务端版本依据，需后续数据库方案配合。
3. 以上验证使用本机 Edge 和模拟后端，真实 Supabase Realtime 网络、多标签页、断线重连、真实数据库并发仍未验证；未修改生产数据库、真实权限、历史账务，未部署。
4. 未触碰 `ui-lab/`，未按 D 方案调整任何 UI 或视觉；D 方案实施后续单独安排。

## 最终删除同步专项收尾记录（Codex 独立复审后，待复审）

本轮只修复 RLS/默认 REPLICA IDENTITY 下 DELETE `old` 仅含主键导致的删除遗漏与延迟更新复活问题。未修改 UI、`ui-lab/`、生产数据库、真实权限、历史账务，未部署，保留前几轮全部优化成果。

### 复现

Codex 已在真实 Edge 和模拟后端复现：订单主键为 `(user_id, id)`、不含 `version`，DELETE 通知只携带 `user_id` 与 `id`。`version=0` 订单可被删除；`version=7` 订单收到同样只含主键的删除通知时被误当成 `version=0` 旧事件忽略，内存、页面和 localStorage 仍保留订单；完整重新加载后订单消失，但随后延迟到达的 `version=7` UPDATE 又把订单恢复。

### 修复

- 删除事件按“属性是否存在”判断版本依据：订单检查 `version` 是否为 `undefined/null/''`，其它收入检查 `updated_at`，流水检查 `created_at`；缺失版本与真实的 `version=0` 明确区分，不再把缺失值折算为 0。
- 缺失版本的 DELETE 不再走版本比较，直接建立未知版本删除墓碑（保留最后已知版本用于参考），立即从内存移除并标记 `versionUnknown`；重复删除为幂等空操作。
- DELETE 后调用 `confirmMissingVersionDelete`，通过 RLS 只读查询按 `id + user_id` 确认服务端是否仍存在该行：存在则恢复服务端当前行并清除墓碑，同时撤销待处理加载日志中的该删除事件并补记一条确认后的更新，避免活动加载重放旧删除；不存在则标记 `confirmedAbsent`；查询失败保留墓碑、不冒进恢复。
- 完整的 `loadCloudData` 快照若确认某个曾已知 id 已不存在，会建立 `versionUnknown + confirmedAbsent` 墓碑；延后到达的旧 UPDATE/INSERT 不能把该 id 重新插回内存、页面或本地缓存。新订单/重新导入使用新 ID 时不受影响；已有合法版本向前推进仍保留。
- 订单继续以数值 `version` 作为强版本顺序；其它收入以 `updated_at`、流水以 `created_at` 做可用时间戳。版本未知/快照确认缺失的墓碑阻止延迟更新复活；有明确版本的删除仍按版本向前规则处理。
- 其它收入与资金流水复用同样的缺失版本删除分支、服务端确认和墓碑机制；页面、内存、localStorage 均通过批量调度器收敛。

### Supabase 订阅条件与 REPLICA IDENTITY 核对

- 已核对本地迁移 `supabase/migrations/20261023130000_enable_realtime_sync.sql`：三张业务表都会加入 `supabase_realtime` publication，本轮未修改该迁移或生产数据库。
- RLS 启用且使用默认 REPLICA IDENTITY 时，DELETE 的 `old` 通常只包含主键列。`orders`/`other_income` 主键为 `(user_id, id)`，因此 `old` 仍含 `user_id`，现有 `user_id=eq.<当前账号>` 订阅过滤可以保留；`ledger_transactions` 主键只有 `id`，`old` 不含 `user_id`，继续使用 `user_id` 过滤会漏掉删除通知。
- 因此 `setupRealtime` 的流水订阅改为不按 `user_id` 过滤；流水回调仍对 INSERT/UPDATE 强制校验 `row.user_id === 当前账号`，对缺失 `user_id` 的 DELETE 仅在 id 存在于当前本地流水缓存或处于活动加载时处理，避免删除其它账号本地记录。服务端 RLS 仍是最终安全边界。
- 如负责人后续批准，可在生产测试库评估 `alter table public.ledger_transactions replica identity full`，使 DELETE `old` 携带完整行并恢复服务端 `user_id` 过滤；**本轮未获授权、未执行任何 REPLICA IDENTITY、RLS 或 publication 修改**。

### 浏览器行为验证

`scripts/check-round2-browser.mjs` 在真实本机 Edge、模拟 Supabase 后端中继续通过前几轮场景，并新增：

- 仅含 `user_id + id` 的 DELETE：version 0 与 version 7 订单均正常删除；其它收入仅含 `user_id + id`、流水仅含 `id` 的删除同样生效；内存、页面和本地缓存一致移除。
- 重复删除：重复发送同样仅含主键的删除通知，不报错、不重复渲染、不改变最终状态。
- 延迟更新：删除后发送延迟的 version 7 订单更新、其它收入更新和流水更新，均不得复活；订单页面、内存和 localStorage 一致保持删除。
- 合法新建：删除墓碑存在时，新 id 的合法新建订单仍可通过 INSERT 正常进入内存、页面和本地缓存；已有导入/新订单流程保持不变。
- 服务端确认正例：订单仍在服务端时，仅主键 DELETE 的乐观删除经服务端查询确认后被正确恢复。
- 快照缺失防复活：完整重新加载确认订单不存在后，再收到延迟 version 7 更新，订单仍不存在。
- 最终输出：`Primary-key delete sync: v0 deleted, v7 deleted, duplicate delete idempotent, delayed updates blocked, server confirmation restored, snapshot-absent delayed v7 blocked`。

### 本轮实测结果

- `node --experimental-strip-types --test tests/*.mjs`：**39 tests，39 pass，0 fail**。
- `node scripts/check-reconcile-sql.mjs`：通过。
- `node scripts/check-round2-sql.mjs`：通过；1000 行批次 1 次 RPC，约 392 ms（单连接 PGlite，环境相关）。
- `node scripts/check-round2-browser.mjs`：通过；输出包含同账号同步与仅主键删除两组验收日志。
- `git diff --check -- public scripts tests docs package.json pnpm-lock.yaml`：exit 0，仅既有 CRLF 提示。
- 缓存版本更新为 `20261230-117`。

### 未验证与边界

1. 以上验证使用本机 Edge 和模拟后端，未连接真实 Supabase Realtime；真实 RLS/REPLICA IDENTITY 下的 DELETE 通知形态、网络乱序、多标签页与断线重连仍未实测。
2. 缺失版本删除的服务端确认查询失败时保留墓碑并拒绝延迟更新恢复；需下一次完整加载或后续确认才能清除/确认其状态。
3. 本轮未修改生产数据库的 REPLICA IDENTITY、RLS 策略、publication 或任何表结构；若后续需要恢复流水的服务端 `user_id` 过滤，须单独审批并测试。
4. 未修改 UI 或 `ui-lab/`，未调整 D 方案视觉；全部改动未提交、未推送、未部署，完成后暂停等待 Codex 复审。
