-- The digest pipeline's database side:
--   claim_digest()          takes one pending job atomically (the app calls it)
--   digest_work_waiting()   is there anything to do? (cron checks before calling out)
--   private.call_dispatch() POSTs to the app's dispatch route, every 5 minutes
-- The route's URL and CRON_SECRET live in Vault (see SETUP.md). Until both
-- secrets exist the cron job does nothing.

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- ---------------------------------------------------------------------------
-- Claiming jobs
-- ---------------------------------------------------------------------------

-- Returns at most one digest, now 'running' with attempts + 1 and locked_at
-- set. Jobs stuck in 'running' past p_stale_after_minutes (their run
-- crashed or timed out) go back to 'pending', or to 'failed' once they have
-- used p_max_attempts. Concurrent callers never get the same job.
-- p_digest_id limits the claim to one job (scripts use it so a test run
-- never picks up someone else's digest).
create or replace function public.claim_digest(
  p_stale_after_minutes integer,
  p_max_attempts integer,
  p_digest_id uuid default null
)
returns setof public.digests
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_stale timestamptz := now() - make_interval(mins => p_stale_after_minutes);
begin
  update public.digests
     set status = 'failed',
         locked_at = null,
         error = 'Stopped before finishing ' || attempts || ' times.',
         finished_at = now()
   where status = 'running' and locked_at < v_stale and attempts >= p_max_attempts;

  update public.digests
     set status = 'pending', locked_at = null
   where status = 'running' and locked_at < v_stale;

  return query
  update public.digests d
     set status = 'running', attempts = d.attempts + 1, locked_at = now()
   where d.id = (
     select id from public.digests
      where status = 'pending' and attempts < p_max_attempts
        and (p_digest_id is null or id = p_digest_id)
      order by created_at
      limit 1
      for update skip locked
   )
  returning d.*;
end;
$$;

-- Due people, waiting jobs or crashed jobs. Defaults match lib/config.ts.
create or replace function public.digest_work_waiting(
  p_stale_after_minutes integer default 10,
  p_max_attempts integer default 3
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
           select 1 from public.profiles
            where onboarded_at is not null and next_run_at <= now()
         )
      or exists (
           select 1 from public.digests
            where status = 'pending' and attempts < p_max_attempts
         )
      or exists (
           select 1 from public.digests
            where status = 'running'
              and locked_at < now() - make_interval(mins => p_stale_after_minutes)
         );
$$;

revoke execute on function public.claim_digest(integer, integer, uuid) from public, anon, authenticated;
revoke execute on function public.digest_work_waiting(integer, integer) from public, anon, authenticated;
grant execute on function public.claim_digest(integer, integer, uuid) to service_role;
grant execute on function public.digest_work_waiting(integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- The cron job
-- ---------------------------------------------------------------------------

-- Not exposed through the API: the private schema isn't in PostgREST's list.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.call_dispatch()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  -- Most ticks end here, without any network call.
  if not public.digest_work_waiting() then
    return;
  end if;

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'digest_dispatch_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'digest_cron_secret';
  if v_url is null or v_secret is null then
    return;
  end if;

  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  );
end;
$$;

revoke execute on function private.call_dispatch() from public, anon, authenticated, service_role;

-- Every 5 minutes, off the round minutes (2, 7, 12 … 57).
select cron.schedule('digest-dispatch', '2-59/5 * * * *', 'select private.call_dispatch()');
