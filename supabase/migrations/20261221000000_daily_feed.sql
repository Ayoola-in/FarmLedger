-- The kg of each feed type a farm goes through in a day, as its owner or
-- manager put it: {"Layers Mash": {"kg": 50, "since": "2026-12-21"}}.
-- "since" is the day the figure was first set, which is when the app starts
-- allowing for days with no feed logged. Everyone on the farm reads it with the
-- farm; it can only be changed through set_daily_feed.
alter table public.farms add column daily_feed jsonb not null default '{}';

-- Sets one feed type, or clears it when kg is null. One statement, so two
-- people setting different types at once both keep their change.
create function public.set_daily_feed(feed_name text, kg numeric) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  me members;
  result jsonb;
begin
  select * into me from members where user_id = auth.uid();
  if me.id is null or me.role = 'worker' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if feed_name is null or length(trim(feed_name)) not between 1 and 120 then
    raise exception 'feed type is needed' using errcode = '22023';
  end if;
  if kg is not null and not (kg > 0 and kg <= 100000) then
    raise exception 'daily feed must be more than 0 kg' using errcode = '22023';
  end if;
  update farms f set
    daily_feed = case
      when kg is null then f.daily_feed - feed_name
      else f.daily_feed || jsonb_build_object(feed_name, jsonb_build_object(
        'kg', round(kg, 2),
        'since', coalesce(f.daily_feed -> feed_name ->> 'since', to_char(now() at time zone f.time_zone, 'YYYY-MM-DD'))))
    end,
    updated_at = now()
  where f.id = me.farm_id
  returning f.daily_feed into result;
  return result;
end $$;

revoke execute on function public.set_daily_feed(text, numeric) from public, anon;
grant execute on function public.set_daily_feed(text, numeric) to authenticated;
