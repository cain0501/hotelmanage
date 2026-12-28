insert into public.feature_catalog (feature_key, label, description, default_enabled, sort_order)
values (
  'travel.raw_price',
  '旅行原始报价',
  '查看 MCP 原始旅行报价并保留可点击预订链接；未勾选账号按对客价展示且预订入口不可点击',
  false,
  105
)
on conflict (feature_key) do update
set label = excluded.label,
    description = excluded.description,
    sort_order = excluded.sort_order;
