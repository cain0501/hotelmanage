# 第七轮第三次返工单

第二次返工复审暂未通过。分支 `round7-channels`，复审差异 `78fc861..7e22343`，交接单 `5ba77ed`。本单覆盖旧交接单中所有 LiteAPI 扣佣说法。保留[第二次返工单](round7-rework-02.md)的渠道名称、角色和原有六项修复。继续在分支开发，不合并、不部署、不触发真实收费请求。

## 1. LiteAPI 按净价进货，优先修正金额

老板已确认 LiteAPI 没有佣金返点。管理员、员工看到供应商净成本，普通用户及员工生成的客户报价显示“海外优惠价”，按全程净成本加 7% 一次。成本 1,000，售价 1,070，预计差价 70。报价未成交不记账。FlyBest 仍单独展示内部佣金，公开售价不加价。

在 `supabase/functions/ai-accounting/travel-keyed-providers.ts:163–177,249–299,335–350` 检查解析顺序、金额范围及价格说明。同步修改 travel-pricing.ts、travel-comparison.ts、public/travel-channels.js 及相关测试、接入说明和交接单。移除 LiteAPI 佣金推算和展示，不应显示“佣金未提供”。即便响应中有其他佣金字段，也不应从成本再扣款。不得将任意零售价盲认作成本。

用现有模拟 MCP 的匹配酒店、CNY、两晚、每间两位成人、不含任何佣金字段，重现以下场景。字段为本地模拟契约，真实字段仍待脱敏回包或供应商说明核实。

| 场景 | 本次实测 | 验收 |
| --- | --- | --- |
| 单间，roomType.netTotal 和 rate.netPrice 都为 1,000，无 offerRetailRate 和 retailRate.total | not_found | 对于已核实口径的净总价，无需零售字段即可出价 1,070 |
| 两间，roomType.netTotal 与 offerRetailRate 均为 2,000，rates 有两条，occupancyNumber 分别为 1、2，各 netPrice 为 1,000 | 返回 ok，对客总价仅 1,070 | 内部总成本 2,000，对客总价 2,140，每间每晚 535，预计差价 140 |

以有明确范围的全程总额为准。仅当分项确认覆盖全部房间且无重复、同币种时才能求和。不能只取第一条当全单，也不能无条件乘间数。口径无法核实、币种不一致或总分冲突时提示待核价，禁止生成确定报价。增加每间价格不等、单间、多间、缺字段、重开和导出用例。通过内部及对客两条完整路径验证。

## 2. 旧道旅房价工具仍传出内部文本

`travel-customer-pricing.ts:69–70` 和 `index.ts:1645–1678`。对客模式传入 roomName 为 Deluxe Room - Commission 10%、ratePlanName 为 RollingGo B2B 的模拟房价，经过 shapeTravelRateResult 和 travelToolResultForModel 后仍原样出现。新多源报价的清理未覆盖旧 get_travel_hotel_rates。

在服务端统一处理旧房型、套餐、床型、餐食和取消条款，不能只在前端遮挡。覆盖普通用户模型输入、响应、历史、员工生成客户报价及复制导出。断言仅显示奢隐，价格加 7% 一次，内部查看不受影响。

## 3. 未知税费被标为含税

`travel-keyed-providers.ts:315` 使用 included !== false。已模拟金额 80 CNY 的税费项省略 included，结果 tax_included 为 true。缺少明确依据时标未知，不参与严格最低价。增加明确含税、明确未含税、部分房间未知、单项字段缺失测试。核实 `travel-comparison.ts:550` 的道旅固定含税是否有供应商依据。

## 交接

本次复跑 58/58、两套类型检查、四组隔离数据库、两组浏览器模拟均通过。新增上述行为测试，重跑原套件，逐项列证据。真实供应商字段、模型、OAuth 和生产库未在本次复审中验证。严格跨渠道最低价仍受库存、税费等字段缺失限制，保留并列展示，不放宽条件或伪造可比结论。独立比价中心仍留下一阶段。
