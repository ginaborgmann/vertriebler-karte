import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const cors = {
  "Access-Control-Allow-Origin":"https://ginaborgmann.github.io",
  "Access-Control-Allow-Headers":"content-type",
  "Access-Control-Allow-Methods":"POST, OPTIONS",
  "Cache-Control":"no-store",
  "Content-Type":"application/json",
};
const db = createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const time = /^([01]\d|2[0-3]):[0-5]\d$/;
const day = /^\d{4}-\d{2}-\d{2}$/;
const reply = (data:unknown,status=200) => new Response(JSON.stringify(data),{status,headers:cors});
const shifts = () => db.from("portal_work_shifts");
const people = () => db.from("portal_planning_people");
const personColors = () => db.from("portal_person_colors");
async function fetchPersonColors() {
  const result = new Map<string,string>();
  const limit = 500;
  for(let offset=0;;offset+=limit) {
    const {data,error} = await personColors().select("person_source,person_id,color").order("person_source").order("person_id").range(offset,offset+limit-1);
    if (error) throw error;
    for (const row of data) result.set(row.person_source+":"+row.person_id,row.color);
    if (data.length<limit) return result;
  }
}

function readDay(value: unknown) {
  if (typeof value!=="string" || !day.test(value) || value.startsWith("0000")) return null;
  const parsed = new Date(value+"T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10)===value ? parsed : null;
}

Deno.serve(async request => {
  if (request.method==="OPTIONS") return new Response(null,{status:204,headers:cors});
  if (request.method!=="POST") return reply({error:"POST erforderlich."},405);
  let body;
  try {
    const raw = await request.text();
    if (raw.length>8192) return reply({error:"Anfrage zu groß."},413);
    body = JSON.parse(raw);
  } catch { return reply({error:"Ungültige Anfrage."},400); }
  if (typeof body?.token!=="string" || !/^[a-f0-9]{64}$/.test(body.token)) return reply({error:"Bitte melde dich an."},401);
  try {
    const {data:role,error:roleError} = await db.rpc("academy_portal_role",{session_token:body.token});
    if (roleError) throw roleError;
    if (role!=="admin" && role!=="employee") return reply({error:"Die Anmeldung ist abgelaufen."},401);
    if (body.action==="list") {
      if (typeof body.month!=="string" || !monthPattern.test(body.month) || body.month.startsWith("0000")) return reply({error:"Ungültiger Monat."},400);
      const from = body.month+"-01";
      const next = new Date(from+"T00:00:00Z");
      next.setUTCMonth(next.getUTCMonth()+1,0);
      const colors = await fetchPersonColors();
      const entries = [];
      const pageSize = 250;
      for(let offset=0;;offset+=pageSize) {
        const {data,error} = await shifts().select("id,employee_id,planner_employee_id,work_day,starts_at,ends_at,actual_start,actual_end,label,kind,revision,pausemanager_employees(display_name,login),portal_planning_people(name)")
          .gte("work_day",from).lte("work_day",next.toISOString().slice(0,10))
          .order("work_day").order("starts_at").order("id").range(offset,offset+pageSize-1);
        if (error) throw error;
        for (const {pausemanager_employees:employee,portal_planning_people:planner,...entry} of data) {
          const account = Array.isArray(employee) ? employee[0] : employee;
          const person = Array.isArray(planner) ? planner[0] : planner;
          const name = person?.name || account?.display_name || account?.login || "Teammitglied";
          const key = entry.planner_employee_id ? "planner:"+entry.planner_employee_id : "account:"+entry.employee_id;
          const color = colors.get(key) ?? null;
          if (role==="admin") entries.push({...entry,name,color});
          else entries.push({
            name,color,work_day:entry.work_day,starts_at:entry.starts_at,ends_at:entry.ends_at,
            kind:entry.kind==="sick" ? "absence" : entry.kind,
            label:entry.kind==="sick" ? "Abwesend" : entry.label,
          });
        }
        if (data.length<pageSize) break;
      }
      return reply(role==="admin" ? {entries,colors:Object.fromEntries(colors)} : {entries});
    }
    if (role!=="admin") return reply({error:"Nur Admins können den Arbeitsplan bearbeiten."},403);
    if (body.action==="team") {
      const accounts = [];
      const size = 250;
      for(let offset=0;;offset+=size) {
        const {data,error} = await db.from("pausemanager_employees").select("id,display_name,login").is("deleted_at",null).neq("login","mse-shared-team")
          .order("display_name").order("id").range(offset,offset+size-1);
        if (error) throw error;
        accounts.push(...data.map(row=>({id:row.id,source:"account",name:row.display_name || row.login})));
        if (data.length<size) break;
      }
      const {data:links,error:linkError} = await db.from("portal_planner_account_links").select("planner_employee_id");
      if (linkError) throw linkError;
      const linked = new Set(links.map(row=>row.planner_employee_id));
      for(let offset=0;;offset+=size) {
        const {data,error} = await people().select("id,name").order("name").order("id").range(offset,offset+size-1);
        if (error) throw error;
        accounts.push(...data.filter(row=>!linked.has(row.id)).map(row=>({...row,source:"planner"})));
        if (data.length<size) break;
      }
      accounts.sort((a,b)=>a.name.localeCompare(b.name,"de"));
      const colors = await fetchPersonColors();
      return reply({accounts:accounts.map(person=>({...person,color:colors.get(person.source+":"+person.id) ?? null}))});
    }
    if (body.action==="set_person_color") {
      const {id,source,color} = body;
      if (typeof id!=="string" || !uuid.test(id) || !["account","planner"].includes(source) ||
          typeof color!=="string" || !/^#[0-9a-f]{6}$/.test(color)) {
        return reply({error:"Wähle ein Teammitglied und eine gültige Farbe."},400);
      }
      const personQuery = source==="planner" ? people().select("id").eq("id",id) :
        db.from("pausemanager_employees").select("id").eq("id",id).is("deleted_at",null);
      const {data:person,error:personError} = await personQuery.maybeSingle();
      if (personError) throw personError;
      if (!person) return reply({error:"Diese Person ist für den Arbeitsplan nicht verfügbar."},404);
      const {error} = await personColors().upsert({person_id:id,person_source:source,color},{onConflict:"person_source,person_id"});
      if (error) throw error;
      return reply({color});
    }
    if (body.action==="move_shift") {
      const {id,revision,destination,targetId,targetRevision} = body;
      if (typeof id!=="string" || !uuid.test(id) || !Number.isInteger(revision) || revision<1 || !readDay(destination) ||
          (targetId!=null && (typeof targetId!=="string" || !uuid.test(targetId) || targetId===id ||
          !Number.isInteger(targetRevision) || targetRevision<1))) {
        return reply({error:"Ungültiges Ziel für die Schicht."},400);
      }
      const {data,error} = await db.rpc("portal_move_work_shift",{
        shift_id:id,shift_revision:revision,destination,target_shift_id:targetId ?? null,target_revision:targetRevision ?? null,
      });
      if (error) throw error;
      return reply(data,data.error ? 409 : 200);
    }
    if (body.action==="copy_week") {
      const from = readDay(body.from), to = readDay(body.to);
      const {personId,source} = body;
      if (!from || !to || from.getUTCDay()!==1 || to.getUTCDay()!==1 || body.from===body.to ||
          (personId!=null && (typeof personId!=="string" || !uuid.test(personId) || !["account","planner"].includes(source)))) {
        return reply({error:"Wähle zwei verschiedene Wochen."},400);
      }
      const {data,error} = await db.rpc("portal_copy_work_week",{
        source_monday:body.from,target_monday:body.to,person_id:personId ?? null,person_source:personId ? source : null,
        replace_planned:body.replacePlanned===true,
      });
      if (error) throw error;
      return reply(data);
    }
    if (body.action==="copy_selected" || body.action==="delete_selected") {
      const {entries,targetMonday} = body;
      const copying = body.action==="copy_selected";
      const target = copying ? readDay(targetMonday) : null;
      if (!Array.isArray(entries) || entries.length<1 || entries.length>100 ||
          entries.some(entry=>typeof entry?.id!=="string" || !uuid.test(entry.id) ||
            !Number.isInteger(entry.revision) || entry.revision<1 || entry.revision>2147483647) ||
          new Set(entries.map(entry=>entry.id)).size!==entries.length || (copying && target?.getUTCDay()!==1)) {
        return reply({error:"Prüfe die markierten Einträge und die Zielwoche."},400);
      }
      const {data,error} = await db.rpc("portal_change_selected_work_entries",{
        selected_entries:entries.map(({id,revision})=>({id,revision})),
        target_monday:copying ? targetMonday : null,
      });
      if (error) throw error;
      return reply(data,data.error ? 409 : 200);
    }
    if (body.action==="delete_entry") {
      const {id,revision} = body;
      if (typeof id!=="string" || !uuid.test(id) || !Number.isInteger(revision) || revision<1) {
        return reply({error:"Ungültiger Eintrag."},400);
      }
      const {data,error} = await shifts().delete().eq("id",id).eq("revision",revision).select("id").maybeSingle();
      if (error) throw error;
      if (!data) return reply({error:"Der Eintrag wurde inzwischen geändert oder gelöscht. Lade den Monat neu."},409);
      return reply({deleted:true});
    }
    if (body.action==="create_person") {
      const name = typeof body.name==="string" ? body.name.trim().replace(/\s+/g," ") : "";
      if (!name || name.length>120) return reply({error:"Bitte gib einen Namen mit bis zu 120 Zeichen ein."},400);
      const {data,error} = await people().insert({name}).select("id,name").single();
      if (error?.code==="23505") return reply({error:"Dieser Name ist im Arbeitsplan bereits vorhanden."},409);
      if (error) throw error;
      return reply({person:{...data,source:"planner"}});
    }
    if (body.action==="save" || body.action==="save_series") {
      const series = body.action==="save_series";
      const {employeeId,workDay,start,end,id,revision} = body;
      const source = body.source ?? "account";
      const kind = body.kind ?? "shift";
      const absence = kind==="sick" || kind==="vacation";
      const label = absence ? (kind==="sick" ? "Krank" : "Urlaub") : typeof body.label==="string" ? body.label.trim() : "";
      const hasActual = Object.hasOwn(body,"actualStart") || Object.hasOwn(body,"actualEnd");
      const actualStart = body.actualStart ?? "";
      const actualEnd = body.actualEnd ?? "";
      if (hasActual && !absence && !series && (typeof actualStart!=="string" || typeof actualEnd!=="string" ||
          (actualStart!=="" && !time.test(actualStart)) ||
          (actualEnd!=="" && (!actualStart || !time.test(actualEnd) || actualStart===actualEnd)))) {
        return reply({error:"Prüfe die tatsächlichen Zeiten. Gib vor dem tatsächlichen Ende einen Arbeitsbeginn ein."},400);
      }
      const parsed = readDay(workDay);
      const until = body.lastDay ? readDay(body.lastDay) : parsed;
      const range = parsed && until ? (until.getTime()-parsed.getTime())/86400000 : -1;
      if (typeof employeeId!=="string" || !uuid.test(employeeId) || !["account","planner"].includes(source) ||
          range<0 || range>365 || (range>0 && (!absence && !series || id!=null)) ||
          (series && (kind!=="shift" || id!=null || !body.lastDay || !Array.isArray(body.weekdays) ||
            !body.weekdays.length || body.weekdays.length>7 || body.weekdays.some((n:unknown)=>typeof n!=="number" || !Number.isInteger(n) || n<1 || n>7))) ||
          (!absence && (kind!=="shift" || typeof start!=="string" || !time.test(start) ||
          typeof end!=="string" || !time.test(end) || start===end || !label || label.length>60)) ||
          (id!=null && (typeof id!=="string" || !uuid.test(id) || !Number.isInteger(revision) || revision<1))) {
        return reply({error:"Bitte prüfe Teammitglied, Datum und die Angaben zum Eintrag."},400);
      }
      const accountQuery = source==="planner" ? people().select("id").eq("id",employeeId) :
        db.from("pausemanager_employees").select("id").eq("id",employeeId).is("deleted_at",null);
      const {data:account,error:accountError} = await accountQuery.maybeSingle();
      if (accountError) throw accountError;
      if (!account) return reply({error:"Diese Person ist für den Arbeitsplan nicht verfügbar."},400);
      if (series) {
        const {data,error} = await db.rpc("portal_add_shift_series",{
          person_id:employeeId,person_source:source,first_day:workDay,last_day:body.lastDay,
          weekdays:body.weekdays,begins:start,finishes:end,shift_label:label,
        });
        if (error) throw error;
        return reply(data);
      }
      const values = {
        employee_id:source==="account" ? employeeId : null,
        planner_employee_id:source==="planner" ? employeeId : null,
        work_day:workDay,starts_at:absence ? null : start,ends_at:absence ? null : end,label,kind,
        ...(absence || hasActual ? {actual_start:absence ? null : actualStart || null,actual_end:absence ? null : actualEnd || null} : {}),
      };
      if (id!=null) {
        const {data,error} = await shifts().update({...values,revision:revision+1}).eq("id",id).eq("revision",revision).select("id").maybeSingle();
        if (error?.code==="23505") return reply({error:"Für diese Person gibt es bereits einen entsprechenden Eintrag."},409);
        if (error) throw error;
        if (!data) return reply({error:"Der Eintrag wurde inzwischen geändert. Lade den Monat neu und öffne ihn erneut."},409);
        return reply({id:data.id,count:1});
      }
      const rows = Array.from({length:range+1},(_,index)=>({
        ...values,work_day:new Date(parsed!.getTime()+index*86400000).toISOString().slice(0,10),
      }));
      const {data,error} = await shifts().insert(rows).select("id");
      if (error?.code==="23505") return reply({error:"Für diese Person gibt es bereits einen entsprechenden Eintrag. Der Zeitraum wurde nicht gespeichert."},409);
      if (error) throw error;
      return reply({id:data[0].id,count:data.length});
    }
    return reply({error:"Unbekannte Aktion."},400);
  } catch (error) {
    console.error("Work schedule request failed",error instanceof Error ? error.message : "backend error");
    return reply({error:"Der Arbeitsplan konnte gerade nicht geladen oder gespeichert werden."},503);
  }
});