create table public.portal_pending_confirmations (
  employee_id uuid not null references public.pausemanager_employees(id),
  booking_id text not null check (booking_id ~ '^[a-f0-9]{32}$'),
  data jsonb not null check (jsonb_typeof(data)='object' and octet_length(data::text)<=10000),
  created_at timestamptz not null default now(),
  primary key (employee_id,booking_id)
);
alter table public.portal_pending_confirmations enable row level security;
revoke all on public.portal_pending_confirmations from public, anon, authenticated;
grant select,insert,update,delete on public.portal_pending_confirmations to service_role;
create function public.portal_pending_confirmations_for_account(
  portal_token text, operation text, entry_id text default null, entry_data jsonb default null
) returns jsonb language plpgsql security invoker set search_path=''
as $$
declare person uuid;
begin
  select e.id into person from employee_portal.credentials c
  join public.pausemanager_employees e on e.id=c.employee_id and e.deleted_at is null
  where c.token_hash=extensions.digest(portal_token,'sha256') and c.expires_at>now();
  if person is null then return null; end if;
  if operation='save' then
    insert into public.portal_pending_confirmations(employee_id,booking_id,data) values(person,entry_id,entry_data)
    on conflict(employee_id,booking_id) do update set data=excluded.data;
  elsif operation='remove' then
    delete from public.portal_pending_confirmations where employee_id=person and booking_id=entry_id;
  elsif operation<>'list' then
    raise exception 'Unsupported operation';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',p.booking_id,'data',p.data) order by p.created_at desc),'[]'::jsonb)
          from public.portal_pending_confirmations p where p.employee_id=person);
end;
$$;
revoke all on function public.portal_pending_confirmations_for_account(text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.portal_pending_confirmations_for_account(text,text,text,jsonb) to service_role;
