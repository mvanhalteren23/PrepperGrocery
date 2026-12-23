-- Hardening found by running Supabase's security advisor on the hosted project (SPEC 6).

-- 1. Supabase grants ALL on new tables to signed-in users. Row-level security doesn't
--    cover TRUNCATE, and the app never needs it, REFERENCES or TRIGGER.
do $$ declare t record; begin
  for t in select c.oid::regclass as name from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' loop
    execute format('revoke truncate, references, trigger on %s from anon, authenticated', t.name);
  end loop;
end $$;
alter default privileges in schema public revoke truncate, references, trigger on tables from anon, authenticated;

-- 2. Trigger functions are never called directly, and the membership checks are only for signed-in users.
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.recompute_lot_qty() from public, anon, authenticated;
revoke execute on function public.is_household_member(uuid), public.can_edit_household(uuid), public.is_household_owner(uuid) from public, anon;
grant execute on function public.is_household_member(uuid), public.can_edit_household(uuid), public.is_household_owner(uuid) to authenticated, service_role;

-- 3. Pin where the remaining helper functions look up names.
do $$ declare f record; begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('alter function %s set search_path = public, pg_temp', f.sig);
  end loop;
end $$;
