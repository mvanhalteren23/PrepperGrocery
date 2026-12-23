-- Phase 1 sync checks: sync_push, sync_pull, server-side quantity (SPEC 2.2–2.5, 5).
\set ON_ERROR_STOP on
\set QUIET on

\set M '00000000-0000-4000-b000-00000000000a'
\set N '00000000-0000-4000-b000-00000000000b'
\set V '00000000-0000-4000-b000-00000000000d'
\set X '00000000-0000-4000-b000-00000000000e'

insert into auth.users (id, email) values (:'M', 'm@example.com'), (:'N', 'n@example.com'), (:'V', 'v@example.com'), (:'X', 'x@example.com');

-- HLC helper: minutes after a fixed base, on a named device.
create function test.hlc(p_min int, p_dev text) returns text language sql immutable as $$
  select lpad((1766080000000 + p_min * 60000)::text, 15, '0') || '-0000-' || p_dev;
$$;
-- Build a single-op batch and push it; returns the response.
create function test.push(ops jsonb) returns jsonb language sql as $$ select public.sync_push(ops) $$;
grant execute on function test.hlc(int, text), test.push(jsonb) to authenticated;

set role authenticated;
select set_config('request.jwt.claim.sub', :'M', false);
select public.create_household('Sync house') as h \gset
select public.create_invite(:'h') as code_n \gset
select public.create_invite(:'h', 'VIEWER') as code_v \gset
select set_config('request.jwt.claim.sub', :'N', false);
select public.accept_invite(:'code_n') \gset
select set_config('request.jwt.claim.sub', :'V', false);
select public.accept_invite(:'code_v') \gset
select set_config('request.jwt.claim.sub', :'X', false);
select public.create_household('Other house') as hx \gset

\set zone '00000000-0000-4000-c000-000000000001'
\set item '00000000-0000-4000-c000-000000000002'
\set lot  '00000000-0000-4000-c000-000000000003'
\set lot2 '00000000-0000-4000-c000-000000000004'
\set zone2 '00000000-0000-4000-c000-000000000005'

-- ---------------------------------------------------------------- create, retry, LWW
select set_config('request.jwt.claim.sub', :'M', false);
select test.push(jsonb_build_array(jsonb_build_object(
  'op', 'create', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000001', 'household_id', :'h',
  'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(0, 'matt'),
  'values', jsonb_build_object('name', 'Fridge', 'tier', 'DAILY_FRIDGE')))) as r \gset
select test.assert((:'r'::jsonb -> 'accepted') ? 'aaaaaaaa-0000-4000-8000-000000000001', 'create is accepted');
select test.assert((select name from public.storage_zones where id = :'zone') = 'Fridge', 'zone row exists');
select test.assert((select field_hlc ->> 'name' from public.storage_zones where id = :'zone') = test.hlc(0, 'matt'), 'field HLC is recorded');
select test.assert((:'r'::jsonb ->> 'server_seq')::bigint > 0, 'response carries server_seq');

select test.push(jsonb_build_array(jsonb_build_object(
  'op', 'create', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000001', 'household_id', :'h',
  'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(0, 'matt'),
  'values', jsonb_build_object('name', 'Fridge', 'tier', 'DAILY_FRIDGE')))) as r \gset
select test.assert((:'r'::jsonb -> 'duplicates') ? 'aaaaaaaa-0000-4000-8000-000000000001', 'a retried op is reported as a duplicate, not re-applied');

-- Naomi renames at 0:05; Matt's rename made at 0:02 arrives later and must lose.
select set_config('request.jwt.claim.sub', :'N', false);
select test.push(jsonb_build_array(jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000002', 'household_id', :'h',
  'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(5, 'naomi'), 'field', 'name', 'value', 'Main fridge'))) \gset
select set_config('request.jwt.claim.sub', :'M', false);
select test.push(jsonb_build_array(
  jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000003', 'household_id', :'h',
    'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(2, 'matt'), 'field', 'name', 'value', 'Old name'),
  jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000004', 'household_id', :'h',
    'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(3, 'matt'), 'field', 'sort_order', 'value', 4))) as r \gset
select test.assert(jsonb_array_length(:'r'::jsonb -> 'accepted') = 2, 'a losing edit is still accepted (it was valid, it just lost)');
select test.assert((select name from public.storage_zones where id = :'zone') = 'Main fridge', 'the later edit wins even when the earlier one arrives last');
select test.assert((select sort_order from public.storage_zones where id = :'zone') = 4, 'edits to other fields still apply');

-- HLC order is byte order: uppercase sorts before lowercase in C collation, unlike most locales.
select test.push(jsonb_build_array(jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000005', 'household_id', :'h',
  'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(9, 'Zdev'), 'field', 'name', 'value', 'Z'))) \gset
select test.push(jsonb_build_array(jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000006', 'household_id', :'h',
  'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(9, 'adev'), 'field', 'name', 'value', 'a'))) \gset
select test.assert((select name from public.storage_zones where id = :'zone') = 'a', 'equal times break ties by device id in byte order, same as the phone');

-- ---------------------------------------------------------------- delete vs edit
select test.push(jsonb_build_array(jsonb_build_object('op', 'delete', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000007', 'household_id', :'h',
  'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(20, 'matt')))) \gset
select test.assert((select deleted_at is not null from public.storage_zones where id = :'zone'), 'a delete later than every edit deletes the row');
select set_config('request.jwt.claim.sub', :'N', false);
select test.push(jsonb_build_array(jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000008', 'household_id', :'h',
  'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(15, 'naomi'), 'field', 'sort_order', 'value', 1))) \gset
select test.assert((select deleted_at is not null from public.storage_zones where id = :'zone'), 'an edit made before the delete does not revive it');
select test.push(jsonb_build_array(jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000009', 'household_id', :'h',
  'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(25, 'naomi'), 'field', 'name', 'value', 'Fridge (back)'))) \gset
select test.assert((select deleted_at is null from public.storage_zones where id = :'zone'), 'an edit made after the delete revives the row');

-- ---------------------------------------------------------------- refusals
select set_config('request.jwt.claim.sub', :'M', false);
select test.push(jsonb_build_array(
  jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000010', 'household_id', :'h',
    'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(30, 'matt'), 'field', 'household_id', 'value', :'hx'),
  jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000011', 'household_id', :'h',
    'table', 'storage_zones', 'row_id', :'zone', 'hlc', 'not-an-hlc', 'field', 'name', 'value', 'x'),
  jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000012', 'household_id', :'h',
    'table', 'profiles', 'row_id', :'M', 'hlc', test.hlc(30, 'matt'), 'field', 'display_name', 'value', 'x'),
  jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000013', 'household_id', :'h',
    'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(31, 'matt'), 'field', 'name', 'value', 'Fridge'))) as r \gset
select test.assert(jsonb_array_length(:'r'::jsonb -> 'rejected') = 3, 'server-owned field, bad HLC and non-synced table are each rejected');
select test.assert(:'r'::jsonb -> 'accepted' = '["aaaaaaaa-0000-4000-8000-000000000013"]'::jsonb, 'the valid op in the same batch still applies');
select test.assert((select household_id from public.storage_zones where id = :'zone') = :'h'::uuid, 'household_id was not changed');

select set_config('request.jwt.claim.sub', :'V', false);
select test.push(jsonb_build_array(jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000014', 'household_id', :'h',
  'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(40, 'viewer'), 'field', 'name', 'value', 'viewer was here'))) as r \gset
select test.assert(jsonb_array_length(:'r'::jsonb -> 'rejected') = 1, 'a viewer cannot push');

select set_config('request.jwt.claim.sub', :'X', false);
select test.push(jsonb_build_array(jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000015', 'household_id', :'h',
  'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(40, 'x'), 'field', 'name', 'value', 'pwned'))) as r \gset
select test.assert(jsonb_array_length(:'r'::jsonb -> 'rejected') = 1, 'a non-member cannot push into the household');
select test.push(jsonb_build_array(jsonb_build_object('op', 'patch', 'client_op_id', 'aaaaaaaa-0000-4000-8000-000000000016', 'household_id', :'hx',
  'table', 'storage_zones', 'row_id', :'zone', 'hlc', test.hlc(40, 'x'), 'field', 'name', 'value', 'pwned'))) as r \gset
select test.assert(:'r'::jsonb -> 'rejected' -> 0 ->> 'reason' = 'row belongs to another household', 'naming your own household does not unlock another household''s row');
select set_config('request.jwt.claim.sub', :'M', false);
select test.assert((select name from public.storage_zones where id = :'zone') = 'Fridge', 'zone unchanged by refused ops');

-- ---------------------------------------------------------------- events and server-side quantity (yogurt case)
select set_config('request.jwt.claim.sub', :'M', false);
select test.push(jsonb_build_array(
  jsonb_build_object('op', 'create', 'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000001', 'household_id', :'h',
    'table', 'catalog_items', 'row_id', :'item', 'hlc', test.hlc(100, 'matt'), 'values', jsonb_build_object('name', 'Greek yogurt')),
  jsonb_build_object('op', 'create', 'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000002', 'household_id', :'h',
    'table', 'inventory_lots', 'row_id', :'lot', 'hlc', test.hlc(100, 'matt'),
    'values', jsonb_build_object('catalog_item_id', :'item', 'zone_id', :'zone', 'date_value', '2026-12-28', 'date_type', 'BEST_BEFORE')),
  jsonb_build_object('op', 'event', 'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000003', 'household_id', :'h',
    'event', jsonb_build_object('id', gen_random_uuid(), 'household_id', :'h', 'lot_id', :'lot', 'actor_user_id', :'M', 'source', 'MANUAL',
      'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000003', 'occurred_at_hlc', test.hlc(480, 'matt'), 'event_type', 'ADD', 'delta_qty', 6)),
  jsonb_build_object('op', 'event', 'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000004', 'household_id', :'h',
    'event', jsonb_build_object('id', gen_random_uuid(), 'household_id', :'h', 'lot_id', :'lot', 'actor_user_id', :'M', 'source', 'PHOTO_DIFF',
      'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000004', 'occurred_at_hlc', test.hlc(600, 'matt'), 'event_type', 'SET', 'set_qty', 5)))) as r \gset
select test.assert(jsonb_array_length(:'r'::jsonb -> 'accepted') = 4, 'catalog item, lot and two events accepted in one batch');
select test.assert((select cached_qty_packages from public.inventory_lots where id = :'lot') = 5, 'quantity follows the SET');

select set_config('request.jwt.claim.sub', :'N', false);
select test.push(jsonb_build_array(jsonb_build_object('op', 'event', 'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000005', 'household_id', :'h',
  'event', jsonb_build_object('id', gen_random_uuid(), 'household_id', :'h', 'lot_id', :'lot', 'actor_user_id', :'N', 'source', 'MANUAL',
    'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000005', 'occurred_at_hlc', test.hlc(630, 'naomi'), 'event_type', 'CONSUME', 'delta_qty', -1)))) \gset
select test.push(jsonb_build_array(jsonb_build_object('op', 'event', 'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000006', 'household_id', :'h',
  'event', jsonb_build_object('id', gen_random_uuid(), 'household_id', :'h', 'lot_id', :'lot', 'actor_user_id', :'N', 'source', 'MANUAL',
    'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000006', 'occurred_at_hlc', test.hlc(540, 'naomi'), 'event_type', 'CONSUME', 'delta_qty', -1)))) \gset
select test.assert((select cached_qty_packages from public.inventory_lots where id = :'lot') = 4,
  'yogurt case: the 9:00 consume synced late is absorbed by the 10:00 SET; the 10:30 consume applies (= 4)');

-- Events must be in the signed-in user's name and household
select test.push(jsonb_build_array(jsonb_build_object('op', 'event', 'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000007', 'household_id', :'h',
  'event', jsonb_build_object('id', gen_random_uuid(), 'household_id', :'h', 'lot_id', :'lot', 'actor_user_id', :'M', 'source', 'MANUAL',
    'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000007', 'occurred_at_hlc', test.hlc(700, 'naomi'), 'event_type', 'CONSUME', 'delta_qty', -1)))) as r \gset
select test.assert(jsonb_array_length(:'r'::jsonb -> 'rejected') = 1, 'an event in someone else''s name is rejected');
select test.push(jsonb_build_array(jsonb_build_object('op', 'event', 'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000008', 'household_id', :'h',
  'event', jsonb_build_object('id', gen_random_uuid(), 'household_id', :'h', 'lot_id', :'lot', 'actor_user_id', :'N', 'source', 'MANUAL',
    'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000008', 'occurred_at_hlc', test.hlc(700, 'naomi'), 'event_type', 'CONSUME', 'delta_qty', 1)))) as r \gset
select test.assert(jsonb_array_length(:'r'::jsonb -> 'rejected') = 1, 'a CONSUME with a positive delta is rejected');

-- Clamp at zero
select test.push(jsonb_build_array(jsonb_build_object('op', 'event', 'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000009', 'household_id', :'h',
  'event', jsonb_build_object('id', gen_random_uuid(), 'household_id', :'h', 'lot_id', :'lot', 'actor_user_id', :'N', 'source', 'MANUAL',
    'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000009', 'occurred_at_hlc', test.hlc(710, 'naomi'), 'event_type', 'CONSUME', 'delta_qty', -10)))) \gset
select test.assert((select cached_qty_packages from public.inventory_lots where id = :'lot') = 0, 'quantity is clamped at zero');
select test.push(jsonb_build_array(jsonb_build_object('op', 'event', 'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000010', 'household_id', :'h',
  'event', jsonb_build_object('id', gen_random_uuid(), 'household_id', :'h', 'lot_id', :'lot', 'actor_user_id', :'N', 'source', 'MANUAL',
    'client_op_id', 'bbbbbbbb-0000-4000-8000-000000000010', 'occurred_at_hlc', test.hlc(720, 'naomi'), 'event_type', 'ADD', 'delta_qty', 3)))) \gset
select test.assert((select cached_qty_packages from public.inventory_lots where id = :'lot') = 0,
  'an ADD after a clamp starts from the raw (negative) total, same as packages/core');

-- TRANSFER moves stock between lots atomically
select set_config('request.jwt.claim.sub', :'M', false);
select test.push(jsonb_build_array(
  jsonb_build_object('op', 'create', 'client_op_id', 'cccccccc-0000-4000-8000-000000000001', 'household_id', :'h',
    'table', 'storage_zones', 'row_id', :'zone2', 'hlc', test.hlc(800, 'matt'), 'values', jsonb_build_object('name', 'Basement', 'tier', 'LONG_TERM')),
  jsonb_build_object('op', 'create', 'client_op_id', 'cccccccc-0000-4000-8000-000000000002', 'household_id', :'h',
    'table', 'inventory_lots', 'row_id', :'lot2', 'hlc', test.hlc(800, 'matt'),
    'values', jsonb_build_object('catalog_item_id', :'item', 'zone_id', :'zone2', 'date_type', 'NONE')),
  jsonb_build_object('op', 'event', 'client_op_id', 'cccccccc-0000-4000-8000-000000000003', 'household_id', :'h',
    'event', jsonb_build_object('id', gen_random_uuid(), 'household_id', :'h', 'lot_id', :'lot2', 'actor_user_id', :'M', 'source', 'MANUAL',
      'client_op_id', 'cccccccc-0000-4000-8000-000000000003', 'occurred_at_hlc', test.hlc(801, 'matt'), 'event_type', 'ADD', 'delta_qty', 4)),
  -- A stock-take on the clamped lot resets it to a real count before the transfer.
  jsonb_build_object('op', 'event', 'client_op_id', 'cccccccc-0000-4000-8000-000000000005', 'household_id', :'h',
    'event', jsonb_build_object('id', gen_random_uuid(), 'household_id', :'h', 'lot_id', :'lot', 'actor_user_id', :'M', 'source', 'MANUAL',
      'client_op_id', 'cccccccc-0000-4000-8000-000000000005', 'occurred_at_hlc', test.hlc(790, 'matt'), 'event_type', 'SET', 'set_qty', 0)),
  jsonb_build_object('op', 'event', 'client_op_id', 'cccccccc-0000-4000-8000-000000000004', 'household_id', :'h',
    'event', jsonb_build_object('id', gen_random_uuid(), 'household_id', :'h', 'lot_id', :'lot2', 'to_lot_id', :'lot', 'actor_user_id', :'M', 'source', 'MANUAL',
      'client_op_id', 'cccccccc-0000-4000-8000-000000000004', 'occurred_at_hlc', test.hlc(802, 'matt'), 'event_type', 'TRANSFER', 'delta_qty', 1.5)))) as r \gset
select test.assert(jsonb_array_length(:'r'::jsonb -> 'accepted') = 5, 'zone, lot, stock-take and transfer accepted');
select test.assert((select cached_qty_packages from public.inventory_lots where id = :'lot2') = 2.5, 'TRANSFER subtracts from the source lot');
select test.assert((select cached_qty_packages from public.inventory_lots where id = :'lot') = 1.5, 'TRANSFER adds to the destination lot');
select test.expect_error(format($$ update public.inventory_lots set cached_qty_packages = 9 where id = %L $$, :'lot'), 'clients still cannot write the quantity directly');

-- ---------------------------------------------------------------- grocery merge (SPEC 2.4)
select id as list from public.grocery_lists where household_id = :'h' and kind = 'MAIN' \gset
\set g1 '00000000-0000-4000-d000-000000000001'
\set g2 '00000000-0000-4000-d000-000000000002'
\set g3 '00000000-0000-4000-d000-000000000003'
-- Matt adds "Milk" at 0:10 (pushed first); Naomi added " milk" at 0:05 offline (pushed second); a third add at 0:01 arrives last.
select test.push(jsonb_build_array(jsonb_build_object('op', 'create', 'client_op_id', 'dddddddd-0000-4000-8000-000000000001', 'household_id', :'h',
  'table', 'grocery_list_items', 'row_id', :'g1', 'hlc', test.hlc(1010, 'matt'),
  'values', jsonb_build_object('list_id', :'list', 'name', 'Milk', 'target_qty', 1, 'reasons', jsonb_build_array('MANUAL'))))) \gset
select test.assert((select normalized_name from public.grocery_list_items where id = :'g1') = 'milk', 'server computes normalized_name');
select set_config('request.jwt.claim.sub', :'N', false);
select test.push(jsonb_build_array(jsonb_build_object('op', 'create', 'client_op_id', 'dddddddd-0000-4000-8000-000000000002', 'household_id', :'h',
  'table', 'grocery_list_items', 'row_id', :'g2', 'hlc', test.hlc(1005, 'naomi'),
  'values', jsonb_build_object('list_id', :'list', 'name', '  MILK ', 'target_qty', 2, 'reasons', jsonb_build_array('LOW_STOCK'))))) \gset
select test.assert((select merged_into_id from public.grocery_list_items where id = :'g1') = :'g2'::uuid, 'the later-created duplicate merges into the earlier one');
select test.assert((select target_qty from public.grocery_list_items where id = :'g2') = 2, 'keeper takes the larger quantity');
select test.assert((select reasons::text from public.grocery_list_items where id = :'g2') = '{LOW_STOCK,MANUAL}', 'reasons are unioned in the stable order');
select test.assert((select deleted_at is not null from public.grocery_list_items where id = :'g1'), 'merged row is tombstoned');

select test.push(jsonb_build_array(jsonb_build_object('op', 'create', 'client_op_id', 'dddddddd-0000-4000-8000-000000000003', 'household_id', :'h',
  'table', 'grocery_list_items', 'row_id', :'g3', 'hlc', test.hlc(1001, 'naomi'),
  'values', jsonb_build_object('list_id', :'list', 'name', 'milk', 'target_qty', 1, 'reasons', jsonb_build_array('RECIPE'))))) \gset
select test.assert((select count(*) from public.grocery_list_items where list_id = :'list' and deleted_at is null) = 1, 'one milk row is visible');
select test.assert((select id from public.grocery_list_items where list_id = :'list' and deleted_at is null) = :'g3'::uuid, 'the earliest add is the keeper whatever the arrival order');
select test.assert((select count(*) from public.grocery_list_items where merged_into_id = :'g3') = 2, 'earlier merges are re-pointed at the new keeper (no chains)');
select test.assert((select target_qty from public.grocery_list_items where id = :'g3') = 2, 'keeper keeps the largest quantity across all three');

-- Check-off records who; a checked keeper does not resurrect duplicates
select test.push(jsonb_build_array(jsonb_build_object('op', 'patch', 'client_op_id', 'dddddddd-0000-4000-8000-000000000004', 'household_id', :'h',
  'table', 'grocery_list_items', 'row_id', :'g3', 'hlc', test.hlc(1100, 'naomi'), 'field', 'is_checked', 'value', true))) \gset
select test.assert((select checked_by from public.grocery_list_items where id = :'g3') = :'N'::uuid, 'checking an item records who checked it');
select test.assert((select count(*) from public.grocery_list_items where list_id = :'list' and deleted_at is null and not is_checked) = 0, 'merged duplicates stay merged after the keeper is checked');
select test.push(jsonb_build_array(jsonb_build_object('op', 'patch', 'client_op_id', 'dddddddd-0000-4000-8000-000000000005', 'household_id', :'h',
  'table', 'grocery_list_items', 'row_id', :'g1', 'hlc', test.hlc(1200, 'matt'), 'field', 'target_qty', 'value', 9))) \gset
select test.assert((select deleted_at is not null from public.grocery_list_items where id = :'g1'), 'editing a merged row does not bring it back');

-- Emergency profile is keyed by household_id
select test.push(jsonb_build_array(jsonb_build_object('op', 'patch', 'client_op_id', 'dddddddd-0000-4000-8000-000000000006', 'household_id', :'h',
  'table', 'emergency_profiles', 'row_id', :'h', 'hlc', test.hlc(1300, 'naomi'), 'field', 'target_days', 'value', 14))) \gset
select test.assert((select target_days from public.emergency_profiles where household_id = :'h') = 14, 'emergency profile patches by household id');

-- Phase 2: setup and bundle schedule fields
select test.assert((select onboarded_on is null and bundle_interval_days = 7 and last_bundle_on is null from public.emergency_profiles where household_id = :'h'), 'a new household has not been set up for emergencies yet');
select test.push(jsonb_build_array(
  jsonb_build_object('op', 'patch', 'client_op_id', 'dddddddd-0000-4000-8000-000000000007', 'household_id', :'h',
    'table', 'emergency_profiles', 'row_id', :'h', 'hlc', test.hlc(1301, 'naomi'), 'field', 'onboarded_on', 'value', '2026-12-23'),
  jsonb_build_object('op', 'patch', 'client_op_id', 'dddddddd-0000-4000-8000-000000000008', 'household_id', :'h',
    'table', 'emergency_profiles', 'row_id', :'h', 'hlc', test.hlc(1302, 'naomi'), 'field', 'pet_weights_kg', 'value', jsonb_build_array(20, 4.5)))) \gset
select test.assert((select onboarded_on = '2026-12-23' and pet_weights_kg = '{20,4.5}' from public.emergency_profiles where household_id = :'h'), 'setup date and pet weights sync');

-- Reminder states sync, and record who dealt with them
select test.push(jsonb_build_array(
  jsonb_build_object('op', 'create', 'client_op_id', 'dddddddd-0000-4000-8000-000000000009', 'household_id', :'h',
    'table', 'notification_states', 'row_id', 'eeeeeeee-0000-4000-8000-000000000001', 'hlc', test.hlc(1303, 'naomi'),
    'values', jsonb_build_object('rule_key', 'rotate', 'lot_key', 'x', 'status', 'OPEN')),
  jsonb_build_object('op', 'patch', 'client_op_id', 'dddddddd-0000-4000-8000-000000000010', 'household_id', :'h',
    'table', 'notification_states', 'row_id', 'eeeeeeee-0000-4000-8000-000000000001', 'hlc', test.hlc(1304, 'naomi'), 'field', 'status', 'value', 'ACTED'))) \gset
select test.assert((select status = 'ACTED' and acted_by = :'N'::uuid and deleted_at is null from public.notification_states where household_id = :'h' and rule_key = 'rotate'), 'a reminder state syncs and records who acted');

-- ---------------------------------------------------------------- sync_pull
select set_config('request.jwt.claim.sub', :'V', false);
select public.sync_pull(0, 500) as p \gset
select test.assert(not (:'p'::jsonb ->> 'has_more')::boolean, 'one page covers the household');
select test.assert((select count(*) from jsonb_array_elements(:'p'::jsonb -> 'changes') c where c ->> 'table' = 'inventory_events') = 9, 'viewer pulls all 9 events');
select test.assert((select (c -> 'row' ->> 'cached_qty_packages')::numeric from jsonb_array_elements(:'p'::jsonb -> 'changes') c
  where c ->> 'table' = 'inventory_lots' and c -> 'row' ->> 'id' = :'lot') = 1.5, 'pulled lot carries the derived quantity');
select test.assert((select count(*) from jsonb_array_elements(:'p'::jsonb -> 'changes') c
  where c ->> 'table' = 'grocery_list_items' and c -> 'row' ->> 'merged_into_id' is not null) = 2, 'tombstoned merged rows are pulled so devices hide them');
select test.assert((select bool_and((c ->> 'server_seq')::bigint > 0) from jsonb_array_elements(:'p'::jsonb -> 'changes') c), 'every change carries its server_seq');
select test.assert((select count(*) from jsonb_array_elements(:'p'::jsonb -> 'changes') c where c -> 'row' ->> 'household_id' = :'hx'
  or (c ->> 'table' = 'households' and c -> 'row' ->> 'id' = :'hx')) = 0, 'nothing from another household is pulled');
select jsonb_array_length(:'p'::jsonb -> 'changes') as total \gset

-- Paging: 3 at a time must return the same set, in order, with no gaps.
create temp table pulled (seq bigint);
grant all on pulled to authenticated;
do $$
declare cursor_seq bigint := 0; page jsonb; guard int := 0;
begin
  loop
    page := public.sync_pull(cursor_seq, 3);
    insert into pulled select (c ->> 'server_seq')::bigint from jsonb_array_elements(page -> 'changes') c;
    cursor_seq := (page ->> 'next_seq')::bigint;
    exit when not (page ->> 'has_more')::boolean;
    guard := guard + 1;
    if guard > 1000 then raise exception 'paging did not terminate'; end if;
  end loop;
end $$;
select test.assert((select count(*) from pulled) = :total, 'paged pulls return every change exactly once');
select test.assert((select count(distinct seq) from pulled) = :total, 'no change is repeated across pages');
select public.sync_pull((select max(seq) from pulled), 500) as p2 \gset
select test.assert(jsonb_array_length(:'p2'::jsonb -> 'changes') = 0 and (:'p2'::jsonb ->> 'next_seq')::bigint = (select max(seq) from pulled), 'pulling from the latest cursor returns nothing and keeps the cursor');

select set_config('request.jwt.claim.sub', :'X', false);
select public.sync_pull(0, 500) as px \gset
select test.assert((select count(*) from jsonb_array_elements(:'px'::jsonb -> 'changes') c where c -> 'row' ->> 'household_id' = :'h') = 0, 'an outsider pulls nothing from the household');

reset role;
set role anon;
select test.expect_error($$ select public.sync_push('[]'::jsonb) $$, 'anon cannot push');
select test.expect_error($$ select public.sync_pull(0, 10) $$, 'anon cannot pull');
reset role;

\echo 'All sync checks passed.'
