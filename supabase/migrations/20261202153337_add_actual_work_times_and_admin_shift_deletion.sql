alter table public.portal_work_shifts
  add column actual_start time,
  add column actual_end time,
  add constraint portal_work_shifts_actual_times check (
    (kind='shift' or (actual_start is null and actual_end is null))
    and (actual_end is null or (actual_start is not null and actual_start<>actual_end))
  );
grant delete on public.portal_work_shifts to service_role;