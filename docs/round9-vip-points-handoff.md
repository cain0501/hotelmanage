# 2027-01-02 VIP / 普通用户积分分层交接

更新时间：2027-01-02 01:02（Asia/Shanghai）。工作分支：`round9-autonomous-pricing`。

## 1. 本次结果

- 现有客户账号升级为 **VIP**，可以查看酒店积分兑换和 FlyBest“高端权益价”的服务端预计佣金；管理员和员工内部视图保持不变。
- 新增“**普通用户**”账号等级，默认没有积分，不调用、不显示积分渠道。
- 管理端“用户管理”支持账号等级显示、创建时选择等级，以及把已有客户在 VIP / 普通用户之间调整。
- FlyBest 对普通客户的既有行为不变：展示“高端权益价”，按原报价、不加价、不显示佣金、公开价行或真实渠道。

## 2. 数据库与账号

- 新迁移：`supabase/migrations/20270102110000_customer_vip_tier.sql`。
- `profiles.role` 允许 `admin` / `vip` / `user`；`user` 保持默认值。
- 迁移一次性把迁移前所有 `role='user'` 客户升级为 `vip`；管理员仍为 `admin`。
- 生产已应用该迁移，并记录到 `supabase_migrations.schema_migrations`：
  - `version=20270102110000`
  - `name=customer_vip_tier`
- 生产账号核对：1 个管理员（`admin`）和 3 个客户（`vip`）。没有新建可登录的“普通用户”具体账号；管理员可在“用户管理 → 直接开通账号”选择“普通用户（没有积分）”创建。新建账号默认等级是普通用户。
- 未应用仍未授权的 `20270102100000_travel_context_protection.sql`。

## 3. 账号管理

| 位置 | 行为 |
| --- | --- |
| `profiles.role` | `admin` / `vip` / `user`；`vip` 有积分和 FlyBest 预计佣金，`user` 两者都没有 |
| `public/app.js` | 列表显示管理员 / VIP / 普通用户；创建时提交所选等级；非管理员账号提供“设为 VIP / 设为普通用户”按钮 |
| `public/index.html` | 直接开通账号表单新增等级下拉框，默认普通用户 |
| `supabase/functions/admin-users` | 创建账号只接受 `vip` 或 `user`；新增 `update_role` 操作，仅管理员可调用，禁止改动管理员账号，并写入审计日志 |
| 历史权限 | `travel.raw_price` 仍决定内部原始报价视图；VIP 积分由独立的 `profiles.role='vip'` 决定，不能由浏览器自行声明 |

## 4. 服务端积分边界

- `index.ts` 用服务端读取到的 `profile.role === 'vip'` 计算 `customerPointsView`，只传给该次请求的旅行上下文。
- `planHotelComparisonChannels`：
  - 普通客户视图：Directrate 继续以 `customer_hidden` 跳过，不调用。
  - VIP 客户视图：默认渠道允许选中 Directrate；仍受启用、可用、默认参与、集团识别和酒店资格规则约束。
- `buildCustomerHotelOffer` 仅对 VIP 客户视图输出积分白名单：
  - 允许：`offer_id`、`price_kind`、安全币种、房型/床型/餐食/退改/库存、`points_per_night`、`points_total`、`cash_copay`、`cash_fees`、`points_program` 和安全 `price_note`。
  - 禁止：`points_value_per_10k`、基准、优势判断、`lowest_cash`、`cents_per_point`、`points_cash_total`、内部 `points_copay` / `points_fees`、`award_type`、`rate_plan_name`、`price_basis`、佣金/成本和内部渠道 ID。
  - 客户行的渠道显示名为“积分兑换”，不带 `channel_id`。
- VIP 的 FlyBest 权益价（`price_kind=perks`）可额外输出服务端预计佣金：`commission_estimate`、`commission_estimate_percent`、`commission_estimate_currency`、`commission_pretax_total`、`commission_estimate_note` 及 CNY 参考字段。普通用户和员工生成的客户现金报价都不接收这些字段；不输出 `commission_amount` 等实际佣金或成本。
- `travel-scope.ts`、`travel-context.ts`、`travel-facts.ts` 同步支持 VIP 的安全积分事实；普通用户即使提交旧积分上下文，积分 offer 仍会被过滤。
- 员工生成客户现金报价的 `customer_quotes` 不包含积分；积分不能变成现金客户报价或订单成本。

## 5. 前端展示

- `round8-quote-model.js` 的客户脱敏白名单允许安全积分字段，但由当前服务端账号等级控制开关；`setCustomerPointsAccess` 只由 `app.js` 设置。
- `round8-quote-ui.js` 的客户积分详情只显示每晚积分、全程积分、积分计划、现金补款、额外费用及库存/退改说明；不显示内部估值、基准或同条件现金对比。VIP 的 FlyBest 详情显示“预计佣金”金额及说明，不显示“内部收益参考”或“不进入客户报价”等内部文案。
- 降级为普通用户后，前端立即用当前角色重新过滤旧历史：积分行消失，不留下空行、失败行或“积分兑换”标签；FlyBest 佣金字段和详情也会消失。
- `travel-channels.js` 的旧历史渲染也按当前角色移除普通用户的积分行和 FlyBest 佣金字段。
- 前端缓存版本：`app.js?v=20270102-0036`、`travel-channels.js?v=20270102-0101`、`round8-quote-model.js?v=20270102-0101`、`round8-quote-ui.js?v=20270102-0101`。

## 6. 生产部署状态

| 项目 | 状态 |
| --- | --- |
| 数据库迁移 | 已应用，版本 `20270102110000` |
| `ai-accounting` | ACTIVE，版本 **87** |
| `admin-users` | ACTIVE，版本 **7** |
| 前端 | 已更新缓存版本；由 GitHub Pages workflow 发布 |

## 7. 验证

- 单元测试：**85/85 通过**。
  - 新增 `tests/round9-vip-points-regression.mjs`：VIP/普通用户选路、真实 Directrate 模拟回包、客户安全字段、积分上下文/事实、客户范围声明。
  - 扩展 `tests/round8-quote-modules.test.mjs`：VIP 客户脱敏、普通用户旧积分过滤，以及 VIP 佣金字段开关。
  - 扩展 `tests/round9-customer-flybest-regression.mjs`：VIP FlyBest 预计佣金与服务端内部估算一致，普通用户不返回佣金；事实渲染区分 VIP/普通用户。
- TypeScript：`tsconfig.round7.json`、`tsconfig.round6.json` 均通过。
- Round 8 浏览器回归通过，新增 VIP 场景：
  - VIP 客户可见“积分兑换”行和积分详情。
  - 页面不出现积分估值、基准、同条件现金对比、实际佣金、内部渠道。
  - VIP 的 FlyBest 详情显示“预计佣金 ¥136”和 8% 说明；普通用户不显示。
  - 降级到普通用户后积分行和 FlyBest 佣金立即消失。
- 证据目录：`E:\hotelmanage-round7-evidence\round9\ui-vip\`，包含单元日志、浏览器日志、迁移日志、`17-vip-customer-points.png` 和 `18-vip-customer-flybest-commission.png`。
- 说明：自动化供应商调用使用本地脱敏模拟 MCP；本轮没有再次发起真实供应商付费查询。

## 8. 已知边界

1. 客户是否能查到积分仍取决于 Directrate 是否启用/可用/默认参与、是否能从酒店名称或已确认资料识别集团，以及供应商是否返回积分房；不会为了 VIP 放宽供应商授权或费用边界。
2. 积分房库存、早餐、取消条款以酒店集团确认结果为准；缺少时页面保持“待确认/未返回”，不补造。
3. 如负责人还需要一个具体的可登录“普通用户”账号，请在“用户管理 → 直接开通账号”选择普通用户并填写邮箱/初始密码。
