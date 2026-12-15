-- Hard caps on metered API calls.
--
-- Before every metered call the server reserves the call's worst-case cost.
-- The reservation succeeds only if the day's total stays within the cap, and
-- the row lock makes concurrent reservations safe. After the call (even a
-- failed one) the server settles the reservation to the actual cost.
-- Server-only: callable by service_role, not by signed-in users.

create function public.reserve_usage(
  p_user_id uuid,
  p_usage_date date,
  p_provider text,
  p_purpose text,
  p_units integer,
  p_cap integer
)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  if p_units < 0 or p_cap < 0 then
    raise exception 'Units and cap must not be negative'
      using errcode = 'invalid_parameter_value';
  end if;

  insert into public.api_usage (usage_date, user_id, provider, purpose)
  values (p_usage_date, p_user_id, p_provider, p_purpose)
  on conflict do nothing;

  update public.api_usage
     set units = units + p_units
   where usage_date = p_usage_date
     and user_id = p_user_id
     and provider = p_provider
     and purpose = p_purpose
     and units + p_units <= p_cap;

  return found;
end;
$$;

-- Replaces a reservation with the actual cost and counts the call.
create function public.settle_usage(
  p_user_id uuid,
  p_usage_date date,
  p_provider text,
  p_purpose text,
  p_reserved integer,
  p_actual integer,
  p_calls integer default 1
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_reserved < 0 or p_actual < 0 or p_calls < 0 then
    raise exception 'Usage values must not be negative'
      using errcode = 'invalid_parameter_value';
  end if;

  insert into public.api_usage (usage_date, user_id, provider, purpose)
  values (p_usage_date, p_user_id, p_provider, p_purpose)
  on conflict do nothing;

  update public.api_usage
     set units = greatest(0, units - p_reserved + p_actual),
         calls = calls + p_calls
   where usage_date = p_usage_date
     and user_id = p_user_id
     and provider = p_provider
     and purpose = p_purpose;
end;
$$;

revoke execute on function
  public.reserve_usage(uuid, date, text, text, integer, integer),
  public.settle_usage(uuid, date, text, text, integer, integer, integer)
from public, anon, authenticated;

grant execute on function
  public.reserve_usage(uuid, date, text, text, integer, integer),
  public.settle_usage(uuid, date, text, text, integer, integer, integer)
to service_role;
