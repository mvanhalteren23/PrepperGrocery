-- Phase 1 sync (SPEC 2.2–2.5, 5): server-side quantity, sync_push, sync_pull.
--
-- Ordering rule used everywhere below: HLC strings are compared byte-wise
-- (COLLATE "C"), which is exactly how the phone compares them in TypeScript.
-- The database's default collation must never decide an HLC comparison.

-- ---------------------------------------------------------------------------
-- 1. Per-field HLC bookkeeping on every last-write-wins table
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'storage_zones', 'catalog_items', 'inventory_lots', 'grocery_lists', 'grocery_list_items',
    'stores', 'store_aisles', 'staples', 'emergency_profiles', 'emergency_checklist_items',
    'notification_states'
  ] loop
    execute format('alter table public.%I add column field_hlc jsonb not null default ''{}''::jsonb', t);
    execute format('alter table public.%I add column deleted_hlc text collate "C"', t);
  end loop;
end $$;

-- The creating op's HLC decides which duplicate grocery row is kept (SPEC 2.4).
alter table public.grocery_list_items add column created_hlc text collate "C";

-- normalized_name is always computed by the server so every device merges on the same key.
create function public.normalize_item_name(p text) returns text
language sql immutable as $$
  select lower(regexp_replace(btrim(normalize(coalesce(p, ''), NFKC)), '\s+', ' ', 'g'));
$$;

create function public.grocery_set_normalized_name() returns trigger
language plpgsql as $$
begin
  new.normalized_name := public.normalize_item_name(new.name);
  return new;
end $$;

create trigger grocery_list_items_normalized_name
  before insert or update of name on public.grocery_list_items
  for each row execute function public.grocery_set_normalized_name();

-- Which ops have been applied, so retries are recognized (SPEC 2.2).
create table public.applied_ops (
  client_op_id uuid primary key,
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  applied_at timestamptz not null default now()
);
alter table public.applied_ops enable row level security;
-- No policies: only sync_push (SECURITY DEFINER) touches this table.
revoke all on public.applied_ops from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Server-side quantity (SPEC 2.3) — same rule as packages/core/src/quantity.ts
-- ---------------------------------------------------------------------------
create function public.derive_lot_qty(p_lot uuid) returns numeric
language sql stable as $$
  with eff as (
    select
      e.occurred_at_hlc collate "C" as h,
      e.client_op_id::text collate "C" as c,
      (e.event_type = 'SET') as is_set,
      case
        when e.event_type = 'SET' then e.set_qty
        when e.event_type = 'TRANSFER' and e.lot_id = p_lot then -e.delta_qty
        else e.delta_qty
      end as amt
    from public.inventory_events e
    where e.lot_id = p_lot or e.to_lot_id = p_lot
  ),
  last_set as (
    select h, c, amt from eff where is_set order by h desc, c desc limit 1
  )
  select greatest(0,
    coalesce((select amt from last_set), 0)
    + coalesce((
        select sum(amt) from eff
        where not is_set
          and (not exists (select 1 from last_set)
               or (eff.h, eff.c) > (select h, c from last_set))
      ), 0)
  )::numeric(10,3);
$$;

create function public.recompute_lot_qty() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.inventory_lots set cached_qty_packages = public.derive_lot_qty(new.lot_id) where id = new.lot_id;
  if new.to_lot_id is not null then
    update public.inventory_lots set cached_qty_packages = public.derive_lot_qty(new.to_lot_id) where id = new.to_lot_id;
  end if;
  return null;
end $$;

create trigger inventory_events_recompute_qty
  after insert on public.inventory_events
  for each row execute function public.recompute_lot_qty();

-- ---------------------------------------------------------------------------
-- 3. Helpers for last-write-wins rows
-- ---------------------------------------------------------------------------
create function public.is_hlc(p text) returns boolean
language sql immutable as $$
  select p ~ '^\d{15}-[0-9a-f]{4}-[A-Za-z0-9_.-]{1,64}$';
$$;

create function public.hlc_max(a text, b text) returns text
language sql immutable as $$
  select case when a is null then b when b is null then a
              when (b collate "C") > (a collate "C") then b else a end;
$$;

create function public.max_field_hlc(p jsonb) returns text
language sql immutable as $$
  select max(v collate "C") from jsonb_each_text(coalesce(p, '{}'::jsonb)) as e(k, v);
$$;

/** Columns a client may write per table; everything else is server-owned. */
create function public.sync_writable_columns(p_table text) returns text[]
language sql stable as $$
  select coalesce(array_agg(c.column_name::text order by c.ordinal_position), '{}')
  from information_schema.columns c
  where c.table_schema = 'public' and c.table_name = p_table
    and c.column_name not in (
      'id', 'household_id', 'server_seq', 'hlc', 'field_hlc', 'deleted_hlc', 'deleted_at',
      'created_at', 'created_hlc', 'cached_qty_packages', 'merged_into_id', 'normalized_name',
      'checked_by', 'checked_at', 'acted_by'
    );
$$;

-- Tables sync_push accepts, and the column holding each table's row id.
create function public.sync_key_column(p_table text) returns text
language sql immutable as $$
  select case p_table
    when 'emergency_profiles' then 'household_id'
    when 'storage_zones' then 'id' when 'catalog_items' then 'id' when 'inventory_lots' then 'id'
    when 'grocery_lists' then 'id' when 'grocery_list_items' then 'id' when 'stores' then 'id'
    when 'store_aisles' then 'id' when 'staples' then 'id' when 'emergency_checklist_items' then 'id'
    when 'notification_states' then 'id'
  end;
$$;

-- Recompute deleted_at from HLCs (SPEC 2.4): a row is deleted while its delete HLC
-- is later than every field edit; a merged grocery row stays deleted.
create function public.sync_refresh_deleted(p_table text, p_key text, p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_merged_clause text := case when p_table = 'grocery_list_items' then 'merged_into_id is not null or ' else '' end;
begin
  execute format($f$
    update public.%1$I set deleted_at = case
      when %2$s (deleted_hlc is not null and (public.max_field_hlc(field_hlc) is null
                 or (deleted_hlc collate "C") > (public.max_field_hlc(field_hlc) collate "C")))
        then coalesce(deleted_at, now())
      else null end
    where %3$I = $1
  $f$, p_table, v_merged_clause, p_key) using p_id;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Grocery duplicate merge (SPEC 2.4) — same rule as packages/core/src/grocery.ts
-- ---------------------------------------------------------------------------
create function public.grocery_reason_union(a public.grocery_reason[], b public.grocery_reason[])
returns public.grocery_reason[]
language sql immutable as $$
  -- enum order is the declared order, which matches REASON_ORDER in packages/core.
  select coalesce(array_agg(r order by r), '{}') from (select distinct unnest(a || b) as r) s;
$$;

create function public.grocery_merge_duplicates(p_item uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_new public.grocery_list_items%rowtype;
  v_keeper uuid;
  v_ids uuid[];
  v_qty numeric(10,3);
  v_reasons public.grocery_reason[];
begin
  select * into v_new from public.grocery_list_items where id = p_item;
  if not found or v_new.is_checked or v_new.deleted_at is not null then return; end if;

  -- Live, unchecked rows on the same list with the same key (catalog item, else normalized name).
  with grp as (
    select g.* from public.grocery_list_items g
    where g.list_id = v_new.list_id and g.household_id = v_new.household_id
      and g.deleted_at is null and not g.is_checked
      and (case when v_new.catalog_item_id is not null then g.catalog_item_id = v_new.catalog_item_id
                else g.catalog_item_id is null and g.normalized_name = v_new.normalized_name end)
  )
  select
    (select id from grp order by created_hlc collate "C", id::text collate "C" limit 1),
    array_agg(id),
    max(target_qty),
    (select coalesce(array_agg(r order by r), '{}') from (select distinct unnest(reasons) r from grp) s)
  into v_keeper, v_ids, v_qty, v_reasons
  from grp;

  if v_ids is null or array_length(v_ids, 1) < 2 then return; end if;

  update public.grocery_list_items set target_qty = v_qty, reasons = v_reasons where id = v_keeper;
  update public.grocery_list_items set merged_into_id = v_keeper, deleted_at = coalesce(deleted_at, now())
    where id = any(v_ids) and id <> v_keeper;
  -- Re-point rows merged earlier into a row that has just been merged (no merge chains).
  update public.grocery_list_items set merged_into_id = v_keeper
    where merged_into_id = any(v_ids) and merged_into_id <> v_keeper;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Per-household write/read ordering
-- ---------------------------------------------------------------------------
-- A cursor-based pull can skip a row whose server_seq was assigned before another
-- row's but committed after it. sync_push holds an exclusive per-household lock for
-- its whole transaction and sync_pull takes the same lock in shared mode, so a pull
-- never runs while a push for that household is uncommitted.
-- (The app writes only through sync_push; direct table writes remain RLS-protected
-- but are not covered by this ordering guarantee — see docs/DECISIONS.md.)
create function public.household_lock_key(p_household uuid) returns bigint
language sql immutable as $$
  select ('x' || substr(md5('pantry-household:' || p_household::text), 1, 16))::bit(64)::bigint;
$$;

-- ---------------------------------------------------------------------------
-- 6. sync_push (SPEC 5)
-- ---------------------------------------------------------------------------
create function public.sync_apply_field(p_table text, p_key text, p_id uuid, p_field text, p_value jsonb, p_hlc text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_applied boolean;
begin
  execute format($f$
    update public.%1$I t set
      %2$I = (jsonb_populate_record(null::public.%1$I, jsonb_build_object(%3$L, $1))).%2$I,
      field_hlc = t.field_hlc || jsonb_build_object(%3$L, $2::text),
      hlc = public.hlc_max(t.hlc, $2)
    where t.%4$I = $3
      and (t.field_hlc ->> %3$L is null or ($2 collate "C") > ((t.field_hlc ->> %3$L) collate "C"))
    returning true
  $f$, p_table, p_field, p_field, p_key) into v_applied using p_value, p_hlc, p_id;
  return coalesce(v_applied, false);
end $$;

create function public.sync_push(p_ops jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_op jsonb;
  v_op_id uuid;
  v_household uuid;
  v_kind text;
  v_table text;
  v_key text;
  v_row_id uuid;
  v_hlc text;
  v_cols text[];
  v_field text;
  v_value jsonb;
  v_exists boolean;
  v_event jsonb;
  v_accepted uuid[] := '{}';
  v_duplicates uuid[] := '{}';
  v_rejected jsonb := '[]'::jsonb;
  v_merge_check uuid[] := '{}';
  v_id uuid;
begin
  if v_uid is null then raise exception 'Not signed in' using errcode = '28000'; end if;
  if jsonb_typeof(p_ops) <> 'array' or jsonb_array_length(p_ops) = 0 or jsonb_array_length(p_ops) > 500 then
    raise exception 'ops must be an array of 1–500 ops';
  end if;

  -- Lock every household the batch touches, once, in a fixed order (no deadlocks), before
  -- any per-op subtransaction: a lock taken inside a rolled-back subtransaction is released.
  for v_id in
    select distinct (o ->> 'household_id')::uuid from jsonb_array_elements(p_ops) o
    where (o ->> 'household_id') ~ '^[0-9a-fA-F-]{36}$'
    order by 1
  loop
    if public.can_edit_household(v_id) then
      perform pg_advisory_xact_lock(public.household_lock_key(v_id));
    end if;
  end loop;

  for v_op in select value from jsonb_array_elements(p_ops) loop
    begin
      v_op_id := (v_op ->> 'client_op_id')::uuid;
      v_household := (v_op ->> 'household_id')::uuid;
      v_kind := v_op ->> 'op';
      if v_op_id is null or v_household is null then raise exception 'client_op_id and household_id are required'; end if;

      if not public.can_edit_household(v_household) then
        raise exception 'not allowed to edit this household' using errcode = '42501';
      end if;

      if exists (select 1 from public.applied_ops where client_op_id = v_op_id) then
        v_duplicates := v_duplicates || v_op_id;
        continue;
      end if;

      if v_kind = 'event' then
        v_event := v_op -> 'event';
        if (v_event ->> 'household_id')::uuid is distinct from v_household then raise exception 'event household does not match op'; end if;
        if (v_event ->> 'client_op_id')::uuid is distinct from v_op_id then raise exception 'event client_op_id does not match op'; end if;
        if (v_event ->> 'actor_user_id')::uuid is distinct from v_uid then raise exception 'events must be recorded as the signed-in user'; end if;
        if not public.is_hlc(v_event ->> 'occurred_at_hlc') then raise exception 'invalid occurred_at_hlc'; end if;
        insert into public.inventory_events (id, household_id, lot_id, to_lot_id, event_type, delta_qty, set_qty, source, snapshot_id, actor_user_id, occurred_at_hlc, client_op_id)
        select r.id, r.household_id, r.lot_id, r.to_lot_id, r.event_type, r.delta_qty, r.set_qty, r.source, r.snapshot_id, r.actor_user_id, r.occurred_at_hlc, r.client_op_id
        from jsonb_populate_record(null::public.inventory_events, v_event) r;

      elsif v_kind in ('create', 'patch', 'delete') then
        v_table := v_op ->> 'table';
        v_key := public.sync_key_column(v_table);
        if v_key is null then raise exception 'table % is not synced', v_table; end if;
        v_row_id := (v_op ->> 'row_id')::uuid;
        v_hlc := v_op ->> 'hlc';
        if not public.is_hlc(v_hlc) then raise exception 'invalid hlc'; end if;
        v_cols := public.sync_writable_columns(v_table);

        execute format('select exists (select 1 from public.%I where %I = $1 and household_id = $2)', v_table, v_key)
          into v_exists using v_row_id, v_household;
        if not v_exists then
          execute format('select exists (select 1 from public.%I where %I = $1)', v_table, v_key) into v_exists using v_row_id;
          if v_exists then raise exception 'row belongs to another household'; end if;
        end if;

        if v_kind = 'create' then
          if jsonb_typeof(v_op -> 'values') <> 'object' then raise exception 'create needs values'; end if;
          for v_field in select jsonb_object_keys(v_op -> 'values') loop
            if not (v_field = any(v_cols)) then raise exception 'field % is not writable on %', v_field, v_table; end if;
          end loop;
          if not v_exists then
            -- Insert the row with the provided values; columns not provided take their defaults.
            -- emergency_profiles is keyed by household_id itself; every other table has its own id.
            execute format($f$
              insert into public.%1$I (%2$s %3$s field_hlc, hlc %4$s)
              select %5$s %6$s $3, $4 %7$s
              from jsonb_populate_record(null::public.%1$I, $5) r
            $f$,
              v_table,
              case when v_key = 'household_id' then 'household_id,' else 'id, household_id,' end,
              coalesce((select string_agg(format('%I, ', k), '') from jsonb_object_keys(v_op -> 'values') k), ''),
              case when v_table = 'grocery_list_items' then ', created_hlc' else '' end,
              case when v_key = 'household_id' then '$2,' else '$1, $2,' end,
              coalesce((select string_agg(format('r.%I, ', k), '') from jsonb_object_keys(v_op -> 'values') k), ''),
              case when v_table = 'grocery_list_items' then ', $4' else '' end
            ) using v_row_id, v_household,
              (select coalesce(jsonb_object_agg(k, v_hlc), '{}'::jsonb) from jsonb_object_keys(v_op -> 'values') k),
              v_hlc, v_op -> 'values';
            if v_table = 'grocery_list_items' then v_merge_check := v_merge_check || v_row_id; end if;
          else
            -- Row already exists (e.g. created on another path): a create is a set of field edits.
            for v_field, v_value in select key, value from jsonb_each(v_op -> 'values') loop
              perform public.sync_apply_field(v_table, v_key, v_row_id, v_field, v_value, v_hlc);
            end loop;
          end if;

        elsif v_kind = 'patch' then
          if not v_exists then raise exception 'row not found'; end if;
          v_field := v_op ->> 'field';
          if not (v_field = any(v_cols)) then raise exception 'field % is not writable on %', v_field, v_table; end if;
          if public.sync_apply_field(v_table, v_key, v_row_id, v_field, v_op -> 'value', v_hlc) then
            if v_table = 'grocery_list_items' and v_field = 'is_checked' then
              update public.grocery_list_items set
                checked_by = case when is_checked then v_uid else null end,
                checked_at = case when is_checked then now() else null end
              where id = v_row_id;
            elsif v_table = 'notification_states' and v_field = 'status' then
              update public.notification_states set acted_by = v_uid where id = v_row_id;
            end if;
          end if;

        else -- delete
          if not v_exists then raise exception 'row not found'; end if;
          execute format('update public.%I set deleted_hlc = public.hlc_max(deleted_hlc, $1) where %I = $2', v_table, v_key)
            using v_hlc, v_row_id;
        end if;

        perform public.sync_refresh_deleted(v_table, v_key, v_row_id);
      else
        raise exception 'unknown op %', v_kind;
      end if;

      insert into public.applied_ops (client_op_id, household_id, user_id) values (v_op_id, v_household, v_uid);
      v_accepted := v_accepted || v_op_id;
    exception when others then
      v_rejected := v_rejected || jsonb_build_object('client_op_id', v_op ->> 'client_op_id', 'reason', sqlerrm);
    end;
  end loop;

  -- Duplicate merging runs after the batch so rows created together merge deterministically.
  foreach v_id in array v_merge_check loop
    perform public.grocery_merge_duplicates(v_id);
  end loop;

  return jsonb_build_object(
    'accepted', to_jsonb(v_accepted),
    'duplicates', to_jsonb(v_duplicates),
    'rejected', v_rejected,
    'server_seq', (select last_value from public.server_seq_seq)
  );
end $$;

-- ---------------------------------------------------------------------------
-- 7. sync_pull (SPEC 5) — SECURITY INVOKER: RLS limits it to the caller's households.
-- ---------------------------------------------------------------------------
create function public.sync_pull(p_since bigint, p_limit int default 500)
returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 500), 1), 500);
  v_h uuid;
  v_rows jsonb;
  v_count int;
  v_next bigint;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '28000'; end if;

  -- Wait for any in-flight push in the caller's households to commit (see section 5).
  for v_h in select household_id from public.household_members where user_id = auth.uid() order by household_id loop
    perform pg_advisory_xact_lock_shared(public.household_lock_key(v_h));
  end loop;

  with changes as (
    select 'households' as t, server_seq, to_jsonb(x) as row from public.households x where server_seq > p_since
    union all select 'household_members', server_seq, to_jsonb(x) from public.household_members x where server_seq > p_since
    union all select 'storage_zones', server_seq, to_jsonb(x) from public.storage_zones x where server_seq > p_since
    union all select 'catalog_items', server_seq, to_jsonb(x) from public.catalog_items x where server_seq > p_since
    union all select 'inventory_lots', server_seq, to_jsonb(x) from public.inventory_lots x where server_seq > p_since
    union all select 'inventory_events', server_seq, to_jsonb(x) from public.inventory_events x where server_seq > p_since
    union all select 'grocery_lists', server_seq, to_jsonb(x) from public.grocery_lists x where server_seq > p_since
    union all select 'grocery_list_items', server_seq, to_jsonb(x) from public.grocery_list_items x where server_seq > p_since
    union all select 'stores', server_seq, to_jsonb(x) from public.stores x where server_seq > p_since
    union all select 'store_aisles', server_seq, to_jsonb(x) from public.store_aisles x where server_seq > p_since
    union all select 'staples', server_seq, to_jsonb(x) from public.staples x where server_seq > p_since
    union all select 'emergency_profiles', server_seq, to_jsonb(x) from public.emergency_profiles x where server_seq > p_since
    union all select 'emergency_checklist_items', server_seq, to_jsonb(x) from public.emergency_checklist_items x where server_seq > p_since
    union all select 'notification_states', server_seq, to_jsonb(x) from public.notification_states x where server_seq > p_since
  ),
  page as (
    select * from changes order by server_seq limit v_limit + 1
  )
  select
    coalesce(jsonb_agg(jsonb_build_object('table', t, 'server_seq', server_seq, 'row', row) order by server_seq)
      filter (where rn <= v_limit), '[]'::jsonb),
    count(*)::int,
    max(server_seq) filter (where rn <= v_limit)
  into v_rows, v_count, v_next
  from (select page.*, row_number() over (order by server_seq) as rn from page) p;

  return jsonb_build_object(
    'changes', v_rows,
    'next_seq', coalesce(v_next, p_since),
    'has_more', v_count > v_limit
  );
end $$;

revoke execute on function public.sync_push(jsonb) from public, anon;
revoke execute on function public.sync_pull(bigint, int) from public, anon;
grant execute on function public.sync_push(jsonb) to authenticated;
grant execute on function public.sync_pull(bigint, int) to authenticated;
-- Internal helpers are not part of the API.
revoke execute on function public.sync_apply_field(text, text, uuid, text, jsonb, text) from public, anon, authenticated;
revoke execute on function public.sync_refresh_deleted(text, text, uuid) from public, anon, authenticated;
revoke execute on function public.grocery_merge_duplicates(uuid) from public, anon, authenticated;
