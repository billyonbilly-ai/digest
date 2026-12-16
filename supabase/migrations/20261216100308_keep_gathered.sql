-- What a digest run gathered (cleaned and scored items, window, report),
-- kept only while the job is unfinished, so a retry after a failure
-- (Gemini down, timeout, crash) doesn't pay for X again. The app clears it
-- as soon as the job ends as ready, quiet or failed; finished digests keep
-- only the items they cite, in `sources`.
alter table public.digests add column gathered jsonb;

comment on column public.digests.gathered is
  'Server-only working data for an unfinished run. Cleared when the run ends.';

-- Readers never see it: switch from a table-wide grant to every column
-- except `gathered`.
revoke select on public.digests from authenticated;
grant select (
  id, user_id, digest_date, kind, status, attempts, locked_at,
  window_start, window_end, content, sources, error, read_at,
  created_at, finished_at
) on public.digests to authenticated;

-- Runs now happen in a Netlify background function (up to 15 minutes), so
-- a job counts as crashed after 16 minutes, matching lib/config.ts. Same
-- body as before; only the default changes.
create or replace function public.digest_work_waiting(
  p_stale_after_minutes integer default 16,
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
