-- Phase 0 database checks (docs/KICKOFF.md, Step 3).
-- Runs against a database where stub_supabase.sql (locally) or real Supabase,
-- then all migrations, then helpers.sql have been applied.
\set ON_ERROR_STOP on
\set QUIET on

\set A '00000000-0000-4000-a000-00000000000a'
\set B '00000000-0000-4000-a000-00000000000b'
\set C '00000000-0000-4000-a000-00000000000c'
\set V '00000000-0000-4000-a000-00000000000d'

-- People sign in (as the auth system would).
insert into auth.users (id, email, raw_user_meta_data) values
  (:'A', 'matt@example.com', '{"full_name": "Matt"}'),
  (:'B', 'naomi@example.com', '{"name": "Naomi"}'),
  (:'C', 'stranger@example.com', '{}'),
  (:'V', 'viewer@example.com', '{}');
select test.assert((select count(*) from public.profiles) = 4, 'a profile is created for each new user');
select test.assert((select display_name from public.profiles where id = :'C') = 'stranger', 'display name falls back to the email name');

-- ---------------------------------------------------------------- households
set role authenticated;
select set_config('request.jwt.claim.sub', :'A', false);
select public.create_household('Our house', 'CA-BC') as h1 \gset
select test.assert((select role from public.household_members where household_id = :'h1' and user_id = :'A') = 'OWNER', 'creator becomes OWNER');
select test.assert((select target_days from public.emergency_profiles where household_id = :'h1') = 7, 'BC household defaults to the BC preset target (7 days)');
select test.assert((select count(*) from public.grocery_lists where household_id = :'h1' and kind = 'MAIN') = 1, 'household gets one MAIN grocery list');
select test.expect_error($$ insert into public.households (name) values ('sneaky') $$, 'households cannot be inserted directly');

select set_config('request.jwt.claim.sub', :'C', false);
select public.create_household('Stranger house', 'CA') as h2 \gset
select test.assert((select target_days from public.emergency_profiles where household_id = :'h2') = 3, 'federal-only household defaults to 3 days');

-- ---------------------------------------------------------------- invites
select set_config('request.jwt.claim.sub', :'A', false);
select public.create_invite(:'h1') as code_editor \gset
select public.create_invite(:'h1', 'VIEWER') as code_viewer \gset
select test.assert(:'code_editor' ~ '^[A-Z2-9]{5}-[A-Z2-9]{5}$', 'invite code looks like XXXXX-XXXXX');
select test.expect_error(format($$ select public.create_invite(%L, 'OWNER') $$, :'h1'), 'invites cannot grant OWNER');

select set_config('request.jwt.claim.sub', :'C', false);
select test.expect_error(format($$ select public.create_invite(%L) $$, :'h1'), 'a non-member cannot create invites');
select test.expect_error($$ select public.accept_invite('AAAAA-AAAAA') $$, 'an invalid code is refused');
select test.assert(test.count('select * from public.household_invites') = 0, 'a non-owner sees no invites');

select set_config('request.jwt.claim.sub', :'B', false);
select test.assert(public.accept_invite(lower(:'code_editor')) = :'h1'::uuid, 'B joins with the code (case and dash insensitive)');
select test.assert((select role from public.household_members where household_id = :'h1' and user_id = :'B') = 'EDITOR', 'B is an EDITOR');

select set_config('request.jwt.claim.sub', :'V', false);
select test.expect_error(format($$ select public.accept_invite(%L) $$, :'code_editor'), 'a used code cannot be reused');
select test.assert(public.accept_invite(:'code_viewer') = :'h1'::uuid, 'V joins as a viewer');

-- Expired invite
reset role;
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
select public.create_invite(:'h1') as code_old \gset
reset role;
update public.household_invites set expires_at = now() - interval '1 minute' where accepted_at is null;
set role authenticated;
select set_config('request.jwt.claim.sub', :'C', false);
select test.expect_error(format($$ select public.accept_invite(%L) $$, :'code_old'), 'an expired code is refused');

-- ---------------------------------------------------------------- data written by an editor
select set_config('request.jwt.claim.sub', :'B', false);
insert into public.storage_zones (household_id, name, tier) values (:'h1', 'Fridge top shelf', 'DAILY_FRIDGE') returning id as zone1, server_seq as seq_before \gset
insert into public.catalog_items (household_id, name, package_unit) values (:'h1', 'Greek yogurt', 'count') returning id as item1 \gset
insert into public.inventory_lots (household_id, catalog_item_id, zone_id, date_value, date_type)
  values (:'h1', :'item1', :'zone1', '2026-12-28', 'BEST_BEFORE') returning id as lot1 \gset
insert into public.inventory_events (household_id, lot_id, event_type, delta_qty, source, actor_user_id, occurred_at_hlc, client_op_id)
  values (:'h1', :'lot1', 'ADD', 6, 'MANUAL', :'B', '001766080000000-0000-naomi', gen_random_uuid());

update public.storage_zones set name = 'Fridge — top shelf' where id = :'zone1';
select test.assert((select server_seq from public.storage_zones where id = :'zone1') > :seq_before, 'an update advances server_seq');
select test.assert((select count(distinct server_seq) from (
  select server_seq from public.storage_zones union all select server_seq from public.catalog_items
  union all select server_seq from public.inventory_lots union all select server_seq from public.inventory_events) s) = 4,
  'every synced row gets its own server_seq from one global sequence');

-- Ledger and derived-quantity protections
select test.expect_error(format($$ update public.inventory_events set delta_qty = 7 where lot_id = %L $$, :'lot1'), 'events cannot be edited');
select test.expect_error(format($$ delete from public.inventory_events where lot_id = %L $$, :'lot1'), 'events cannot be deleted');
select test.expect_error(format($$ update public.inventory_lots set cached_qty_packages = 99 where id = %L $$, :'lot1'), 'clients cannot write cached_qty_packages');
select test.expect_error(format($$ insert into public.inventory_events (household_id, lot_id, event_type, delta_qty, source, actor_user_id, occurred_at_hlc, client_op_id)
  values (%L, %L, 'ADD', -1, 'MANUAL', %L, '001766080000001-0000-naomi', gen_random_uuid()) $$, :'h1', :'lot1', :'B'), 'an ADD with a negative delta is rejected');
select test.expect_error(format($$ insert into public.inventory_events (household_id, lot_id, event_type, delta_qty, source, actor_user_id, occurred_at_hlc, client_op_id)
  values (%L, %L, 'CONSUME', -1, 'MANUAL', %L, '001766080000002-0000-naomi', gen_random_uuid()) $$, :'h1', :'lot1', :'A'), 'an event cannot be written in someone else''s name');
select test.assert(test.count(format('select 1 from public.inventory_lots where id = %L and date_type = %L', :'lot1', 'BEST_BEFORE')) = 1, 'editor can read the lot back');

-- ---------------------------------------------------------------- isolation: household 2 owner sees nothing of household 1
select set_config('request.jwt.claim.sub', :'C', false);
select test.assert(test.count(format('select 1 from public.households where id = %L', :'h1')) = 0, 'C cannot see household 1');
select test.assert(test.count(format('select 1 from public.household_members where household_id = %L', :'h1')) = 0, 'C cannot see household 1 members');
select test.assert(test.count(format('select 1 from public.storage_zones where household_id = %L', :'h1')) = 0, 'C cannot see household 1 zones');
select test.assert(test.count(format('select 1 from public.catalog_items where household_id = %L', :'h1')) = 0, 'C cannot see household 1 catalog');
select test.assert(test.count(format('select 1 from public.inventory_lots where household_id = %L', :'h1')) = 0, 'C cannot see household 1 lots');
select test.assert(test.count(format('select 1 from public.inventory_events where household_id = %L', :'h1')) = 0, 'C cannot see household 1 events');
select test.assert(test.count(format('select 1 from public.grocery_lists where household_id = %L', :'h1')) = 0, 'C cannot see household 1 lists');
select test.assert(test.count(format('select 1 from public.emergency_profiles where household_id = %L', :'h1')) = 0, 'C cannot see household 1 emergency profile');
select test.assert(test.count(format('select 1 from public.profiles where id = %L', :'A')) = 0, 'C cannot see profiles of people outside their household');
select test.expect_error(format($$ insert into public.storage_zones (household_id, name, tier) values (%L, 'x', 'FREEZER') $$, :'h1'), 'C cannot write into household 1');
select test.assert(test.rows_affected(format($$ update public.storage_zones set name = 'pwned' where id = %L $$, :'zone1')) = 0, 'C''s update to household 1 touches no rows');

-- Cross-household references are refused even by someone who belongs to both sides' guesswork
insert into public.storage_zones (household_id, name, tier) values (:'h2', 'Basement', 'LONG_TERM') returning id as zone2 \gset
select test.expect_error(format($$ insert into public.inventory_lots (household_id, catalog_item_id, zone_id, date_type) values (%L, %L, %L, 'NONE') $$, :'h2', :'item1', :'zone2'),
  'a lot cannot point at another household''s catalog item');

-- ---------------------------------------------------------------- viewer
select set_config('request.jwt.claim.sub', :'V', false);
select test.assert(test.count(format('select 1 from public.storage_zones where household_id = %L', :'h1')) = 1, 'viewer can read household 1');
select test.expect_error(format($$ insert into public.storage_zones (household_id, name, tier) values (%L, 'x', 'FREEZER') $$, :'h1'), 'viewer cannot insert');
select test.assert(test.rows_affected(format($$ update public.storage_zones set name = 'nope' where id = %L $$, :'zone1')) = 0, 'viewer''s update touches no rows');

-- ---------------------------------------------------------------- B sees the same household as A
select set_config('request.jwt.claim.sub', :'B', false);
select test.assert((select name from public.households where id = :'h1') = 'Our house', 'B sees the same household as A');
select test.assert(test.count(format('select 1 from public.profiles where id = %L', :'A')) = 1, 'household members can see each other''s profiles');

-- ---------------------------------------------------------------- reference data and anon
select test.assert(test.count('select 1 from public.preset_packs') = 2, 'signed-in users can read preset packs');
select test.expect_error($$ insert into public.regions (code, name) values ('CA-AB', 'Alberta') $$, 'clients cannot write regions');
reset role;
set role anon;
select test.expect_error($$ select * from public.households $$, 'anon has no access');
reset role;

\echo 'All database checks passed.'
