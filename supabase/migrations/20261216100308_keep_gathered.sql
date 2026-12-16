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
