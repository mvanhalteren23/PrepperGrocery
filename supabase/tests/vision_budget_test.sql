-- Phase 3: model-run budget guard and barcode rules.
\set A 'c1000000-0000-4000-8000-000000000001'
\set B 'c1000000-0000-4000-8000-000000000002'
insert into auth.users (id, email) values (:'A', 'cap-a@test'), (:'B', 'cap-b@test');
set role authenticated;
select set_config('request.jwt.claim.sub', :'A', false);
select public.create_household('Capture house') as h \gset

select public.begin_model_run(:'h', 'RECEIPT', 'm') as r \gset
select public.finish_model_run(:'r', 4000, 900, 0.085, 2100, true);
select test.assert((select cost_estimate_cents = 0.085 and kind = 'RECEIPT' and validated and created_by = :'A'::uuid from public.vision_runs where id = :'r'), 'a run is logged with its sub-cent cost');
select test.expect_error(format('select public.finish_model_run(%L, 1, 1, 0, 1, true)', :'r'), 'a finished run cannot be rewritten');
select test.expect_error(format('insert into public.vision_runs (household_id, model) values (%L, ''x'')', :'h'), 'runs cannot be written directly');

select set_config('request.jwt.claim.sub', :'B', false);
select test.expect_error(format('select public.begin_model_run(%L, ''RECEIPT'', ''m'')', :'h'), 'an outsider cannot spend a household''s budget');
select public.create_household('Other house') as h2 \gset
select public.begin_model_run(:'h2', 'RECEIPT', 'm') as r2 \gset
select set_config('request.jwt.claim.sub', :'A', false);
select test.expect_error(format('select public.finish_model_run(%L, 1, 1, 0, 1, true)', :'r2'), 'another person''s run cannot be finished');

do $$ declare h uuid := (select id from public.households where name = 'Capture house'); begin
  for i in 1..29 loop perform public.begin_model_run(h, 'RECEIPT', 'm'); end loop;
end $$;
select test.expect_error(format('select public.begin_model_run(%L, ''RECEIPT'', ''m'')', :'h'), 'the 31st run in a day is refused');
reset role;
update public.vision_runs set created_at = now() - interval '40 days' where household_id = :'h';
set role authenticated;
select test.assert(public.begin_model_run(:'h', 'RECEIPT', 'm') is not null, 'runs are allowed again on another day');
update public.households set model_monthly_cap_cents = 1 where id = :'h';
select test.expect_error(format('select public.begin_model_run(%L, ''RECEIPT'', ''m'')', :'h'), 'the monthly cap stops new runs, counting unfinished ones');
update public.households set model_monthly_cap_cents = 1500 where id = :'h';
select test.assert(public.begin_model_run(:'h', 'RECEIPT', 'm') is not null, 'raising the cap allows runs again');

select test.expect_error($$ insert into public.barcode_cache (barcode, payload, source) values ('1', '{}', 'x') $$, 'people cannot write the shared product cache');
insert into public.catalog_items (household_id, name, barcode) values (:'h', 'Beans', '0012345678905'), (:'h', 'Beans again', '0012345678905');
select test.assert(true, 'the same barcode on two items is accepted, so scanned stock is never refused');
reset role;
\echo 'All capture checks passed.'
