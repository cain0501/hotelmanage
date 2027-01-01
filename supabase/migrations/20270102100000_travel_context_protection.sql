-- Round 9 rework 02: protect assistant replies that used internal travel
-- context even when the turn made no travel tool call.
--
-- This migration only replaces the assistant_messages redaction function and
-- its trigger. It deliberately does not rewrite existing assistant history:
-- old rows keep whatever they already contain and must be handled by the
-- review/retention process, not by a silent migration update.

create or replace function public.assistant_messages_redact_internal_travel()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  travel jsonb;
  entry jsonb;
  safe_customer boolean := true;
begin
  if new.role <> 'assistant' or new.metadata is null or jsonb_typeof(new.metadata) <> 'object' then
    return new;
  end if;

  -- The server marks a reply when restricted (internal) travel context or a
  -- restricted travel tool result was actually included in the model input,
  -- even if this particular turn had no travel tool call. Do not rely on the
  -- presence of metadata.travel_results: a no-tool follow-up has none.
  if coalesce((new.metadata ->> 'travel_context_protected')::boolean, false) then
    new.metadata := jsonb_build_object(
      'travel_history_redacted', true,
      'travel_context_protected', true,
      'travel_results', jsonb_build_array(jsonb_build_object(
        'kind', coalesce(new.metadata -> 'travel_results' -> 0 ->> 'kind', 'travel_reference'),
        'redacted', true,
        'note', '含内部旅行价格、估值或查询上下文的历史回复已隐藏，请按当前账号权限重新查询。'
      ))
    );
    new.content := '此条回复使用了仅内部可见的旅行报价或查询上下文，历史记录中已隐藏。请按当前账号权限重新查询。';
    return new;
  end if;

  travel := new.metadata -> 'travel_results';
  if travel is null or jsonb_typeof(travel) <> 'array' then return new; end if;
  for entry in select value from jsonb_array_elements(travel) loop
    if coalesce(entry ->> 'customer_pricing', '') <> 'true'
      or coalesce((entry ->> 'customer_sanitized')::boolean, false) is not true
      or public.travel_history_json_has_internal(entry, 0) then
      safe_customer := false;
    end if;
  end loop;
  if safe_customer then return new; end if;
  new.metadata := jsonb_build_object(
    'travel_history_redacted', true,
    'travel_results', jsonb_build_array(jsonb_build_object(
      'kind', coalesce(travel -> 0 ->> 'kind', 'travel_reference'),
      'redacted', true,
      'note', '含内部旅行价格、佣金或估值的历史结果已隐藏，请按当前账号权限重新查询。'
    ))
  );
  new.content := '此条旅行查询包含仅内部可见的价格、佣金或估值信息，历史记录中已隐藏。请按当前账号权限重新查询。';
  return new;
end;
$$;

drop trigger if exists assistant_messages_redact_internal_travel on public.assistant_messages;
create trigger assistant_messages_redact_internal_travel
before insert or update on public.assistant_messages
for each row execute function public.assistant_messages_redact_internal_travel();
