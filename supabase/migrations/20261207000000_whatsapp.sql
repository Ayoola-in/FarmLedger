-- Daily logging over WhatsApp. The farmer always sends the first message
-- (to link their number, and to start each log), so every reply falls inside
-- WhatsApp's free customer-service window.
--
-- The webhook runs with the service role. Everything it may do is in the
-- functions below, which only the service role can call, and records are saved
-- as the linked person, so the same rules apply as in the app.

create table public.whatsapp_links (
  member_id uuid primary key references public.members (id) on delete cascade,
  farm_id uuid not null references public.farms (id) on delete cascade,
  -- Digits only, with country code, as WhatsApp reports it (2348012345678).
  phone text unique,
  -- Only a hash of the one-time link code is kept.
  code_hash text,
  code_expires_at timestamptz,
  linked_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.whatsapp_links enable row level security;
-- Supabase grants everything on new tables by default; start from nothing.
revoke all on public.whatsapp_links from anon, authenticated;
-- People see only their own link, so a phone number isn't shown to the rest of the farm.
create policy own_link on public.whatsapp_links for select to authenticated
  using (member_id = (select id from public.members where user_id = auth.uid()));
grant select (member_id, phone, linked_at, code_expires_at) on public.whatsapp_links to authenticated;

-- Where each phone is in its conversation. Server-only.
create table public.whatsapp_sessions (
  phone text primary key,
  state jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.whatsapp_sessions enable row level security;

-- WhatsApp may deliver a message more than once. Server-only.
create table public.whatsapp_messages (
  id text primary key,
  received_at timestamptz not null default now()
);
alter table public.whatsapp_messages enable row level security;

revoke all on public.whatsapp_sessions, public.whatsapp_messages from anon, authenticated;

-- ---------------------------------------------------------------- for the app

/** Starts linking: returns a 6-digit code to send from WhatsApp within 15 minutes. */
create function public.create_whatsapp_code() returns text
language plpgsql security definer set search_path = public as $$
declare
  me members;
  -- From gen_random_uuid, which is cryptographically random, unlike random().
  code text := lpad(((('x' || substr(md5(gen_random_uuid()::text), 1, 8))::bit(32)::bigint % 1000000))::text, 6, '0');
begin
  select * into me from members where user_id = auth.uid();
  if me.id is null then raise exception 'sign in first' using errcode = '42501'; end if;
  insert into whatsapp_links (member_id, farm_id, code_hash, code_expires_at)
  values (me.id, me.farm_id, encode(sha256(convert_to(code, 'UTF8')), 'hex'), now() + interval '15 minutes')
  on conflict (member_id) do update
    set code_hash = excluded.code_hash, code_expires_at = excluded.code_expires_at;
  return code;
end $$;

create function public.unlink_whatsapp() returns void
language plpgsql security definer set search_path = public as $$
declare
  old_phone text;
begin
  delete from whatsapp_links
  where member_id = (select id from members where user_id = auth.uid())
  returning phone into old_phone;
  if old_phone is not null then delete from whatsapp_sessions where phone = old_phone; end if;
end $$;

-- ---------------------------------------------------------------- for the webhook

/** True the first time a message ID is seen. */
create function public.whatsapp_first_seen(message_id text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  is_new boolean;
begin
  insert into whatsapp_messages (id) values (message_id) on conflict do nothing;
  is_new := found;
  delete from whatsapp_messages where received_at < now() - interval '7 days';
  return is_new;
end $$;

/** Links the sending phone to whoever asked for this code. Returns the farm name, or null. */
create function public.whatsapp_link_phone(link_code text, from_phone text) returns text
language plpgsql security definer set search_path = public as $$
declare
  link whatsapp_links;
begin
  select * into link from whatsapp_links
  where code_hash = encode(sha256(convert_to(link_code, 'UTF8')), 'hex') and code_expires_at > now()
  for update;
  if link.member_id is null then return null; end if;
  -- A phone belongs to one person: linking it here unlinks it anywhere else.
  update whatsapp_links set phone = null, linked_at = null where phone = from_phone and member_id <> link.member_id;
  delete from whatsapp_sessions where phone = from_phone;
  update whatsapp_links set phone = from_phone, linked_at = now(), code_hash = null, code_expires_at = null
  where member_id = link.member_id;
  return (select name from farms where id = link.farm_id);
end $$;

/** Everything a conversation needs about the person and their farm, or null if the phone isn't linked. */
create function public.whatsapp_context(from_phone text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'memberId', m.id,
    'name', m.display_name,
    'role', m.role,
    'farm', jsonb_build_object('id', f.id, 'name', f.name, 'crateSize', f.crate_size),
    'today', (now() at time zone f.time_zone)::date,
    'flocks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', fl.id,
        'name', fl.name,
        -- The feed this flock ate most recently, so the farmer isn't asked every day.
        'feedType', (select u.feed_type from feed_usage u where u.flock_id = fl.id and u.deleted_at is null order by u.date desc, u.created_at desc limit 1),
        'eggsToday', (select coalesce(sum(e.collected), 0) from egg_logs e where e.flock_id = fl.id and e.deleted_at is null and e.date = (now() at time zone f.time_zone)::date)
      ) order by fl.acquired_on, fl.name)
      from flocks fl where fl.farm_id = f.id and fl.status = 'active' and fl.deleted_at is null
    ), '[]'::jsonb),
    'feedTypes', coalesce((
      select jsonb_agg(t order by t) from (
        select feed_type as t from feed_purchases where farm_id = f.id and deleted_at is null
        union select feed_type from feed_usage where farm_id = f.id and deleted_at is null
      ) types
    ), '[]'::jsonb)
  )
  from whatsapp_links l
  join members m on m.id = l.member_id
  join farms f on f.id = m.farm_id
  where l.phone = from_phone
$$;

/**
 * Saves one day's records as the linked person. Each entry is
 * { kind: 'eggs' | 'deaths' | 'feed', id, flockId, date, ... }. IDs come from
 * the webhook, so a retried save can't create duplicates.
 */
create function public.whatsapp_save(from_phone text, entries jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare
  me members;
  e jsonb;
  saved int := 0;
begin
  select m.* into me from whatsapp_links l join members m on m.id = l.member_id where l.phone = from_phone;
  if me.id is null then raise exception 'this phone is not linked' using errcode = '42501'; end if;
  -- Save as the person, so their name is on the record and the worker
  -- 24-hour editing rule treats it like one made in the app.
  perform set_config('request.jwt.claim.sub', me.user_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', me.user_id, 'role', 'authenticated')::text, true);

  for e in select * from jsonb_array_elements(entries) loop
    if not exists (
      select 1 from flocks where id = (e->>'flockId')::uuid and farm_id = me.farm_id
        and status = 'active' and deleted_at is null
    ) then
      raise exception 'flock not found on this farm' using errcode = '42501';
    end if;
    case e->>'kind'
      when 'eggs' then
        insert into egg_logs (id, farm_id, date, flock_id, collected, broken)
        values ((e->>'id')::uuid, me.farm_id, (e->>'date')::date, (e->>'flockId')::uuid, (e->>'collected')::int, coalesce((e->>'broken')::int, 0))
        on conflict (id) do nothing;
      when 'deaths' then
        insert into mortality_logs (id, farm_id, date, flock_id, quantity)
        values ((e->>'id')::uuid, me.farm_id, (e->>'date')::date, (e->>'flockId')::uuid, (e->>'quantity')::int)
        on conflict (id) do nothing;
      when 'feed' then
        insert into feed_usage (id, farm_id, date, flock_id, feed_type, quantity_kg)
        values ((e->>'id')::uuid, me.farm_id, (e->>'date')::date, (e->>'flockId')::uuid, e->>'feedType', (e->>'kg')::numeric)
        on conflict (id) do nothing;
      else
        raise exception 'unknown entry kind' using errcode = '22023';
    end case;
    if found then saved := saved + 1; end if;
  end loop;
  return saved;
end $$;

create function public.whatsapp_get_session(from_phone text) returns jsonb
language sql stable security definer set search_path = public as $$
  -- A conversation left for 30 minutes starts over.
  select state from whatsapp_sessions where phone = from_phone and updated_at > now() - interval '30 minutes'
$$;

create function public.whatsapp_put_session(from_phone text, new_state jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if new_state is null then
    delete from whatsapp_sessions where phone = from_phone;
  else
    insert into whatsapp_sessions (phone, state) values (from_phone, new_state)
    on conflict (phone) do update set state = excluded.state, updated_at = now();
  end if;
end $$;

do $$
declare
  fn text;
begin
  foreach fn in array array['create_whatsapp_code()', 'unlink_whatsapp()'] loop
    execute format('revoke execute on function public.%s from public, anon', fn);
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
  foreach fn in array array[
    'whatsapp_first_seen(text)', 'whatsapp_link_phone(text, text)', 'whatsapp_context(text)',
    'whatsapp_save(text, jsonb)', 'whatsapp_get_session(text)', 'whatsapp_put_session(text, jsonb)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', fn);
    execute format('grant execute on function public.%s to service_role', fn);
  end loop;
end $$;
