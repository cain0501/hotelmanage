# 第七轮第四次返工单 · LiteAPI 报价边界

第三次返工复审暂未通过。分支 `round7-channels`，复审 `5ba77ed..8941602`，文档截止 `d19f0b3`。只处理下列三项和对应测试，沿用[第三次返工单](round7-rework-03.md)净价规则及[第二次返工单](round7-rework-02.md)的权限和名称。不合并、不部署、不发真实付费请求。

## 复现入口

沿用 `tests/round7-rework03-liteapi-net-regression.mjs` 的模拟 MCP。通过 `runTravelHotelComparison` 查询海外优惠价，酒店 Rosewood Guangzhou，城市 Guangzhou，2027-01-17 至 2027-01-19，每间两成人，零儿童。内部和对客各跑一次，分别检查内部成本、员工生成的 customer_quotes 和普通用户 rows。下列回包是本地构造的异常输入，不代表已核实供应商会返回这些格式。

### 1. P1　金额和币种有歧义时仍生成报价

位置为 `supabase/functions/ai-accounting/travel-keyed-providers.ts:145–208` 和 `travel-adapter-common.ts:217–231`。单间，rates 仅一条带房型名的记录，无分项净价。以下分别替换 roomType.netTotal。

| 输入 | 普通用户和员工对客总价实测 | 要求 |
| --- | --- | --- |
| `{"amount":"1.000,00","currency":"EUR"}` | EUR 1.07 | 能可靠识别时为 EUR 1,070，否则待核价 |
| `{"amount":"1 000,00","currency":"EUR"}` | EUR 1.07 | 同上 |
| `{"amount":"USD 1000","currency":"CNY"}` | CNY 1,070 | 币种冲突，待核价，无确定金额和报价按钮 |

净价字段需完整校验，不能截取第一个数字或让外层币种掩盖内嵌币种。最小方案是只接收已核实的数字格式，其他格式不猜。验证正常数字和原有受支持的金额格式不回退，避免影响其他渠道的通用文本解析。

### 2. P1　部分房间税费为空仍判全单含税

位置为 `travel-keyed-providers.ts:260–274`。两间房，netTotal 为 CNY 2,000，两个 rate 的 occupancyNumber 分别为 1、2，netPrice 各为 CNY 1,000。第一间 retailRate.taxesAndFees 为 `[{"amount":80,"included":true}]`，第二间为 `[]`。实测两种视图的 tax_included 均为 true。每个房间都需要有效税费依据，任何一个空数组均应返回 null。测试交换顺序、空数组、缺列表、缺 included、全部明确含税与明确未含税。未知税费不进入严格最低价组。

### 3. P1　多房条件取第一间，可能误报早餐和退改

位置为 `travel-keyed-providers.ts:393–410`。沿用两间各 1,000 的输入，第一间 name 为 Standard，boardName 为 Breakfast for 2，第二间为 Suite 和 No breakfast。实测普通结果和员工生成的整单报价都只写 Standard、Breakfast for 2，总价 2,140。当前取消政策同样只取第一间。

各房间条件一致时保留当前展示；不一致时分房列明，或将冲突字段标为“各房条件不同，待核实”，不可把首间权益或取消政策承诺给整单。增加同房型不同早餐、不同取消期限、不同房型及调换顺序的回归。核对 AI 返回、卡片、员工报价和复制导出。

## 交付

本轮原有 60/60 测试、两组类型检查、四组隔离 SQL、两组浏览器回归和 git diff --check 均通过。保持单间成本 1,000 售价 1,070、双房总成本 2,000 售价 2,140、无佣金、旧道旅对客文本清理等修复。补上三组异常行为测试，更新交接单，列出代码提交、结果与真实环境尚未验证项。真实 LiteAPI 金额范围、税费、房间编号和计费字段仍待核实。
