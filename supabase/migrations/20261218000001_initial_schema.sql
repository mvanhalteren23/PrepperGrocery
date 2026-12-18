-- Pantry app — initial schema (SPEC Section 4)
-- Every household table: household_id, RLS, server_seq (sync cursor), hlc (last edit), deleted_at (tombstone).

-- ---------------------------------------------------------------------------
-- Sync cursor: one global sequence, stamped on every insert/update.
-- ---------------------------------------------------------------------------
create sequence public.server_seq_seq;

create function public.stamp_server_seq() returns trigger
language plpgsql as $$
begin
  new.server_seq := nextval('public.server_seq_seq');
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
create type public.member_role as enum ('OWNER', 'EDITOR', 'VIEWER');
create type public.zone_tier as enum ('DAILY_FRIDGE', 'FREEZER', 'DAILY_PANTRY', 'LONG_TERM', 'EMERGENCY_KIT');
create type public.date_type as enum ('BEST_BEFORE', 'EXPIRY', 'PACKED_ON', 'NONE');
create type public.store_type as enum ('GROCERY', 'PHARMACY', 'HARDWARE', 'OTHER');
create type public.build_pace as enum ('ONE_BIG_BUY', 'OVER_TIME', 'DRIP');
create type public.kit_type as enum ('HOME', 'GRAB_AND_GO', 'VEHICLE', 'WORKPLACE');
create type public.checklist_item_type as enum ('CONSUMABLE', 'DURABLE', 'DOCUMENT');
create type public.checklist_category as enum ('WATER', 'FOOD', 'MEDICAL', 'POWER', 'COMMS', 'SANITATION', 'DOCUMENTS', 'TOOLS', 'PET');
create type public.inventory_event_type as enum ('ADD', 'CONSUME', 'ADJUST', 'SET', 'TRANSFER', 'EXPIRE');
create type public.event_source as enum ('MANUAL', 'BARCODE', 'RECEIPT', 'PHOTO_DIFF', 'API');
create type public.grocery_reason as enum ('LOW_STOCK', 'STAPLE', 'EXPIRY_REPLACEMENT', 'EMERGENCY_BUILD', 'EMERGENCY_GAP', 'RECIPE', 'MANUAL', 'API');
create type public.grocery_list_kind as enum ('MAIN', 'EMERGENCY_BUILD');
create type public.package_unit as enum ('count', 'g', 'ml');
create type public.snapshot_status as enum ('UPLOADED', 'PROCESSING', 'READY', 'FAILED');
create type public.proposal_status as enum ('PENDING', 'ACCEPTED', 'PARTIAL', 'DISMISSED');
create type public.notification_status as enum ('OPEN', 'ACTED', 'SNOOZED');

-- ---------------------------------------------------------------------------
-- Reference data (not household-scoped)
-- ---------------------------------------------------------------------------
create table public.regions (
  code text primary key check (code ~ '^[A-Z]{2}(-[A-Z0-9]+)*$'),
  parent_code text references public.regions(code),
  name text not null,
  boundary jsonb -- GeoJSON, used in v2
);

create table public.preset_packs (
  code text not null check (code ~ '^[A-Z0-9_]+$'),
  version int not null check (version > 0),
  region_code text not null references public.regions(code),
  source_url text not null,
  checked_on date not null,
  payload jsonb not null,
  primary key (code, version)
);

create table public.barcode_cache (
  barcode text primary key,
  payload jsonb not null,
  source text not null,
  fetched_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Households, people, membership
-- ---------------------------------------------------------------------------
create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 100),
  region_code text not null default 'CA-BC' references public.regions(code),
  timezone text not null default 'America/Vancouver',
  created_at timestamptz not null default now(),
  server_seq bigint not null default 0,
  hlc text,
  deleted_at timestamptz
);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  notification_prefs jsonb not null default '{}'::jsonb,
  quiet_hours jsonb,
  created_at timestamptz not null default now()
);

create table public.household_members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.member_role not null default 'EDITOR',
  joined_at timestamptz not null default now(),
  server_seq bigint not null default 0,
  primary key (household_id, user_id)
);
create index on public.household_members (user_id);

create table public.household_invites (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  code_hash bytea not null unique,
  role public.member_role not null default 'EDITOR' check (role <> 'OWNER'),
  created_by uuid not null references auth.users(id),
  expires_at timestamptz not null,
  accepted_by uuid references auth.users(id),
  accepted_at timestamptz
);

-- ---------------------------------------------------------------------------
-- Inventory
-- ---------------------------------------------------------------------------
create table public.storage_zones (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  name text not null,
  tier public.zone_tier not null,
  sort_order int not null default 0,
  latest_snapshot_id uuid,
  created_at timestamptz not null default now(),
  server_seq bigint not null default 0,
  hlc text,
  deleted_at timestamptz,
  unique (id, household_id)
);

create table public.catalog_items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  name text not null,
  brand text,
  barcode text,
  category text not null default 'other',
  package_size numeric(10,3) check (package_size is null or package_size > 0),
  package_unit public.package_unit not null default 'count',
  kcal_per_package numeric(10,1) check (kcal_per_package is null or kcal_per_package >= 0),
  par_level_packages numeric(10,3) check (par_level_packages is null or par_level_packages >= 0),
  default_zone_id uuid,
  shelf_life_days_default int check (shelf_life_days_default is null or shelf_life_days_default >= 0),
  daily_usage_rate numeric(10,4),
  created_at timestamptz not null default now(),
  server_seq bigint not null default 0,
  hlc text,
  deleted_at timestamptz,
  unique (id, household_id),
  foreign key (default_zone_id, household_id) references public.storage_zones(id, household_id)
);
create unique index catalog_items_household_barcode on public.catalog_items (household_id, barcode) where barcode is not null and deleted_at is null;

create table public.inventory_lots (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  catalog_item_id uuid not null,
  zone_id uuid not null,
  date_value date,
  date_type public.date_type not null default 'NONE',
  opened_at timestamptz,
  -- Derived from inventory_events (SPEC 2.3). Never written by clients.
  cached_qty_packages numeric(10,3) not null default 0,
  swap_pending_for_list_item_id uuid,
  created_at timestamptz not null default now(),
  server_seq bigint not null default 0,
  hlc text,
  deleted_at timestamptz,
  check ((date_type = 'NONE') = (date_value is null)),
  unique (id, household_id),
  foreign key (catalog_item_id, household_id) references public.catalog_items(id, household_id),
  foreign key (zone_id, household_id) references public.storage_zones(id, household_id)
);
create index on public.inventory_lots (household_id, date_value);
create index on public.inventory_lots (catalog_item_id);

create table public.inventory_events (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  lot_id uuid not null,
  to_lot_id uuid,
  event_type public.inventory_event_type not null,
  delta_qty numeric(10,3),
  set_qty numeric(10,3),
  source public.event_source not null,
  snapshot_id uuid,
  actor_user_id uuid not null references auth.users(id),
  occurred_at_hlc text not null,
  client_op_id uuid not null unique,
  created_at timestamptz not null default now(),
  server_seq bigint not null default 0,
  -- Shape rules mirror @pantry/contracts InventoryEvent.
  check (case event_type
    when 'ADD'      then delta_qty > 0 and set_qty is null and to_lot_id is null
    when 'CONSUME'  then delta_qty < 0 and set_qty is null and to_lot_id is null
    when 'EXPIRE'   then delta_qty < 0 and set_qty is null and to_lot_id is null
    when 'ADJUST'   then delta_qty <> 0 and set_qty is null and to_lot_id is null
    when 'SET'      then set_qty >= 0 and delta_qty is null and to_lot_id is null
    when 'TRANSFER' then delta_qty > 0 and set_qty is null and to_lot_id is not null and to_lot_id <> lot_id
  end),
  -- Both lots must belong to the event's household.
  foreign key (lot_id, household_id) references public.inventory_lots(id, household_id),
  foreign key (to_lot_id, household_id) references public.inventory_lots(id, household_id)
);
create index on public.inventory_events (lot_id, occurred_at_hlc);
create index on public.inventory_events (to_lot_id) where to_lot_id is not null;

-- The ledger is append-only.
create function public.reject_event_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'inventory_events is append-only';
end $$;

create trigger inventory_events_append_only
  before update or delete on public.inventory_events
  for each row execute function public.reject_event_mutation();

-- ---------------------------------------------------------------------------
-- Photos & vision
-- ---------------------------------------------------------------------------
create table public.photo_snapshots (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  zone_id uuid not null,
  object_key text not null,
  phash text,
  status public.snapshot_status not null default 'UPLOADED',
  captured_at timestamptz not null,
  delete_after timestamptz,
  server_seq bigint not null default 0,
  deleted_at timestamptz,
  unique (id, household_id),
  foreign key (zone_id, household_id) references public.storage_zones(id, household_id)
);

alter table public.storage_zones
  add constraint storage_zones_latest_snapshot_fk foreign key (latest_snapshot_id) references public.photo_snapshots(id) on delete set null;

create table public.diff_proposals (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  snapshot_id uuid not null,
  previous_snapshot_id uuid references public.photo_snapshots(id) on delete set null,
  model_output jsonb not null,
  status public.proposal_status not null default 'PENDING',
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  server_seq bigint not null default 0,
  foreign key (snapshot_id, household_id) references public.photo_snapshots(id, household_id) on delete cascade
);

create table public.vision_runs (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  snapshot_id uuid references public.photo_snapshots(id) on delete set null,
  model text not null,
  input_tokens int,
  output_tokens int,
  cost_estimate_cents numeric(10,2),
  latency_ms int,
  validated boolean not null default false,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Grocery
-- ---------------------------------------------------------------------------
create table public.grocery_lists (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  name text not null,
  kind public.grocery_list_kind not null default 'MAIN',
  created_at timestamptz not null default now(),
  server_seq bigint not null default 0,
  hlc text,
  deleted_at timestamptz,
  unique (id, household_id)
);
create unique index grocery_lists_one_main on public.grocery_lists (household_id) where kind = 'MAIN' and deleted_at is null;

create table public.grocery_list_items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  list_id uuid not null,
  catalog_item_id uuid,
  name text not null check (length(name) between 1 and 200),
  normalized_name text not null,
  target_qty numeric(10,3) not null default 1 check (target_qty > 0),
  unit text,
  reasons public.grocery_reason[] not null default '{MANUAL}' check (cardinality(reasons) >= 1),
  store_type public.store_type not null default 'GROCERY',
  aisle text,
  is_checked boolean not null default false,
  checked_by uuid references auth.users(id),
  checked_at timestamptz,
  snoozed_until timestamptz,
  batch_id uuid,
  source_note text,
  merged_into_id uuid references public.grocery_list_items(id),
  created_at timestamptz not null default now(),
  server_seq bigint not null default 0,
  hlc text,
  deleted_at timestamptz,
  foreign key (list_id, household_id) references public.grocery_lists(id, household_id) on delete cascade,
  foreign key (catalog_item_id, household_id) references public.catalog_items(id, household_id)
);
create index on public.grocery_list_items (list_id) where deleted_at is null;
create index on public.grocery_list_items (list_id, normalized_name) where deleted_at is null and is_checked = false;

create table public.stores (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  name text not null,
  store_type public.store_type not null default 'GROCERY',
  server_seq bigint not null default 0,
  hlc text,
  deleted_at timestamptz,
  unique (id, household_id)
);

create table public.store_aisles (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  store_id uuid not null,
  aisle text not null,
  sort_order int not null default 0,
  server_seq bigint not null default 0,
  hlc text,
  deleted_at timestamptz,
  foreign key (store_id, household_id) references public.stores(id, household_id) on delete cascade
);
create unique index store_aisles_unique_live on public.store_aisles (store_id, aisle) where deleted_at is null;

create table public.staples (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  catalog_item_id uuid not null,
  interval_days int check (interval_days is null or interval_days > 0),
  last_added_at timestamptz,
  add_when_below_par boolean not null default true,
  server_seq bigint not null default 0,
  hlc text,
  deleted_at timestamptz,
  foreign key (catalog_item_id, household_id) references public.catalog_items(id, household_id)
);

-- ---------------------------------------------------------------------------
-- Emergency
-- ---------------------------------------------------------------------------
create table public.emergency_profiles (
  household_id uuid primary key references public.households(id) on delete cascade,
  region_code text not null default 'CA-BC' references public.regions(code),
  target_days int not null default 7 check (target_days between 1 and 365),
  build_pace public.build_pace not null default 'DRIP',
  drip_items_on_list int not null default 2 check (drip_items_on_list between 1 and 10),
  target_completion_date date,
  budget_per_bundle_cents int check (budget_per_bundle_cents is null or budget_per_bundle_cents > 0),
  adults int not null default 1 check (adults >= 0),
  children int not null default 0 check (children >= 0),
  infants int not null default 0 check (infants >= 0),
  pet_weights_kg numeric(6,2)[] not null default '{}',
  heat_multiplier numeric(3,2) not null default 1.0 check (heat_multiplier in (1.0, 2.0)),
  -- Null means "derive from household members" in packages/core.
  daily_kcal_target int check (daily_kcal_target is null or daily_kcal_target > 0),
  include_daily_pantry boolean not null default false,
  paused boolean not null default false,
  server_seq bigint not null default 0,
  hlc text,
  deleted_at timestamptz
);

create table public.emergency_checklist_items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  preset_item_key text,
  kit_type public.kit_type not null default 'HOME',
  category public.checklist_category not null,
  item_type public.checklist_item_type not null,
  catalog_item_id uuid,
  required_qty numeric(10,3) not null default 1 check (required_qty >= 0),
  is_confirmed boolean not null default false,
  next_review_date date,
  store_type public.store_type not null default 'OTHER',
  label text not null,
  server_seq bigint not null default 0,
  hlc text,
  deleted_at timestamptz,
  -- Consumables are tracked through inventory, not a separate count (SPEC 3.4.3).
  check (item_type = 'CONSUMABLE' or catalog_item_id is null),
  unique (household_id, kit_type, preset_item_key),
  foreign key (catalog_item_id, household_id) references public.catalog_items(id, household_id)
);

-- ---------------------------------------------------------------------------
-- Notifications & API tokens
-- ---------------------------------------------------------------------------
create table public.notification_states (
  -- Row id for sync ops; the natural key is (household_id, rule_key, lot_key).
  id uuid not null unique default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  rule_key text not null,
  -- '' when the rule is not about a lot, so the key stays a plain primary key.
  lot_key text not null default '',
  status public.notification_status not null default 'OPEN',
  acted_by uuid references auth.users(id),
  snoozed_until timestamptz,
  server_seq bigint not null default 0,
  hlc text,
  primary key (household_id, rule_key, lot_key)
);

create table public.api_tokens (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null,
  token_hash bytea not null unique,
  scopes text[] not null check (scopes <@ array['inventory:read', 'grocery:write', 'emergency:read']::text[]),
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- server_seq triggers on every synced table
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'households', 'household_members', 'storage_zones', 'catalog_items', 'inventory_lots',
    'inventory_events', 'photo_snapshots', 'diff_proposals', 'grocery_lists', 'grocery_list_items',
    'stores', 'store_aisles', 'staples', 'emergency_profiles', 'emergency_checklist_items',
    'notification_states'
  ] loop
    execute format(
      'create trigger %I before insert or update on public.%I for each row execute function public.stamp_server_seq()',
      t || '_server_seq', t);
    execute format('create index on public.%I (server_seq)', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Membership helpers (SECURITY DEFINER so policies don't recurse through RLS)
-- ---------------------------------------------------------------------------
create function public.is_household_member(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members m
    where m.household_id = hid and m.user_id = auth.uid()
  );
$$;

create function public.can_edit_household(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members m
    where m.household_id = hid and m.user_id = auth.uid() and m.role in ('OWNER', 'EDITOR')
  );
$$;

create function public.is_household_owner(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members m
    where m.household_id = hid and m.user_id = auth.uid() and m.role = 'OWNER'
  );
$$;

-- ---------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------
alter table public.regions enable row level security;
alter table public.preset_packs enable row level security;
alter table public.barcode_cache enable row level security;
create policy regions_read on public.regions for select to authenticated using (true);
create policy preset_packs_read on public.preset_packs for select to authenticated using (true);
create policy barcode_cache_read on public.barcode_cache for select to authenticated using (true);
-- No write policies: only the service role (Edge Functions) writes reference data.

alter table public.households enable row level security;
create policy households_read on public.households for select to authenticated using (public.is_household_member(id));
create policy households_update on public.households for update to authenticated
  using (public.is_household_owner(id)) with check (public.is_household_owner(id));
-- Households are created only through create_household().

alter table public.profiles enable row level security;
create policy profiles_read on public.profiles for select to authenticated using (
  id = auth.uid() or exists (
    select 1 from public.household_members mine
    join public.household_members theirs on theirs.household_id = mine.household_id
    where mine.user_id = auth.uid() and theirs.user_id = profiles.id
  )
);
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

alter table public.household_members enable row level security;
create policy members_read on public.household_members for select to authenticated using (public.is_household_member(household_id));
create policy members_owner_update on public.household_members for update to authenticated
  using (public.is_household_owner(household_id)) with check (public.is_household_owner(household_id));
create policy members_owner_or_self_delete on public.household_members for delete to authenticated
  using (public.is_household_owner(household_id) or user_id = auth.uid());
-- Members join only through accept_invite().

alter table public.household_invites enable row level security;
create policy invites_owner_read on public.household_invites for select to authenticated using (public.is_household_owner(household_id));
-- Invites are created and accepted only through the RPCs below.

alter table public.api_tokens enable row level security;
create policy api_tokens_own on public.api_tokens for all to authenticated
  using (user_id = auth.uid() and public.is_household_member(household_id))
  with check (user_id = auth.uid() and public.is_household_member(household_id));

-- Standard household tables: members read; OWNER/EDITOR write.
do $$
declare t text;
begin
  foreach t in array array[
    'storage_zones', 'catalog_items', 'inventory_lots', 'photo_snapshots', 'diff_proposals',
    'grocery_lists', 'grocery_list_items', 'stores', 'store_aisles', 'staples',
    'emergency_profiles', 'emergency_checklist_items', 'notification_states'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_household_member(household_id))', t || '_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.can_edit_household(household_id))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.can_edit_household(household_id)) with check (public.can_edit_household(household_id))', t || '_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.can_edit_household(household_id))', t || '_delete', t);
  end loop;
end $$;

-- Events: members read; editors append (no update/delete — the ledger is append-only).
alter table public.inventory_events enable row level security;
create policy inventory_events_read on public.inventory_events for select to authenticated using (public.is_household_member(household_id));
create policy inventory_events_insert on public.inventory_events for insert to authenticated
  with check (public.can_edit_household(household_id) and actor_user_id = auth.uid());

-- Vision cost log: members read; written by Edge Functions (service role).
alter table public.vision_runs enable row level security;
create policy vision_runs_read on public.vision_runs for select to authenticated using (public.is_household_member(household_id));

-- ---------------------------------------------------------------------------
-- Grants (RLS still applies; anon gets nothing)
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
-- Clients may never write the derived quantity directly (SPEC 2.3). A column-level
-- revoke does nothing while table-level UPDATE is granted, so grant columns explicitly.
revoke update on public.inventory_lots from authenticated;
grant update (catalog_item_id, zone_id, date_value, date_type, opened_at, swap_pending_for_list_item_id, hlc, deleted_at)
  on public.inventory_lots to authenticated;
revoke insert, update, delete on public.regions, public.preset_packs, public.barcode_cache, public.vision_runs from authenticated;
revoke insert, update, delete on public.households, public.household_invites from authenticated;
grant update (name, region_code, timezone, hlc) on public.households to authenticated;
revoke update, delete on public.inventory_events from authenticated;
revoke insert on public.household_members from authenticated;

-- ---------------------------------------------------------------------------
-- Profiles are created automatically for new sign-ins
-- ---------------------------------------------------------------------------
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Phase 0 RPCs
-- ---------------------------------------------------------------------------
create function public.create_household(p_name text, p_region_code text default 'CA-BC')
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_household uuid;
  v_target int;
begin
  if v_uid is null then raise exception 'Not signed in' using errcode = '28000'; end if;

  insert into public.households (name, region_code) values (p_name, p_region_code)
  returning id into v_household;

  insert into public.household_members (household_id, user_id, role) values (v_household, v_uid, 'OWNER');

  insert into public.grocery_lists (household_id, name, kind) values (v_household, 'Groceries', 'MAIN');

  -- Default target days: most specific preset pack on the region path that defines it, else 7.
  with recursive path as (
    select code, parent_code, 0 as depth from public.regions where code = p_region_code
    union all
    select r.code, r.parent_code, p.depth + 1 from public.regions r join path p on r.code = p.parent_code
  )
  select (pp.payload ->> 'default_target_days')::int into v_target
  from path
  join public.preset_packs pp on pp.region_code = path.code
  where pp.payload ? 'default_target_days'
  order by path.depth, pp.version desc
  limit 1;

  insert into public.emergency_profiles (household_id, region_code, target_days)
  values (v_household, p_region_code, coalesce(v_target, 7));

  return v_household;
end $$;

-- Returns a one-time invite code (shown to the owner once; only its hash is stored).
create function public.create_invite(p_household_id uuid, p_role public.member_role default 'EDITOR')
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_code text;
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- no 0/O/1/I
  v_bytes bytea := decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex');
  i int;
begin
  if not public.is_household_owner(p_household_id) then
    raise exception 'Only the household owner can create invites' using errcode = '42501';
  end if;
  if p_role = 'OWNER' then raise exception 'Invites cannot grant OWNER'; end if;

  v_code := '';
  for i in 0..9 loop
    v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % 32) + 1, 1);
  end loop;

  insert into public.household_invites (household_id, code_hash, role, created_by, expires_at)
  values (p_household_id, sha256(convert_to(v_code, 'UTF8')), p_role, auth.uid(), now() + interval '7 days');

  return substr(v_code, 1, 5) || '-' || substr(v_code, 6, 5);
end $$;

create function public.accept_invite(p_code text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_invite public.household_invites%rowtype;
  v_clean text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
begin
  if v_uid is null then raise exception 'Not signed in' using errcode = '28000'; end if;

  select * into v_invite from public.household_invites
  where code_hash = sha256(convert_to(v_clean, 'UTF8'))
  for update;

  if not found or v_invite.accepted_at is not null or v_invite.expires_at < now() then
    raise exception 'Invite code is invalid or expired' using errcode = 'P0002';
  end if;

  insert into public.household_members (household_id, user_id, role)
  values (v_invite.household_id, v_uid, v_invite.role)
  on conflict (household_id, user_id) do nothing;

  update public.household_invites set accepted_by = v_uid, accepted_at = now() where id = v_invite.id;

  return v_invite.household_id;
end $$;

revoke execute on function public.create_household(text, text) from public, anon;
revoke execute on function public.create_invite(uuid, public.member_role) from public, anon;
revoke execute on function public.accept_invite(text) from public, anon;
grant execute on function public.create_household(text, text) to authenticated;
grant execute on function public.create_invite(uuid, public.member_role) to authenticated;
grant execute on function public.accept_invite(text) to authenticated;
