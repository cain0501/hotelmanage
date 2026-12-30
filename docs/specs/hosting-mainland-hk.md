# 奢隐网站托管备选方案与大陆访问测试计划

**状态为待评估。** 继续使用 [GitHub Pages 预览站](https://cain0501.github.io/hotelmanage/)。暂不购买服务器或域名，不开通云资源，不迁移数据库。等第六轮返工通过复审后，再用同一版前端测试两个候选站点。

## 优先确认的事

先在 Supabase 项目设置中核实当前数据库所在地区，记录日常使用地点到数据库和 AI 接口的实测耗时。当前地区未知。若主要等待时间来自接口，单独更换前端托管无法解决这部分延迟。

现有站点通过 [GitHub Actions](../../.github/workflows/pages.yml) 发布 public 目录。讨论时静态文件共 35 个，约 5.76 MB。候选站点沿用同一套前端和现有 Supabase 登录、订单、资金、Edge Functions 与道旅接口，不需要为此次对比搬迁历史数据。

## 两套候选方案

| 方案 | 适用理由 | 需要核实 |
|---|---|---|
| A · Cloudflare Pages | 接入 GitHub，直接发布 public，维护简单。免费计划每月 500 次构建 | 不能指定香港节点，普通全球网络不含中国大陆节点。默认地址和自有域名都需要实测 |
| B · AWS 香港 S3 + CloudFront | S3 源站选择香港 ap-east-1，CloudFront 分发静态文件。可通过 GitHub Actions 自动同步 | 香港源站不保证访问走香港。CloudFront 免费固定套餐每月 100 GB、100 万次请求。核对 S3 存储抵扣、请求及其他服务费用，不能承诺整套永久免费 |

费用和政策为讨论时记录，开通前复核 [Pages 限额](https://developers.cloudflare.com/pages/platform/limits/)、[Cloudflare 大陆访问说明](https://developers.cloudflare.com/support/troubleshooting/general-troubleshooting/geographic-traffic-routing/)、[AWS 香港区域](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-regions.html)及 [CloudFront 套餐](https://aws.amazon.com/cloudfront/pricing/)。AWS 账户的新用户试用期与 CloudFront 套餐分开计算。域名、Supabase、模型和第三方接口费用另计。

## 以后如何验证

1. 选同一通过回归的提交，保留现有预览站作为基准。三个站点只部署 public，保留自动测试，不上传密钥、仓库源码、测试资料或内部文档。AWS 方案优先用私有存储桶，仅允许 CloudFront 读取。
2. 核对从 /hotelmanage/ 子路径切到域名根目录后的静态资源、登录、退出、密码重置和接口跨域设置。按 [Supabase 回调配置](https://supabase.com/docs/guides/auth/redirect-urls) 增加测试地址，保留旧地址。不同域名需要分别登录。
3. 若连接同一业务库，三个站点的写操作都会影响同一份订单。性能对比先做只读测试，录单、收付款、导入等写入验收使用隔离测试库。
4. 在大陆日常办公网络和手机网络测试，尽量覆盖电信、联通、移动及晚高峰。相同设备、数据、版本下交替访问三站，区分首次打开和缓存命中。每组记录样本数、中位数、P95、超时和失败次数。未测项留空。

| 记录项 | GitHub Pages 基准 | Cloudflare Pages | 香港 S3 + CloudFront |
|---|---|---|---|
| 测试日期、提交、设备、运营商、时段 | | | |
| 页面框架可见、静态资源加载完成 | | | |
| 登录完成、首笔真实订单可见、汇总可用 | | | |
| AI 会话切换，分别测有缓存与无缓存 | | | |
| AI 首次回复、道旅查价、酒店图片加载 | | | |
| 失败率、超时次数、预计每月费用 | | | |

优先选择日常网络下成功率高、慢请求少、费用可控的方案。若两者体验接近，优先维护简单的 A。若 B 仅加快静态资源、订单仍慢，单列 Supabase 与接口优化计划。确定方案后再绑定域名，保留旧部署作为回退路径。
