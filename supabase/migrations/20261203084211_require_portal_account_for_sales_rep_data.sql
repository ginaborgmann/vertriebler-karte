revoke select,insert,update,delete,truncate,references,trigger on public.vertriebler from anon, authenticated, public;
grant select,insert,update,delete on public.vertriebler to service_role;