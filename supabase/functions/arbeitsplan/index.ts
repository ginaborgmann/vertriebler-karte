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

Deno.serve(async request => {
  if (request.method==="OPTIONS") return new Response(null,{status:204,headers:cors});
  if (request.method!=="POST") return reply({error:"POST erforderlich."},405);
  let body;
  try {
    const raw = await request.text();
    if (raw.length>4096) return reply({error:"Anfrage zu groß."},413);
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
      const entries = [];
      const pageSize = 250;
      for(let offset=0;;offset+=pageSize) {
        const {data,error} = await shifts().select("id,employee_id,work_day,starts_at,ends_at,label,revision,pausemanager_employees(display_name,login)")
          .gte("work_day",from).lte("work_day",next.toISOString().slice(0,10))
          .order("work_day").order("starts_at").order("id").range(offset,offset+pageSize-1);
        if (error) throw error;
        for (const {pausemanager_employees:employee,...entry} of data) {
          const account = Array.isArray(employee) ? employee[0] : employee;
          entries.push({...entry,name:account?.display_name || account?.login || "Teammitglied"});
        }
        if (data.length<pageSize) break;
      }
      return reply({entries});
    }
    if (role!=="admin") return reply({error:"Nur Admins können den Arbeitsplan bearbeiten."},403);
    if (body.action==="team") {
      const accounts = [];
      const size = 250;
      for(let offset=0;;offset+=size) {
        const {data,error} = await db.from("pausemanager_employees").select("id,display_name,login").is("deleted_at",null)
          .order("display_name").order("id").range(offset,offset+size-1);
        if (error) throw error;
        accounts.push(...data.map(row=>({id:row.id,name:row.display_name || row.login})));
        if (data.length<size) break;
      }
      return reply({accounts});
    }
    if (body.action==="save") {
      const {employeeId,workDay,start,end,id,revision} = body;
      const label = typeof body.label==="string" ? body.label.trim() : "";
      const parsed = typeof workDay==="string" && day.test(workDay) && !workDay.startsWith("0000") ? new Date(workDay+"T00:00:00Z") : null;
      if (typeof employeeId!=="string" || !uuid.test(employeeId) || !parsed || !Number.isFinite(parsed.getTime()) ||
          parsed.toISOString().slice(0,10)!==workDay || typeof start!=="string" || !time.test(start) ||
          typeof end!=="string" || !time.test(end) || start===end || !label || label.length>60 ||
          (id!=null && (typeof id!=="string" || !uuid.test(id) || !Number.isInteger(revision) || revision<1))) {
        return reply({error:"Bitte prüfe Teammitglied, Datum, Schichtname und Uhrzeiten."},400);
      }
      const {data:account,error:accountError} = await db.from("pausemanager_employees").select("id").eq("id",employeeId).is("deleted_at",null).maybeSingle();
      if (accountError) throw accountError;
      if (!account) return reply({error:"Dieses Konto ist nicht aktiv."},400);
      const values = {employee_id:employeeId,work_day:workDay,starts_at:start,ends_at:end,label};
      const {data,error} = id==null ? await shifts().insert(values).select("id").single() :
        await shifts().update({...values,revision:revision+1}).eq("id",id).eq("revision",revision).select("id").maybeSingle();
      if (error?.code==="23505") return reply({error:"Für dieses Teammitglied gibt es zu diesem Start schon eine Schicht."},409);
      if (error) throw error;
      if (!data) return reply({error:"Die Schicht wurde inzwischen geändert. Lade den Monat neu und öffne die Schicht erneut."},409);
      return reply({id:data.id});
    }
    return reply({error:"Unbekannte Aktion."},400);
  } catch (error) {
    console.error("Work schedule request failed",error instanceof Error ? error.message : "backend error");
    return reply({error:"Der Arbeitsplan konnte gerade nicht geladen oder gespeichert werden."},503);
  }
});