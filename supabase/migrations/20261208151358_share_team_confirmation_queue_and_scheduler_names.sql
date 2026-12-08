alter table public.portal_pending_confirmations
  add column closed_at timestamptz,
  add column claim_id uuid,
  add column claim_until timestamptz;
create unique index portal_pending_confirmations_team_booking_key
  on public.portal_pending_confirmations(booking_id);

create table public.portal_scheduler_names (
  name text not null check (char_length(btrim(name)) between 1 and 120),
  name_key text generated always as (lower(btrim(name))) stored primary key
);
alter table public.portal_scheduler_names enable row level security;
revoke all on public.portal_scheduler_names from public, anon, authenticated;
grant select,insert on public.portal_scheduler_names to service_role;

create function public.portal_team_scheduler_names(portal_token text, new_names jsonb)
returns jsonb language plpgsql security invoker set search_path=''
as $$
begin
  if public.academy_portal_role(portal_token) is distinct from 'employee' then return null; end if;
  insert into public.portal_scheduler_names(name)
    select btrim(value) from jsonb_array_elements_text(new_names)
    where char_length(btrim(value)) between 1 and 120
    on conflict(name_key) do nothing;
  return (select coalesce(jsonb_agg(name order by name_key),'[]'::jsonb) from public.portal_scheduler_names);
end;
$$;
revoke all on function public.portal_team_scheduler_names(text,jsonb) from public, anon, authenticated;
grant execute on function public.portal_team_scheduler_names(text,jsonb) to service_role;

create function public.portal_pending_confirmations_for_team(
  portal_token text, operation text, entry_id text default null,
  entry_data jsonb default null, operation_claim uuid default null
) returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
  person uuid;
  outcome text := 'ok';
  affected integer;
begin
  select e.id into person from employee_portal.credentials c
  join public.pausemanager_employees e on e.id=c.employee_id and e.deleted_at is null
  where c.token_hash=extensions.digest(portal_token,'sha256') and c.expires_at>now();
  if person is null then return null; end if;

  if operation='save' then
    insert into public.portal_pending_confirmations(employee_id,booking_id,data) values(person,entry_id,entry_data)
      on conflict(booking_id) do nothing;
  elsif operation='claim' then
    update public.portal_pending_confirmations set claim_id=operation_claim, claim_until=now()+interval '2 minutes'
      where booking_id=entry_id and closed_at is null
        and (claim_id=operation_claim or claim_until is null or claim_until<=now());
    get diagnostics affected=row_count;
    if affected=0 then
      outcome := case when exists(select 1 from public.portal_pending_confirmations where booking_id=entry_id)
                      then 'unavailable' else 'missing' end;
    end if;
  elsif operation='release' then
    update public.portal_pending_confirmations set claim_id=null, claim_until=null
      where booking_id=entry_id and closed_at is null and claim_id=operation_claim;
  elsif operation in ('remove','complete') then
    update public.portal_pending_confirmations set closed_at=now(), data='{}'::jsonb, claim_id=null, claim_until=null
      where booking_id=entry_id and closed_at is null and (
        (operation='complete' and claim_id=operation_claim)
        or (operation='remove' and (claim_until is null or claim_until<=now()))
      );
    get diagnostics affected=row_count;
    if affected=0 and exists(select 1 from public.portal_pending_confirmations where booking_id=entry_id and closed_at is null) then
      outcome := 'unavailable';
    end if;
  elsif operation<>'list' then
    raise exception 'Unsupported operation';
  end if;
  return jsonb_build_object('outcome',outcome,'entries',(
    select coalesce(jsonb_agg(jsonb_build_object('id',p.booking_id,'data',p.data)
      order by p.created_at desc,p.booking_id),'[]'::jsonb)
    from public.portal_pending_confirmations p where p.closed_at is null));
end;
$$;
revoke all on function public.portal_pending_confirmations_for_team(text,text,text,jsonb,uuid) from public, anon, authenticated;
grant execute on function public.portal_pending_confirmations_for_team(text,text,text,jsonb,uuid) to service_role;
