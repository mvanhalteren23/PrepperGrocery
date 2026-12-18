-- Test helpers (run as superuser before the tests).
drop schema if exists test cascade;
create schema test;
grant usage on schema test to authenticated, anon;

create function test.assert(ok boolean, msg text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'ASSERTION FAILED: %', msg; end if;
  raise notice 'ok - %', msg;
end $$;

-- Runs a statement as the current role and passes only if it raises an error.
create function test.expect_error(stmt text, msg text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    raise notice 'ok - % (refused: %)', msg, sqlerrm;
    return;
  end;
  raise exception 'ASSERTION FAILED: % (statement succeeded: %)', msg, stmt;
end $$;

-- Counts rows a statement returns, as the current role.
create function test.count(stmt text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute format('select count(*) from (%s) s', stmt) into n;
  return n;
end $$;

grant execute on all functions in schema test to authenticated, anon;

-- Runs a data-modifying statement as the current role and returns how many rows it changed.
create function test.rows_affected(stmt text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute stmt;
  get diagnostics n = row_count;
  return n;
end $$;
grant execute on function test.rows_affected(text) to authenticated, anon;
