# 奢隐旅业助手：酒店与机票运营工作台

这是一个静态前端酒店与机票运营工作台，使用 Supabase Auth、Postgres、RLS 和 Realtime 保存云端数据。包含：

- 酒店/机票订单拆分
- 房晚、票数、GMV、成本、利润和客户待收款实时统计
- 客户收款、供应商 / 平台付款、平台返佣三套状态独立记录
- 新增订单、编辑订单、登记收款、付款平台和开票信息
- 订单详情、收款/实际成本付款流水和收款登记
- 数据待办：待收款、零成本、资料缺失
- Excel 订单导入
- 电脑与手机共享同一份云端数据
- AI 工作台会话、上下文和专业酒店知识库

## 使用方式

## Supabase 初始化

1. 打开 Supabase Dashboard，进入项目的 `SQL Editor`。
2. 打开本项目的 `supabase-schema.sql`，完整复制并点击 `Run`。
3. 在 Supabase 的 Authentication 中创建一个邮箱账号，或打开网站后使用注册功能。
4. 打开网站登录。云端没有数据时，页面会询问是否上传当前浏览器中的本地数据。

## 多用户账户与权限

执行基础 `supabase-schema.sql` 后，还需要执行最新的 `supabase/migrations/20261021120000_multi_user_access_control.sql`。该迁移会把 `zzljb520@hotmail.com` 初始化为管理员；其它新注册用户默认为“待审核”，管理员通过“用户管理”页面审核并分配功能。

订单、其它收入、AI 对话、AI 记忆、模型配置和待确认任务按登录用户隔离。专业知识库采用“用户草稿私有、管理员发布后全员可读”的规则。管理员权限管理不等于默认拥有所有用户的业务数据查看权。

网站内使用的是 Supabase Publishable key，只能配合 RLS 访问当前登录用户的数据，不要把 `service_role` key 或数据库密码放到前端。

## 使用方式

部署到 GitHub Pages 后直接打开网站并登录即可。仓库只把 `public/` 发布为网站内容；本地请在 `public/` 目录启动静态服务器，直接双击 `public/index.html` 可能受浏览器跨域策略影响。

登录后，新增、编辑、收款登记、其它收入和 Excel 导入都会写入 Supabase。侧边栏的“上传本地数据”可把当前浏览器旧账本迁移到云端，同编号记录会更新，不同编号记录会保留。

## AI 一句话记账

1. 在 Supabase SQL Editor 执行最新的 `supabase-schema.sql`，会一并创建 AI 设置、会话、上下文、待确认任务和专业知识库表。
2. 部署 `supabase/functions/ai-accounting` Edge Function。
3. 在 Supabase Edge Function Secrets 中设置 `AI_USER_KEY_ENCRYPTION_SECRET`（用于加密每个用户保存的模型 API Key），并保留 `AI_API_KEY` 仅作为管理员账号的兜底 Key；不要把任何 Key 写进前端或 GitHub。
4. 重新部署 `supabase/functions/ai-accounting`。首次保存个人 Key 时会自动创建私有 Storage bucket `ai-user-keys`，不要把它设为 public。
5. 管理员在“用户管理 → 权限”中给 VIP 或普通用户账号分配“AI 工作台”和“模型配置”权限。
6. 账号登录后在“设置 → 模型配置”里粘贴自己的 API Key、填写模型名并勾选启用；账号没有配置个人 Key 时不会使用全局 `AI_API_KEY`。
7. 输入自然语言，AI 会区分经营查询、记账请求和一般/专业知识问题；涉及保存时仍先生成草稿。
8. 在“专业知识库”中先保存酒店规则草稿，点击“发布使用”后 AI 才会检索该知识。
9. 在 Supabase SQL Editor 执行 `supabase/assistant-memory-migration.sql`，启用 AI 记忆表；“AI 记忆”页面中的内容只有手动保存或对话确认后才会生效。

默认按 OpenAI 兼容接口调用，DeepSeek 可填写 `https://api.deepseek.com`。每个用户自己的 API Key 使用 AES-GCM 加密后存放在服务端私有 Storage，不会回显到浏览器；管理员未配置个人 Key 时才使用后台默认 Key。

## AI 旅行渠道（第七轮）

当前保留 8 个旅行渠道：道旅 RollingGo、Trivago、SVAMI/MyTour、FlyBest、Directrate、携程问道、Kiwi、Viator。酒店、机票和活动查询均为服务端只读；不锁定、不预订、不支付，也不写入订单、GMV、成本或收款。

> 2027-01-01：LiteAPI / Nuitée、Skiplagged 已按负责人要求整体移除。渠道目录、服务端适配器、模型工具枚举、调度分支、管理端和前端映射均已删除；旧历史文本中的名称只保留在脱敏黑名单里，不会再被调用或显示为新渠道。

- 管理员在“设置 → AI 渠道管理”中查看真实配置状态、测试连接、启停渠道、设置默认参与比价和完成 FlyBest OAuth 授权。
- 账号分为 VIP（可查看积分和 FlyBest 预计佣金）和普通用户（没有积分，也没有 FlyBest 佣金）。现有客户账号已迁移为 VIP，新建账号默认是普通用户；管理员可在“用户管理”中创建或调整等级。
- 普通用户及对客材料使用公开渠道名称：奢隐、海外公开价、高端权益价、携程问道；普通用户的 Directrate 完全不调用、不显示。VIP 客户可以查看 Directrate 的“积分兑换”，只接收积分数、房型、餐食/退改/库存和现金补款等对客安全字段；VIP 还能看到 FlyBest“高端权益价”的服务端预计佣金及说明，但不接收积分估值、每万分价值、参考基准、同条件现金对比、其他佣金/成本或内部渠道标识。普通用户 FlyBest 不显示佣金。
- 管理员和员工内部查看仍保留真实渠道、原价、佣金与积分估值；RollingGo 酒店按规则加价一次，重开、复制和导出不会二次加价。员工生成客户报价时不会把积分作为现金报价。
- Directrate、携程问道、FlyBest 等可能计费或计费不明的渠道在无管理员偏好时默认关闭且不参与默认比价；测试/遥测写入不会隐式启用，管理员需明确保存偏好。
- API Key / Token 仍保存在 Supabase Edge Function Secrets；页面只显示 Secret 名称和“是否已配置”，不回传密钥值。FlyBest OAuth 令牌保存在服务端专用表（无客户端策略）。
- 部署需要执行迁移 `supabase/migrations/20261231100000_travel_channel_management.sql`，重新部署 `ai-accounting`，并部署 `admin-travel-channels` 以及 `travel-channel-oauth --no-verify-jwt`（OAuth 回调）。**部署前须知：迁移会把现有内部旅行历史永久改写为脱敏占位（普通会话和 customer-safe 结果保留），执行前请先备份并准备恢复方案。**
- 详细架构、上线步骤、费用提醒和真实验证边界见 [第七轮旅行渠道接入说明](docs/round7-travel-channel-integration.md)。
- 2027-01-02 的 VIP/普通用户积分分层、数据脱敏和验证结果见 [VIP 积分分层交接](docs/round9-vip-points-handoff.md)。
