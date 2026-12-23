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

drop policy if exists "Public read assignments" on public.road_assignments;
drop policy if exists "Public insert assignments" on public.road_assignments;
drop policy if exists "Public update assignments" on public.road_assignments;
drop policy if exists "Public delete assignments" on public.road_assignments;

create policy "Public read assignments"
on public.road_assignments for select
to anon, authenticated
using (true);

create policy "Public insert assignments"
on public.road_assignments for insert
to anon, authenticated
with check (true);

create policy "Public update assignments"
on public.road_assignments for update
to anon, authenticated
using (true)
with check (true);

create policy "Public delete assignments"
on public.road_assignments for delete
to anon, authenticated
using (true);

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on table public.road_assignments to anon, authenticated;

create or replace function public.claim_road(p_road_id integer, p_worker_id text, p_worker_name text)
returns public.road_assignments
language plpgsql
security definer
set search_path = public
as $$
declare
  result public.road_assignments;
begin
  insert into public.road_assignments (road_id, worker_id, worker_name)
  values (p_road_id, p_worker_id, p_worker_name)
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

grant execute on function public.claim_road(integer, text, text) to anon, authenticated;

create or replace function public.release_road(p_road_id integer, p_worker_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.road_assignments
  where road_id = p_road_id
    and worker_id = p_worker_id
    and status <> 'completed';
end;
$$;

grant execute on function public.release_road(integer, text) to anon, authenticated;

create or replace function public.reset_all_roads(p_admin_pin text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_admin_pin <> 'TakDenBruneKo' then
    raise exception 'Ugyldig administrator-PIN';
  end if;

  delete from public.road_assignments
  where true;
end;
$$;

grant execute on function public.reset_all_roads(text) to anon, authenticated;

create or replace function public.set_admin_road_status(
  p_admin_pin text,
  p_road_id integer,
  p_status text,
  p_worker_name text default 'Administrator'
)
returns public.road_assignments
language plpgsql
security definer
set search_path = public
as $$
declare
  result public.road_assignments;
begin
  if p_admin_pin <> 'TakDenBruneKo' then
    raise exception 'Ugyldig administrator-PIN';
  end if;

  if p_status = 'available' then
    delete from public.road_assignments
    where road_id = p_road_id;
    return null;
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
    coalesce(nullif(trim(p_worker_name), ''), 'Administrator'),
    p_status,
    case when p_status = 'completed' then now() else null end
  )
  on conflict (road_id) do update
  set
    worker_name = excluded.worker_name,
    worker_id = coalesce(public.road_assignments.worker_id, 'admin'),
    status = excluded.status,
    completed_at = excluded.completed_at;

  select * into result
  from public.road_assignments
  where road_id = p_road_id;
  return result;
end;
$$;

grant execute on function public.set_admin_road_status(text, integer, text, text) to anon, authenticated;
