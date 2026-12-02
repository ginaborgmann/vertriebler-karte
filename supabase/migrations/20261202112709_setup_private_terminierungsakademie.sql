insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('terminierungsakademie','terminierungsakademie',false,52428800,array['video/mp4','video/webm']);

create function public.academy_portal_role(session_token text)
returns text language sql stable security invoker set search_path = ''
as $$
  select case when c.employee_id is null then 'admin' else 'employee' end
  from employee_portal.credentials c
  where c.token_hash=extensions.digest(session_token,'sha256')
    and c.expires_at>now()
    and (c.employee_id is null or exists (
      select 1 from public.pausemanager_employees e
      where e.id=c.employee_id and e.deleted_at is null
    ));
$$;
revoke all on function public.academy_portal_role(text) from public, anon, authenticated;
grant usage on schema employee_portal to service_role;
grant select on employee_portal.credentials to service_role;
grant execute on function public.academy_portal_role(text) to service_role;