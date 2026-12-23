-- Juletræsturen database.
-- The browser never touches the table directly: every read and write goes
-- through the security definer functions below, which check worker_id or the
-- admin PIN. The admin PIN lives in private.admin_settings and is NOT in this
-- file. Set it once in the SQL editor (see README).

create table if not exists public.road_assignments (
  road_id integer primary key,
  worker_id text not null,
  worker_name text not null,
  status text not null default 'claimed' check (status in ('claimed', 'completed')),
  claimed_at timestamptz not null default now(),
  completed_at timestamptz,
  last_lat double precision,
  last_lng double precision,
  last_seen_at timestamptz
);

alter table public.road_assignments enable row level security;

-- No policies and no grants: anon/authenticated cannot read or write the
-- table directly (that would expose worker_id and let anyone edit any row).
drop policy if exists "Public read assignments" on public.road_assignments;
drop policy if exists "Public insert assignments" on public.road_assignments;
drop policy if exists "Public update assignments" on public.road_assignments;
drop policy if exists "Public delete assignments" on public.road_assignments;
revoke all on table public.road_assignments from anon, authenticated;

-- Admin PIN, stored outside the public API schema.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.admin_settings (
  id boolean primary key default true check (id),
  pin text not null check (length(pin) >= 8)
);
revoke all on table private.admin_settings from public, anon, authenticated;

-- Shared password every helper types to use the app (see README).
alter table private.admin_settings add column if not exists user_password text;

create or replace function private.is_admin(p_pin text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_pin is not null
    and exists (select 1 from private.admin_settings where pin = p_pin);
$$;
revoke all on function private.is_admin(text) from public, anon, authenticated;

create or replace function private.assert_admin(p_pin text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if not private.is_admin(p_pin) then
    raise exception 'Ugyldig administrator-PIN';
  end if;
end;
$$;
revoke all on function private.assert_admin(text) from public, anon, authenticated;

create or replace function private.assert_worker(p_worker_id text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  -- Worker ids are random UUIDs made by the browser. 'admin' is reserved for
  -- rows the administrator sets, so nobody can act on those as a worker.
  if p_worker_id is null or length(p_worker_id) < 20 or p_worker_id = 'admin' then
    raise exception 'Ugyldig bruger';
  end if;
end;
$$;
revoke all on function private.assert_worker(text) from public, anon, authenticated;

create or replace function private.assert_user(p_password text)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_password is null or not exists (
    select 1 from private.admin_settings where user_password = p_password
  ) then
    raise exception 'Forkert adgangskode';
  end if;
end;
$$;
revoke all on function private.assert_user(text) from public, anon, authenticated;

-- Worker functions -----------------------------------------------------------
-- Every worker function takes p_password. The versions without it are dropped
-- so they cannot be used to get around the password.
drop function if exists public.list_assignments(text);
drop function if exists public.claim_road(integer, text, text);
drop function if exists public.complete_road(integer, text, double precision, double precision);
drop function if exists public.update_position(text, double precision, double precision);
drop function if exists public.release_road(integer, text);

create or replace function public.verify_user_password(p_password text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_password is not null and exists (
    select 1 from private.admin_settings where user_password = p_password
  );
$$;

grant execute on function public.verify_user_password(text) to anon, authenticated;

create or replace function public.list_assignments(p_password text, p_worker_id text)
returns table (
  road_id integer,
  worker_name text,
  status text,
  claimed_at timestamptz,
  completed_at timestamptz,
  is_mine boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform private.assert_user(p_password);
  return query
    select a.road_id, a.worker_name, a.status, a.claimed_at, a.completed_at,
           coalesce(a.worker_id = p_worker_id and p_worker_id <> 'admin', false)
    from public.road_assignments a;
end;
$$;

grant execute on function public.list_assignments(text, text) to anon, authenticated;

create or replace function public.claim_road(p_password text, p_road_id integer, p_worker_id text, p_worker_name text)
returns public.road_assignments
language plpgsql
security definer
set search_path = public
as $$
declare
  result public.road_assignments;
begin
  perform private.assert_user(p_password);
  perform private.assert_worker(p_worker_id);

  insert into public.road_assignments (road_id, worker_id, worker_name)
  values (p_road_id, p_worker_id, left(coalesce(nullif(trim(p_worker_name), ''), 'Navnløs hjælper'), 60))
  on conflict (road_id) do nothing;

  select * into result
  from public.road_assignments
  where road_id = p_road_id;

  if result is null or result.worker_id <> p_worker_id then
    raise exception 'Ruten er allerede valgt';
  end if;
  return result;
end;
$$;

grant execute on function public.claim_road(text, integer, text, text) to anon, authenticated;

create or replace function public.complete_road(
  p_password text,
  p_road_id integer,
  p_worker_id text,
  p_lat double precision default null,
  p_lng double precision default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.assert_user(p_password);
  perform private.assert_worker(p_worker_id);

  update public.road_assignments
  set status = 'completed',
      completed_at = now(),
      last_lat = coalesce(p_lat, last_lat),
      last_lng = coalesce(p_lng, last_lng),
      last_seen_at = case when p_lat is null then last_seen_at else now() end
  where road_id = p_road_id
    and worker_id = p_worker_id;

  if not found then
    raise exception 'Ruten er ikke længere din';
  end if;
end;
$$;

grant execute on function public.complete_road(text, integer, text, double precision, double precision) to anon, authenticated;

create or replace function public.update_position(
  p_password text,
  p_worker_id text,
  p_lat double precision,
  p_lng double precision
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.assert_user(p_password);
  perform private.assert_worker(p_worker_id);

  update public.road_assignments
  set last_lat = p_lat,
      last_lng = p_lng,
      last_seen_at = now()
  where worker_id = p_worker_id
    and status = 'claimed';
end;
$$;

grant execute on function public.update_position(text, text, double precision, double precision) to anon, authenticated;

create or replace function public.release_road(p_password text, p_road_id integer, p_worker_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.assert_user(p_password);
  perform private.assert_worker(p_worker_id);

  delete from public.road_assignments
  where road_id = p_road_id
    and worker_id = p_worker_id
    and status <> 'completed';
end;
$$;

grant execute on function public.release_road(text, integer, text) to anon, authenticated;

-- Chat -----------------------------------------------------------------------
-- Same rule as above: no direct table access, only through the functions.
create table if not exists public.chat_messages (
  id bigint generated always as identity primary key,
  worker_id text not null,
  worker_name text not null,
  body text not null check (length(body) between 1 and 500),
  created_at timestamptz not null default now()
);

alter table public.chat_messages enable row level security;
revoke all on table public.chat_messages from anon, authenticated;

-- The newest 100 messages after p_after_id, oldest first.
create or replace function public.list_messages(
  p_password text,
  p_worker_id text,
  p_after_id bigint default 0
)
returns table (
  id bigint,
  worker_name text,
  body text,
  created_at timestamptz,
  is_mine boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform private.assert_user(p_password);
  return query
    select r.id, r.worker_name, r.body, r.created_at,
           coalesce(r.worker_id = p_worker_id, false)
    from (
      select m.*
      from public.chat_messages m
      where m.id > coalesce(p_after_id, 0)
      order by m.id desc
      limit 100
    ) r
    order by r.id;
end;
$$;

grant execute on function public.list_messages(text, text, bigint) to anon, authenticated;

create or replace function public.send_message(
  p_password text,
  p_worker_id text,
  p_worker_name text,
  p_body text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.assert_user(p_password);
  perform private.assert_worker(p_worker_id);

  if nullif(trim(p_body), '') is null then
    raise exception 'Beskeden er tom';
  end if;
  -- Only admin_send_message may use this name, so helpers can trust it.
  if lower(trim(p_worker_name)) in ('admin', 'administrator') then
    raise exception 'Navnet er reserveret til arrangøren';
  end if;

  insert into public.chat_messages (worker_id, worker_name, body)
  values (
    p_worker_id,
    left(coalesce(nullif(trim(p_worker_name), ''), 'Navnløs hjælper'), 60),
    left(trim(p_body), 500)
  );
end;
$$;

grant execute on function public.send_message(text, text, text, text) to anon, authenticated;

-- Admin functions ------------------------------------------------------------

create or replace function public.verify_admin_pin(p_admin_pin text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select private.is_admin(p_admin_pin);
$$;

grant execute on function public.verify_admin_pin(text) to anon, authenticated;

create or replace function public.admin_list_assignments(p_admin_pin text)
returns table (
  road_id integer,
  worker_name text,
  status text,
  claimed_at timestamptz,
  completed_at timestamptz,
  last_lat double precision,
  last_lng double precision,
  last_seen_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform private.assert_admin(p_admin_pin);
  return query
    select a.road_id, a.worker_name, a.status, a.claimed_at, a.completed_at,
           a.last_lat, a.last_lng, a.last_seen_at
    from public.road_assignments a;
end;
$$;

grant execute on function public.admin_list_assignments(text) to anon, authenticated;

create or replace function public.reset_all_roads(p_admin_pin text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.assert_admin(p_admin_pin);

  delete from public.road_assignments
  where true;
end;
$$;

grant execute on function public.reset_all_roads(text) to anon, authenticated;

create or replace function public.admin_list_messages(
  p_admin_pin text,
  p_after_id bigint default 0
)
returns table (
  id bigint,
  worker_name text,
  body text,
  created_at timestamptz,
  is_mine boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform private.assert_admin(p_admin_pin);
  return query
    select r.id, r.worker_name, r.body, r.created_at, r.worker_id = 'admin'
    from (
      select m.*
      from public.chat_messages m
      where m.id > coalesce(p_after_id, 0)
      order by m.id desc
      limit 100
    ) r
    order by r.id;
end;
$$;

grant execute on function public.admin_list_messages(text, bigint) to anon, authenticated;

create or replace function public.admin_send_message(p_admin_pin text, p_body text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.assert_admin(p_admin_pin);

  if nullif(trim(p_body), '') is null then
    raise exception 'Beskeden er tom';
  end if;

  insert into public.chat_messages (worker_id, worker_name, body)
  values ('admin', 'Admin', left(trim(p_body), 500));
end;
$$;

grant execute on function public.admin_send_message(text, text) to anon, authenticated;

-- Keeps the id sequence running: phones use the ids to spot new messages.
create or replace function public.reset_chat(p_admin_pin text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.assert_admin(p_admin_pin);

  delete from public.chat_messages
  where true;
end;
$$;

grant execute on function public.reset_chat(text) to anon, authenticated;

-- The return type changed from road_assignments to void, which
-- "create or replace" cannot do, so drop the old version first.
drop function if exists public.set_admin_road_status(text, integer, text, text);

create or replace function public.set_admin_road_status(
  p_admin_pin text,
  p_road_id integer,
  p_status text,
  p_worker_name text default 'Administrator'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform private.assert_admin(p_admin_pin);

  if p_status = 'available' then
    delete from public.road_assignments
    where road_id = p_road_id;
    return;
  elsif p_status not in ('claimed', 'completed') then
    raise exception 'Ugyldig rute-status';
  end if;

  insert into public.road_assignments (
    road_id,
    worker_id,
    worker_name,
    status,
    completed_at
  )
  values (
    p_road_id,
    'admin',
    left(coalesce(nullif(trim(p_worker_name), ''), 'Administrator'), 60),
    p_status,
    case when p_status = 'completed' then now() else null end
  )
  on conflict (road_id) do update
  set
    worker_name = excluded.worker_name,
    status = excluded.status,
    completed_at = excluded.completed_at;
end;
$$;

grant execute on function public.set_admin_road_status(text, integer, text, text) to anon, authenticated;

-- Make the API see the new functions immediately.
notify pgrst, 'reload schema';
