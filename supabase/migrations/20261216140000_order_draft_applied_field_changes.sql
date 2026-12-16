-- User edits after applying an AI order draft.
-- The values are form-field ids and a count; the draft's source material text is not stored here.
-- This supports evaluation without retaining raw materials.
alter table public.order_intake_drafts
  add column if not exists applied_field_changes integer not null default 0,
  add column if not exists applied_changed_fields jsonb not null default '[]'::jsonb;

comment on column public.order_intake_drafts.applied_field_changes is
  'Number of order-form fields the user changed after filling an AI draft and before saving the order.';
comment on column public.order_intake_drafts.applied_changed_fields is
  'Order-form field ids the user changed after filling an AI draft and before saving the order.';
