-- Permissions the security advisor asks for.
select test.assert(not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and has_table_privilege('authenticated', c.oid, 'truncate')), 'signed-in users cannot truncate any table');
select test.assert(not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')), 'signed-out visitors cannot run any privileged function');
select test.assert(not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')), 'every function pins its search path');
\echo 'All hardening checks passed.'
