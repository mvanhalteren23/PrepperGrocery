-- Personal access tokens for the MCP server (SPEC 3.5, 6).
--
-- The phone makes the token and stores only its SHA-256 here. The `mcp` Edge Function has no
-- signed-in user, so it goes through the three functions below, which only the service role may
-- run. Each one checks the token, its scope and the holder's current membership for itself, and
-- never reaches another household or another table.

alter table public.api_tokens
  add constraint api_tokens_label_ok check (label ~ '^[^[:cntrl:]]{1,40}$'),
  add constraint api_tokens_hash_ok check (octet_length(token_hash) = 32),
  add constraint api_tokens_scopes_ok check (cardinality(scopes) between 1 and 3);

-- What each token added, for the hourly limit. Nobody reads it through the API.
create table public.api_token_writes (
  id uuid primary key default gen_random_uuid(),
  token_id uuid not null references public.api_tokens(id) on delete cascade,
  item_count int not null check (item_count between 1 and 25),
  created_at timestamptz not null default now()
);
create index api_token_writes_recent on public.api_token_writes (token_id, created_at);
alter table public.api_token_writes enable row level security;
revoke all on public.api_token_writes from anon, authenticated;

-- The live token for a hash, or no row: revoked tokens and people who have left don't match.
create function public.mcp_token(p_token_hash text) returns public.api_tokens
language sql stable security definer set search_path = '' as $$
  select t.* from public.api_tokens t
  join public.household_members m on m.household_id = t.household_id and m.user_id = t.user_id
  join public.households h on h.id = t.household_id and h.deleted_at is null
  where p_token_hash ~ '^[0-9a-f]{64}$'
    and t.token_hash = decode(case when p_token_hash ~ '^[0-9a-f]{64}$' then p_token_hash else '' end, 'hex')
    and t.revoked_at is null;
$$;

-- Who is calling. Null when the token isn't valid.
create function public.mcp_authenticate(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_t public.api_tokens;
begin
  v_t := public.mcp_token(p_token_hash);
  if v_t.id is null then return null; end if;
  -- Once a minute is plenty for "last used".
  update public.api_tokens set last_used_at = now()
    where id = v_t.id and (last_used_at is null or last_used_at < now() - interval '1 minute');
  return (select jsonb_build_object('household_id', h.id, 'user_id', v_t.user_id, 'label', v_t.label, 'scopes', to_jsonb(v_t.scopes), 'timezone', h.timezone)
          from public.households h where h.id = v_t.household_id);
end $$;

-- The household's live rows that a scope's tools work from, in sync_pull's shape.
-- Quantities come from cached_qty_packages, which the server derives from events (SPEC 2.3).
create function public.mcp_read(p_token_hash text, p_scope text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_t public.api_tokens;
  v_h uuid;
begin
  v_t := public.mcp_token(p_token_hash);
  if v_t.id is null then raise exception 'TOKEN_INVALID' using errcode = '28000'; end if;
  if not (p_scope = any(v_t.scopes)) then raise exception 'SCOPE_MISSING' using errcode = '42501'; end if;
  v_h := v_t.household_id;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('table', t, 'row', r)), '[]'::jsonb) from (
      select 'storage_zones' as t, to_jsonb(x) as r from public.storage_zones x where household_id = v_h and deleted_at is null
      union all select 'catalog_items', to_jsonb(x) from public.catalog_items x where household_id = v_h and deleted_at is null
      union all select 'inventory_lots', to_jsonb(x) from public.inventory_lots x where household_id = v_h and deleted_at is null and cached_qty_packages > 0
      union all select 'grocery_lists', to_jsonb(x) from public.grocery_lists x where household_id = v_h and deleted_at is null and p_scope <> 'inventory:read'
      union all select 'grocery_list_items', to_jsonb(x) from public.grocery_list_items x where household_id = v_h and p_scope <> 'inventory:read'
        -- A lot being replaced can point at a row that was since bought and cleared, or merged.
        and (deleted_at is null or id in (select swap_pending_for_list_item_id from public.inventory_lots where household_id = v_h and swap_pending_for_list_item_id is not null))
      union all select 'emergency_profiles', to_jsonb(x) from public.emergency_profiles x where household_id = v_h and p_scope = 'emergency:read'
      union all select 'emergency_checklist_items', to_jsonb(x) from public.emergency_checklist_items x where household_id = v_h and deleted_at is null and p_scope = 'emergency:read'
    ) s
  );
end $$;

-- Add grocery rows as the token's owner. Takes sync ops, so merging and history work exactly
-- as they do for a phone, but only "create a grocery row in this household" is let through.
create function public.mcp_add_items(p_token_hash text, p_ops jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_t public.api_tokens;
  v_n int;
  v_used int;
  v_added int;
  v_result jsonb;
begin
  v_t := public.mcp_token(p_token_hash);
  if v_t.id is null then raise exception 'TOKEN_INVALID' using errcode = '28000'; end if;
  if not ('grocery:write' = any(v_t.scopes)) then raise exception 'SCOPE_MISSING' using errcode = '42501'; end if;

  if jsonb_typeof(p_ops) is distinct from 'array' then raise exception 'BAD_REQUEST'; end if;
  v_n := jsonb_array_length(p_ops);
  if v_n not between 1 and 25 then raise exception 'BAD_REQUEST'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_ops) o
    where o ->> 'op' is distinct from 'create' or o ->> 'table' is distinct from 'grocery_list_items'
      or o ->> 'household_id' is distinct from v_t.household_id::text
      or o -> 'values' -> 'reasons' is distinct from '["API"]'::jsonb
      or o -> 'values' ->> 'batch_id' is null
  ) then raise exception 'BAD_REQUEST'; end if;

  -- One call at a time per token, or two at once could both fit under the limit.
  perform 1 from public.api_tokens where id = v_t.id for update;
  select coalesce(sum(item_count), 0) into v_used from public.api_token_writes
    where token_id = v_t.id and created_at > now() - interval '1 hour';
  if v_used + v_n > 60 then raise exception 'RATE_LIMIT' using detail = greatest(60 - v_used, 0)::text; end if;

  -- sync_push works for "the signed-in user"; make that the token's owner for this call only.
  perform set_config('request.jwt.claim.sub', v_t.user_id::text, true);
  v_result := public.sync_push(p_ops);
  perform set_config('request.jwt.claim.sub', '', true);

  v_added := jsonb_array_length(v_result -> 'accepted');
  if v_added > 0 then insert into public.api_token_writes (token_id, item_count) values (v_t.id, v_added); end if;
  return v_result;
end $$;

revoke execute on function public.mcp_token(text), public.mcp_authenticate(text), public.mcp_read(text, text), public.mcp_add_items(text, jsonb) from public, anon, authenticated;
grant execute on function public.mcp_authenticate(text), public.mcp_read(text, text), public.mcp_add_items(text, jsonb) to service_role;
