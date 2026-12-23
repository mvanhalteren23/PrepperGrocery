-- Phase 2 (SPEC 3.4.0): what the build-pace engine and onboarding need to remember.
--
-- create_household() makes a profile with defaults, so "has a row" doesn't mean the
-- household has answered the setup questions: onboarded_on records that.
-- OVER_TIME bundles need how often they come and when the last one was added, shared
-- by both phones so a bundle is never added twice.
alter table public.emergency_profiles
  add column onboarded_on date,
  add column bundle_interval_days int not null default 7 check (bundle_interval_days in (7, 14)),
  add column last_bundle_on date;
