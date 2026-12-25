-- MCP access tokens (SPEC 3.5, 6): scope, household isolation, limits, revocation.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000f001', 'mcp-owner@test'),
  ('00000000-0000-4000-8000-00000000f002', 'mcp-other@test');
create temp table ctx (k text primary key, v text);
grant all on ctx to authenticated, service_role;
create function pg_temp.h(t text) returns text language sql as $$ select encode(sha256(convert_to(t, 'UTF8')), 'hex') $$;
create function pg_temp.c(p_k text) returns text language sql as $$ select v from ctx where k = p_k $$;

-- Each person makes a household and a token.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000f002', false);
insert into ctx values ('other', public.create_household('Other house')::text);
insert into public.storage_zones (household_id, name, tier) values (pg_temp.c('other')::uuid, 'Secret zone', 'DAILY_PANTRY');
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000f001', false);
insert into ctx values ('mine', public.create_household('My house')::text);
insert into public.storage_zones (household_id, name, tier) values (pg_temp.c('mine')::uuid, 'My zone', 'DAILY_PANTRY');
insert into public.api_tokens (household_id, user_id, label, token_hash, scopes) values
  (pg_temp.c('mine')::uuid, auth.uid(), 'Claude', sha256('all'), '{inventory:read,grocery:write,emergency:read}'),
  (pg_temp.c('mine')::uuid, auth.uid(), 'Reader', sha256('reader'), '{inventory:read}');
select test.expect_error(format($$insert into public.api_tokens (household_id, user_id, label, token_hash, scopes) values (%L, auth.uid(), 'x', sha256('x'), '{inventory:read}')$$, pg_temp.c('other')), 'cannot make a token for another household');
select test.expect_error(format($$insert into public.api_tokens (household_id, user_id, label, token_hash, scopes) values (%L, auth.uid(), E'two\nlines', sha256('y'), '{inventory:read}')$$, pg_temp.c('mine')), 'a token name is one line');
select test.expect_error(format($$insert into public.api_tokens (household_id, user_id, label, token_hash, scopes) values (%L, auth.uid(), 'x', 'short', '{inventory:read}')$$, pg_temp.c('mine')), 'only a full hash is stored');
select test.expect_error($$select public.mcp_authenticate(repeat('0', 64))$$, 'signed-in users cannot run the MCP functions');
select test.expect_error($$select * from public.api_token_writes$$, 'signed-in users cannot read the usage log');
select set_config('request.jwt.claim.sub', '', false);
reset role;

grant usage on schema test to service_role;
grant execute on all functions in schema test to service_role;
insert into ctx select 'list', id::text from public.grocery_lists where household_id = pg_temp.c('mine')::uuid and kind = 'MAIN';
create function pg_temp.ops(n int, p_household text, p_table text default 'grocery_list_items', p_op text default 'create') returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('op', p_op, 'client_op_id', gen_random_uuid(), 'household_id', p_household, 'hlc', '001900000000000-0000-mcp', 'table', p_table, 'row_id', gen_random_uuid(),
    'values', jsonb_build_object('list_id', (select v from ctx where k = 'list'), 'name', 'Item ' || gen_random_uuid(), 'target_qty', 1, 'reasons', '["API"]'::jsonb, 'store_type', 'GROCERY', 'batch_id', '00000000-0000-4000-8000-0000000000ba'))) from generate_series(1, n)
$$;

set role service_role;
select test.assert(public.mcp_authenticate(pg_temp.h('nope')) is null, 'an unknown token is refused');
select test.assert(public.mcp_authenticate('not hex') is null, 'a malformed hash is refused');
select test.assert(public.mcp_authenticate(pg_temp.h('all')) ->> 'household_id' = pg_temp.c('mine'), 'a token speaks for its own household');
select test.assert(public.mcp_read(pg_temp.h('all'), 'inventory:read')::text like '%My zone%', 'reads its household');
select test.assert(public.mcp_read(pg_temp.h('all'), 'inventory:read')::text not like '%Secret zone%', 'never reads another household');
select test.assert(public.mcp_read(pg_temp.h('all'), 'emergency:read')::text not like '%' || pg_temp.c('other') || '%', 'emergency data is its own household only');
select test.assert(public.mcp_read(pg_temp.h('reader'), 'inventory:read')::text not like '%grocery_lists%', 'inventory access does not include the list');
select test.expect_error(format('select public.mcp_read(%L, %L)', pg_temp.h('reader'), 'emergency:read'), 'a scope the token lacks');
select test.expect_error(format('select public.mcp_add_items(%L, %L)', pg_temp.h('reader'), pg_temp.ops(1, pg_temp.c('mine'))), 'read-only token cannot add');
select test.expect_error(format('select public.mcp_add_items(%L, %L)', pg_temp.h('all'), pg_temp.ops(1, pg_temp.c('other'))), 'cannot write to another household');
select test.expect_error(format('select public.mcp_add_items(%L, %L)', pg_temp.h('all'), pg_temp.ops(1, pg_temp.c('mine'), 'storage_zones')), 'cannot write to another table');
select test.expect_error(format('select public.mcp_add_items(%L, %L)', pg_temp.h('all'), pg_temp.ops(1, pg_temp.c('mine'), 'grocery_list_items', 'delete')), 'cannot delete');
select test.expect_error(format('select public.mcp_add_items(%L, %L)', pg_temp.h('all'), pg_temp.ops(26, pg_temp.c('mine'))), 'more than 25 items in one call');
select test.assert(jsonb_array_length(public.mcp_add_items(pg_temp.h('all'), pg_temp.ops(25, pg_temp.c('mine'))) -> 'accepted') = 25, 'adds 25 items');
select test.assert(jsonb_array_length(public.mcp_add_items(pg_temp.h('all'), pg_temp.ops(25, pg_temp.c('mine'))) -> 'accepted') = 25, 'adds 25 more');
select test.expect_error(format('select public.mcp_add_items(%L, %L)', pg_temp.h('all'), pg_temp.ops(11, pg_temp.c('mine'))), 'the 61st item in an hour');
select test.assert(jsonb_array_length(public.mcp_add_items(pg_temp.h('all'), pg_temp.ops(10, pg_temp.c('mine'))) -> 'accepted') = 10, 'the 60th item in an hour still fits');
select test.assert(coalesce(current_setting('request.jwt.claim.sub', true), '') = '', 'the call does not stay signed in as the owner');
reset role;

update public.household_members set role = 'VIEWER' where user_id = '00000000-0000-4000-8000-00000000f001';
delete from public.api_token_writes;
select test.assert(jsonb_array_length(public.mcp_add_items(pg_temp.h('all'), pg_temp.ops(1, pg_temp.c('mine'))) -> 'accepted') = 0, 'a viewer''s token cannot add');
update public.api_tokens set revoked_at = now() where label = 'Reader';
select test.assert(public.mcp_authenticate(pg_temp.h('reader')) is null, 'a revoked token stops working');
delete from public.household_members where user_id = '00000000-0000-4000-8000-00000000f001';
select test.assert(public.mcp_authenticate(pg_temp.h('all')) is null, 'a token stops working when its owner leaves');
\echo 'All MCP checks passed.'
