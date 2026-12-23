-- Phase 3 capture (SPEC 3.1.5, 3.2, 5).

-- ---------------------------------------------------------------------------
-- 1. Two phones may scan the same new product while offline. With a unique index the
--    second phone's item, and the stock recorded against it, would be refused. Scanned
--    items get an id derived from the barcode instead, so both phones make the same row.
-- ---------------------------------------------------------------------------
drop index public.catalog_items_household_barcode;
create index catalog_items_household_barcode on public.catalog_items (household_id, barcode) where barcode is not null and deleted_at is null;

-- ---------------------------------------------------------------------------
-- 2. Model runs: receipts as well as photos, with sub-cent costs
-- ---------------------------------------------------------------------------
alter table public.vision_runs
  add column kind text not null default 'SNAPSHOT' check (kind in ('SNAPSHOT', 'RECEIPT')),
  add column created_by uuid references auth.users(id),
  add column finished_at timestamptz,
  alter column cost_estimate_cents type numeric(12, 5);
create index on public.vision_runs (household_id, created_at);

-- Monthly spending cap in US cents (SPEC 3.1.5 default USD $15). Owners can change it.
alter table public.households add column model_monthly_cap_cents int not null default 1500 check (model_monthly_cap_cents >= 0);
grant update (model_monthly_cap_cents) on public.households to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Budget guard. Called by Edge Functions with the caller's own JWT, before and
--    after a model call. The check and the log entry happen under one lock, so two
--    phones can't both take the last allowed run.
-- ---------------------------------------------------------------------------
create function public.begin_model_run(p_household uuid, p_kind text, p_model text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_tz text;
  v_cap int;
  v_day timestamptz;
  v_month timestamptz;
  v_spent numeric;
  v_id uuid;
begin
  if auth.uid() is null or not public.can_edit_household(p_household) then
    raise exception 'not allowed to edit this household' using errcode = '42501';
  end if;
  select timezone, model_monthly_cap_cents into v_tz, v_cap from public.households where id = p_household;
  perform pg_advisory_xact_lock(hashtextextended('model-runs:' || p_household::text, 0));
  v_day := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  v_month := date_trunc('month', now() at time zone v_tz) at time zone v_tz;

  if (select count(*) from public.vision_runs where household_id = p_household and created_at >= v_day) >= 30 then
    raise exception 'DAILY_LIMIT' using errcode = 'P0001';
  end if;
  -- A run that never reported back still counts, at one cent.
  select coalesce(sum(coalesce(cost_estimate_cents, 1)), 0) into v_spent
    from public.vision_runs where household_id = p_household and created_at >= v_month;
  if v_spent >= v_cap then
    raise exception 'MONTHLY_CAP' using errcode = 'P0001';
  end if;

  insert into public.vision_runs (household_id, model, kind, created_by)
  values (p_household, p_model, p_kind, auth.uid()) returning id into v_id;
  return v_id;
end $$;

create function public.finish_model_run(p_run uuid, p_input_tokens int, p_output_tokens int, p_cost_cents numeric, p_latency_ms int, p_validated boolean)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.vision_runs set
    input_tokens = p_input_tokens, output_tokens = p_output_tokens, cost_estimate_cents = greatest(p_cost_cents, 0),
    latency_ms = p_latency_ms, validated = p_validated, finished_at = now()
  where id = p_run and created_by = auth.uid() and finished_at is null;
  if not found then raise exception 'model run not found'; end if;
end $$;

revoke execute on function public.begin_model_run(uuid, text, text) from public, anon;
revoke execute on function public.finish_model_run(uuid, int, int, numeric, int, boolean) from public, anon;
grant execute on function public.begin_model_run(uuid, text, text) to authenticated;
grant execute on function public.finish_model_run(uuid, int, int, numeric, int, boolean) to authenticated;
