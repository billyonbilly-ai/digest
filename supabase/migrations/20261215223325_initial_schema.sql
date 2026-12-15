-- Digest: initial schema.
--
-- Raw posts are never stored. Only items a digest cites are kept, inside
-- that digest's `sources` snapshot.
--
-- Access model: every table has RLS. Users read and edit only their own
-- profile, interests and accounts, and only read their own digests and
-- usage. Digest and usage writes are server-only (secret key), except
-- marking a digest as read. Column-level grants keep server-owned columns
-- (next_run_at, onboarded_at, digest status...) out of users' reach.

-- ---------------------------------------------------------------------------
-- Profiles
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  x_handle text check (x_handle ~ '^[A-Za-z0-9_]{1,15}$'),
  timezone text not null default 'Africa/Lagos',
  digest_time time not null default '20:00'
    check (date_part('second', digest_time) = 0),
  next_run_at timestamptz,
  -- Which onboarding screen to resume on (1 to 4), so closing the app
  -- mid-way loses nothing.
  onboarding_step smallint not null default 1
    check (onboarding_step between 1 and 4),
  onboarded_at timestamptz,
  created_at timestamptz not null default now()
);

-- Dispatch looks for onboarded users whose next run is due.
create index profiles_next_run_at_idx
  on public.profiles (next_run_at)
  where onboarded_at is not null;

-- Reject time zones Postgres doesn't know, so next-run maths never fails
-- later in a cron job.
create function public.check_timezone()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
    select 1 from pg_catalog.pg_timezone_names where name = new.timezone
  ) then
    raise exception 'Unknown time zone: %', new.timezone
      using errcode = 'invalid_parameter_value';
  end if;
  return new;
end;
$$;

create trigger profiles_check_timezone
  before insert or update of timezone on public.profiles
  for each row execute function public.check_timezone();

-- Every new auth user gets a profile with the default schedule.
create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Interests
-- ---------------------------------------------------------------------------

create table public.interests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  label text not null check (char_length(btrim(label)) between 1 and 40),
  search_query text not null
    check (char_length(btrim(search_query)) between 1 and 200),
  weight smallint not null default 3 check (weight between 1 and 5),
  origin text not null check (origin in ('inferred', 'manual')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- "Afrobeats" and "afrobeats" are the same bubble.
create unique index interests_user_label_key
  on public.interests (user_id, lower(label));

-- ---------------------------------------------------------------------------
-- Followed accounts
-- ---------------------------------------------------------------------------

create table public.followed_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- Stored lowercase without "@"; X handles are case-insensitive.
  handle text not null check (handle ~ '^[a-z0-9_]{1,15}$'),
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  unique (user_id, handle)
);

-- Hard limit of 30 accounts per user (mirrors config.x.maxAccounts).
-- Enforced here too, because the account list drives X spending.
create function public.limit_followed_accounts()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('followed_accounts:' || new.user_id::text)
  );
  if (
    select count(*) from public.followed_accounts where user_id = new.user_id
  ) >= 30 then
    raise exception 'You can follow at most 30 accounts.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger followed_accounts_limit
  before insert on public.followed_accounts
  for each row execute function public.limit_followed_accounts();

-- ---------------------------------------------------------------------------
-- Digests
-- ---------------------------------------------------------------------------

create table public.digests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- The date in the user's time zone. One digest per day.
  digest_date date not null,
  -- 'manual' when written through "Write it now"; it then is that day's digest.
  kind text not null default 'scheduled' check (kind in ('scheduled', 'manual')),
  status text not null default 'pending'
    check (status in ('pending', 'running', 'ready', 'quiet', 'failed')),
  attempts smallint not null default 0 check (attempts between 0 and 3),
  locked_at timestamptz,
  window_start timestamptz,
  window_end timestamptz,
  content jsonb,
  sources jsonb,
  error text,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  -- When the run ended (ready, quiet or failed), to report how long it took.
  finished_at timestamptz,
  unique (user_id, digest_date),
  check (window_start is null or window_end is null or window_end > window_start)
);

-- Claiming and recovering jobs only looks at unfinished rows.
create index digests_open_jobs_idx
  on public.digests (status, locked_at)
  where status in ('pending', 'running');

-- ---------------------------------------------------------------------------
-- API usage
-- ---------------------------------------------------------------------------

create table public.api_usage (
  -- The date in the user's time zone, matching digest_date.
  usage_date date not null,
  user_id uuid not null references public.profiles (id) on delete cascade,
  provider text not null
    check (provider in ('twitterapi', 'gemini_writer', 'gemini_light')),
  -- Onboarding and daily digests have separate caps.
  purpose text not null check (purpose in ('digest', 'onboarding')),
  -- twitterapi: credits (100,000 = $1). Gemini: requests.
  units integer not null default 0 check (units >= 0),
  calls integer not null default 0 check (calls >= 0),
  primary key (usage_date, user_id, provider, purpose)
);

create index api_usage_user_date_idx on public.api_usage (user_id, usage_date);

-- ---------------------------------------------------------------------------
-- Privileges and row level security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.interests enable row level security;
alter table public.followed_accounts enable row level security;
alter table public.digests enable row level security;
alter table public.api_usage enable row level security;

-- Start from nothing, then grant exactly what the app needs.
revoke all on
  public.profiles, public.interests, public.followed_accounts,
  public.digests, public.api_usage
from anon, authenticated;

grant all on
  public.profiles, public.interests, public.followed_accounts,
  public.digests, public.api_usage
to service_role;

-- Trigger functions are never called directly.
revoke execute on function
  public.check_timezone(), public.handle_new_user(),
  public.limit_followed_accounts()
from public, anon, authenticated;

-- profiles: read own; edit only the user-owned columns.
grant select on public.profiles to authenticated;
grant update (x_handle, timezone, digest_time, onboarding_step)
  on public.profiles to authenticated;

create policy "Read own profile" on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);

create policy "Update own profile" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- interests: full control over own rows.
grant select, insert, update, delete on public.interests to authenticated;

create policy "Read own interests" on public.interests
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Add own interests" on public.interests
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Update own interests" on public.interests
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Delete own interests" on public.interests
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- followed_accounts: full control over own rows.
grant select, insert, update, delete on public.followed_accounts to authenticated;

create policy "Read own accounts" on public.followed_accounts
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Add own accounts" on public.followed_accounts
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Update own accounts" on public.followed_accounts
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Delete own accounts" on public.followed_accounts
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- digests: read own; the only user write is marking one as read.
grant select on public.digests to authenticated;
grant update (read_at) on public.digests to authenticated;

create policy "Read own digests" on public.digests
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Mark own digests read" on public.digests
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- api_usage: read own; writes are server-only.
grant select on public.api_usage to authenticated;

create policy "Read own usage" on public.api_usage
  for select to authenticated
  using ((select auth.uid()) = user_id);
