-- AI 工作台订单草稿：服务端持久化、会话内多轮修改与人工保存的中间状态。
-- 本迁移只新增草稿表，不改变订单、资金流水或 AI 工具写入订单的权限。

create table if not exists public.order_intake_drafts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  conversation_id uuid references public.assistant_conversations(id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'applied', 'confirmed', 'discarded', 'expired', 'failed')),
  intent text not null default 'order',
  normalized_payload jsonb not null default '{}'::jsonb,
  field_sources jsonb not null default '{}'::jsonb,
  source_fingerprint text not null default '',
  idempotency_key text not null default '',
  attachment_manifest jsonb not null default '[]'::jsonb,
  attachment_status text not null default 'none'
    check (attachment_status in ('none', 'pending', 'complete', 'failed')),
  existing_order_id text,
  source_material_names jsonb not null default '[]'::jsonb,
  channel text,
  platform_order_no text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  applied_at timestamptz,
  confirmed_at timestamptz,
  confirmed_by uuid references auth.users(id) on delete set null,
  discarded_at timestamptz
);

create index if not exists order_intake_drafts_conversation_status_idx
  on public.order_intake_drafts (user_id, conversation_id, status, updated_at desc);
create index if not exists order_intake_drafts_user_status_expiry_idx
  on public.order_intake_drafts (user_id, status, expires_at);
create unique index if not exists order_intake_drafts_active_conversation_idx
  on public.order_intake_drafts (user_id, conversation_id)
  where status = 'pending' and conversation_id is not null;

alter table public.order_intake_drafts enable row level security;

drop policy if exists order_intake_drafts_own on public.order_intake_drafts;
create policy order_intake_drafts_own on public.order_intake_drafts
  for all to authenticated
  using (user_id = auth.uid() and public.has_feature('ai.use'))
  with check (user_id = auth.uid() and public.has_feature('ai.use'));

drop trigger if exists order_intake_drafts_set_updated_at on public.order_intake_drafts;
create trigger order_intake_drafts_set_updated_at
  before update on public.order_intake_drafts
  for each row execute function public.set_updated_at();
