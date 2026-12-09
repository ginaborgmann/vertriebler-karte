create or replace function public.portal_feedback_inbox(portal_token text, op text, payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
  credential employee_portal.credentials%rowtype;
  is_admin boolean;
  can_review boolean;
  report public.portal_feedback_reports%rowtype;
  item public.portal_appointments%rowtype;
  new_token text;
  label text:=btrim(coalesce(payload->>'adviser',''));
  report_id uuid;
  unmatched boolean:=coalesce(payload->>'view','')='unmatched';
  requested text:=payload->>'appointmentId';
  new_status text:=payload->>'status';
  name_key text;
  page_offset integer:=coalesce((payload->>'offset')::integer,0);
begin
  select * into credential from employee_portal.credentials c
    where c.token_hash=extensions.digest(portal_token,'sha256') and c.expires_at>now();
  if not found then return null; end if;
  is_admin:=credential.employee_id is null;
  can_review:=is_admin or exists(select 1 from public.portal_feedback_reviewers r join public.pausemanager_employees e on e.id=r.employee_id
    where e.id=credential.employee_id and e.deleted_at is null);
  if op='access' then return jsonb_build_object('canReview',can_review,'admin',is_admin); end if;
  if not can_review then return null; end if;
  if op='list' then
    return jsonb_build_object('admin',is_admin,
      'total',(select count(*) from public.portal_feedback_reports where (not unmatched and reviewed_at is null) or (unmatched and outcome='Ohne Zuordnung')),
      'reports',(select coalesce(jsonb_agg(to_jsonb(r)-'link_id' order by r.received_at desc,r.id),'[]')
        from (select * from public.portal_feedback_reports where (not unmatched and reviewed_at is null) or (unmatched and outcome='Ohne Zuordnung')
          order by received_at desc,id limit 40 offset page_offset) r),
      'links',case when is_admin then (select coalesce(jsonb_agg(jsonb_build_object('id',id,'adviser',adviser)
        order by adviser,created_at desc),'[]') from public.portal_feedback_links where revoked_at is null) else '[]'::jsonb end);
  end if;
  if op='create_link' then
    if not is_admin then return null; end if;
    if char_length(label) not between 2 and 120 then return jsonb_build_object('error','Gib den Namen des Vertrieblers ein.'); end if;
    new_token:=encode(extensions.gen_random_bytes(32),'hex');
    insert into public.portal_feedback_links(adviser,token_hash) values(label,extensions.digest(new_token,'sha256'));
    return jsonb_build_object('linkToken',new_token);
  elsif op='revoke_link' then
    if not is_admin then return null; end if;
    update public.portal_feedback_links set revoked_at=now() where id=(payload->>'id')::uuid and revoked_at is null;
    return jsonb_build_object('saved',true);
  end if;
  report_id:=(payload->>'id')::uuid;
  select r.* into report from public.portal_feedback_reports r where r.id=report_id for update;
  if report.id is null then return null; end if;
  if report.reviewed_at is not null and report.outcome is distinct from 'Ohne Zuordnung' then
    return jsonb_build_object('error','Diese Meldung wurde bereits bearbeitet.');
  end if;
  if op='suggest' then
    name_key:=btrim(regexp_replace(lower(coalesce(nullif(payload->>'search',''),report.customer)),'[^[:alnum:]]+',' ','g'));
    if char_length(name_key)<2 then return jsonb_build_object('matches','[]'::jsonb); end if;
    return jsonb_build_object('matches',(
      with candidates as (
        select a.id,a.customer,a.postal,a.adviser,a.appointment_day,a.appointment_time,a.status,a.revision,
          btrim(regexp_replace(lower(a.customer),'[^[:alnum:]]+',' ','g')) as normalized
        from public.portal_appointments a where a.appointment_day>=(now() at time zone 'Europe/Berlin')::date-interval '2 years'
      ), ranked as (
        select c.*,
          (case when c.normalized=name_key then 10 when position(name_key in c.normalized)>0 then 7
          else 4 end) +
          case when lower(c.adviser)=lower(report.adviser) then 3 else 0 end +
          case when c.postal=report.postal then 4 else 0 end +
          case when c.appointment_day=report.appointment_day then 5 else 0 end as score
        from candidates c
        where position(name_key in c.normalized)>0 or
          exists(select 1 from unnest(string_to_array(name_key,' ')) p(term) where char_length(p.term)>=3
            and position(p.term in c.normalized)>0)
      )
      select coalesce(jsonb_agg(to_jsonb(a)-'normalized' order by a.score desc,a.appointment_day desc,a.id),'[]')
      from (select * from ranked order by score desc,appointment_day desc,id limit 10) a
    ));
  elsif op='review' then
    if requested is not null then
      if coalesce(new_status,'') not in ('Abgesagt','Nicht erschienen','Verschoben')
        then return jsonb_build_object('error','Wähle ein Terminergebnis.'); end if;
      select a.* into item from public.portal_appointments a where a.id=requested for update;
      if item.id is null or item.revision is distinct from (payload->>'revision')::int then
        return jsonb_build_object('error','Der Termin wurde inzwischen geändert. Lade die Vorschläge neu.');
      end if;
      update public.portal_appointments set status=new_status,revision=revision+1 where id=requested;
    end if;
    update public.portal_feedback_reports set reviewed_at=now(),appointment_id=requested,outcome=case when requested is null then 'Ohne Zuordnung' else new_status end
      where id=report.id;
    return jsonb_build_object('saved',true);
  end if;
  return null;
exception when invalid_text_representation then
  return jsonb_build_object('error','Ungültige Eingabe.');
end;
$$;
revoke all on function public.portal_feedback_inbox(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.portal_feedback_inbox(text,text,jsonb) to service_role;
