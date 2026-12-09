alter table public.portal_feedback_links add column generic boolean not null default false,
  add column share_code text check(share_code is null or share_code ~ '^[0-9a-f]{64}$');
create unique index portal_feedback_one_generic_link on public.portal_feedback_links(generic)
  where generic and revoked_at is null;
alter table public.portal_feedback_reports add column screenshot_path text;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values('terminmeldungen','terminmeldungen',false,5242880,array['image/png','image/jpeg','image/webp'])
  on conflict(id) do nothing;

create function public.portal_feedback_upload_target(link_token text, submission_id uuid)
returns jsonb language sql stable security invoker set search_path=''
as $$
  select jsonb_build_object('linkId',l.id,
    'submitted',exists(select 1 from public.portal_feedback_reports r where r.link_id=l.id and r.id=submission_id),
    'limited',(select count(*) from public.portal_feedback_reports r
      where r.link_id=l.id and r.received_at>now()-interval '1 day')>=(case when l.generic then 160 else 80 end))
  from public.portal_feedback_links l
  where l.token_hash=extensions.digest(link_token,'sha256') and l.revoked_at is null
$$;
revoke all on function public.portal_feedback_upload_target(text,uuid) from public,anon,authenticated;
grant execute on function public.portal_feedback_upload_target(text,uuid) to service_role;

create or replace function public.portal_feedback_submit(link_token text, payload jsonb)
returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
  link public.portal_feedback_links%rowtype;
  reporter text:=btrim(coalesce(payload->>'reporter',''));
  photo text:=nullif(payload->>'screenshotPath','');
  who text:=btrim(coalesce(payload->>'customer',''));
  postal text:=btrim(coalesce(payload->>'postal',''));
  reason text:=payload->>'reason';
  note text:=btrim(coalesce(payload->>'note',''));
  requested uuid:=(payload->>'id')::uuid;
begin
  if coalesce(link_token,'') !~ '^[a-f0-9]{64}$' or requested is null then return null; end if;
  select l.* into link from public.portal_feedback_links l where l.token_hash=extensions.digest(link_token,'sha256')
    and l.revoked_at is null for update;
  if link.id is null then return null; end if;
  if exists(select 1 from public.portal_feedback_reports r where r.id=requested and r.link_id=link.id) then
    return jsonb_build_object('submitted',true);
  end if;
  if (link.generic and char_length(reporter) not between 2 and 120) or char_length(who) not between 2 and 120 or coalesce(reason,'') not in ('Abgesagt','Nicht erschienen','Verschoben','Sonstiges')
    or (postal<>'' and postal !~ '^[0-9]{5}$') or char_length(note)>1000 then
    return jsonb_build_object('error','Prüfe bitte Kundenname, PLZ, Grund und Notiz.');
  end if;
  if (select count(*) from public.portal_feedback_reports r where r.link_id=link.id and r.received_at>now()-interval '1 day')>=(case when link.generic then 160 else 80 end) then
    return jsonb_build_object('error','Für diesen Link ist das Tageslimit erreicht.');
  end if;
  if photo is not null and (
    photo !~ ('^'||link.id::text||'/'||requested::text||'[.](png|jpg|webp)$')
    or not exists(select 1 from storage.objects o where o.bucket_id='terminmeldungen' and o.name=photo)
  ) then return jsonb_build_object('error','Der Screenshot konnte der Meldung nicht zugeordnet werden.'); end if;
  insert into public.portal_feedback_reports(id,link_id,adviser,customer,postal,appointment_day,reason,note,screenshot_path)
    values(requested,link.id,case when link.generic then reporter else link.adviser end,who,
      postal,nullif(payload->>'day','')::date,reason,note,photo)
    on conflict(id) do nothing;
  if not found then return null; end if;
  return jsonb_build_object('submitted',true);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
  return jsonb_build_object('error','Prüfe die eingegebenen Angaben.');
end;
$$;
revoke all on function public.portal_feedback_submit(text,jsonb) from public,anon,authenticated;
grant execute on function public.portal_feedback_submit(text,jsonb) to service_role;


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
  selected_view text:=coalesce(payload->>'view','open');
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
      'total',(select count(*) from public.portal_feedback_reports where (selected_view='open' and reviewed_at is null) or (selected_view='unmatched' and outcome='Ohne Zuordnung') or (selected_view='reviewed' and appointment_id is not null)),
      'reports',(select coalesce(jsonb_agg((to_jsonb(r)-'link_id'-'screenshot_path') || jsonb_build_object('hasScreenshot',r.screenshot_path is not null) order by r.received_at desc,r.id),'[]')
        from (select * from public.portal_feedback_reports where (selected_view='open' and reviewed_at is null) or (selected_view='unmatched' and outcome='Ohne Zuordnung') or (selected_view='reviewed' and appointment_id is not null)
          order by received_at desc,id limit 40 offset page_offset) r),
      'links',case when is_admin then (select coalesce(jsonb_agg(jsonb_build_object('id',id,'adviser',adviser,'generic',generic,'shareCode',share_code)
        order by adviser,created_at desc),'[]') from public.portal_feedback_links where revoked_at is null) else '[]'::jsonb end);
  end if;
  if op='create_link' then
    if not is_admin then return null; end if;
    if payload->>'generic'='true' then
      perform pg_advisory_xact_lock(1854463,9225);
      select share_code into new_token from public.portal_feedback_links where generic and revoked_at is null;
      if new_token is null then
        new_token:=encode(extensions.gen_random_bytes(32),'hex');
        insert into public.portal_feedback_links(adviser,token_hash,generic,share_code)
          values('Allgemeiner Vertriebslink',extensions.digest(new_token,'sha256'),true,new_token);
      end if;
      return jsonb_build_object('linkToken',new_token);
    end if;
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
  if op='attachment' then
    return case when report.screenshot_path is null then jsonb_build_object('error','Für diese Meldung gibt es keinen Screenshot.') else jsonb_build_object('path',report.screenshot_path) end;
  end if;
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
