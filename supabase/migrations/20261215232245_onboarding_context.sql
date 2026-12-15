-- What onboarding learned from X, kept so it isn't fetched (and paid for)
-- twice: the outcome of reading the profile, and account suggestions from
-- the following list (handle, name, bio, avatar and matching interests;
-- never posts). Written by the server only; users can read their own.

alter table public.profiles
  add column x_context jsonb;

comment on column public.profiles.x_context is
  'Server-written onboarding result: {status, readAt, note, suggestions[]}.';
