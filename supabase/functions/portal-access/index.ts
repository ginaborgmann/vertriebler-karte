import {createClient} from "npm:@supabase/supabase-js@2.49.4";
const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const headers={"Access-Control-Allow-Origin":"https://ginaborgmann.github.io","Access-Control-Allow-Headers":"content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json","Cache-Control":"no-store"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{headers,status});
Deno.serve(async request=>{
  if(request.method==="OPTIONS")return new Response(null,{headers,status:204});
  if(request.method!=="POST")return reply({error:"POST erforderlich."},405);
  let body;
  try {const raw=await request.text();if(raw.length>150000)return reply({error:"Anfrage zu groß."},413);body=JSON.parse(raw);}
  catch{return reply({error:"Ungültige Anfrage."},400);}
  if(body?.action==="team_login" || body?.action==="feedback_submit"){
    try {
      if(body.action==="team_login"){
        if(typeof body.name!=="string" || body.name.length>120 || typeof body.password!=="string" || body.password.length>120)
          return reply({error:"Name oder Passwort stimmt nicht."},400);
        const {data,error}=await db.rpc("portal_team_login",{team_name:body.name,attempt:body.password});
        if(error)throw error;
        return reply(data,data?.error ? 401 : 200);
      }
      if(typeof body.linkToken!=="string" || !/^[a-f0-9]{64}$/.test(body.linkToken) ||
        !body.entry || typeof body.entry!=="object" || Array.isArray(body.entry))
        return reply({error:"Dieser Meldelink ist ungültig."},400);
      const {data,error}=await db.rpc("portal_feedback_submit",{link_token:body.linkToken,payload:body.entry});
      if(error)throw error;
      return data ? reply(data,data.error ? 409 : 200) : reply({error:"Dieser Meldelink ist ungültig oder deaktiviert."},404);
    } catch {return reply({error:"Die Anfrage konnte gerade nicht verarbeitet werden."},503);}
  }
  if(typeof body?.token!=="string"||! /^[a-f0-9]{64}$/.test(body.token))return reply({error:"Bitte melde dich an."},401);
  try{
    const {data:role,error:authError}=await db.rpc("academy_portal_role",{session_token:body.token});
    if(authError)throw authError;
    const {data:isShared,error:sharedError}=role==="employee" ?
      await db.rpc("portal_is_team_session",{portal_token:body.token}) : {data:false,error:null};
    if(sharedError)throw sharedError;
    if(body.action==="feedback_inbox"){
      const {operation,entry}=body;
      if(role!=="admin" && role!=="employee")return reply({error:"Melde dich für das Postfach an."},401);
      if(!["access","list","create_link","revoke_link","suggest","review","attachment"].includes(operation) ||
          !entry || typeof entry!=="object" || Array.isArray(entry) ||
          (operation==="list" && (!Number.isInteger(entry.offset ?? 0) || entry.offset<0 || entry.offset>100000)) ||
          (["revoke_link","suggest","review","attachment"].includes(operation) && (typeof entry.id!=="string" ||
            !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(entry.id))) ||
          (operation==="suggest" && entry.search!=null && (typeof entry.search!=="string" || entry.search.length>120)) ||
          (operation==="review" && entry.appointmentId!=null && (!/^[a-f0-9]{32}$/.test(entry.appointmentId) || !Number.isInteger(entry.revision)))){
        return reply({error:"Ungültige Meldungsanfrage."},400);
      }
      const {data,error}=await db.rpc("portal_feedback_inbox",{portal_token:body.token,op:operation,payload:entry});
      if(error)throw error;
      if(operation==="attachment" && typeof data?.path==="string"){
        const {data:link,error:signingError}=await db.storage.from("terminmeldungen").createSignedUrl(data.path,120);
        if(signingError)throw signingError;
        return reply({url:link.signedUrl});
      }
      return data ? reply(data,data.error ? 409 : 200) : reply({error:"Für Olgas Postfach fehlt der Zugriff."},403);
    }
    if(body.action==="appointments"){
      const {operation,entry}=body;
      if(role!=="employee" && role!=="admin")return reply({error:"Melde dich für die Terminliste an."},401);
      if(operation==="tracker_report" || operation==="tracker_visibility"){
        const changing=operation==="tracker_visibility";
        if(changing && role!=="admin")return reply({error:"Nur der Admin kann die Sichtbarkeit ändern."},403);
        if(changing && (typeof entry?.id!=="string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(entry.id) ||
            typeof entry.visible!=="boolean"))return reply({error:"Ungültige Auswahl für den Tracker."},400);
        const {data,error}=await db.rpc("portal_appointment_tracker",{
          portal_token:body.token,visibility:changing ? {id:entry.id,visible:entry.visible} : null,
        });
        if(error)throw error;
        return data ? reply(data,data.error ? 409 : 200) : reply({error:"Für diese Auswertung fehlt der Zugriff."},403);
      }
      if(!["list","save","confirm","get","status","sheet","tracker","backup_queue"].includes(operation) || !entry || typeof entry!=="object" || Array.isArray(entry) ||
        (operation==="list" && (typeof entry.month!=="string" || (entry.month!=="" && !/^20[0-9]{2}-(0[1-9]|1[0-2])-01$/.test(entry.month)) ||
          ["search","status","lead"].some(key=>entry[key]!=null && (typeof entry[key]!=="string" || entry[key].length>120)) ||
          !Number.isInteger(entry.offset ?? 0) || (entry.offset ?? 0)<0 || (entry.offset ?? 0)>100000)) ||
        (!["list","tracker","backup_queue"].includes(operation) && (typeof entry.id!=="string" || !/^[0-9a-f]{32}$/.test(entry.id))) ||
        (["sheet","status"].includes(operation) && (!Number.isInteger(entry.revision)||entry.revision<1)) ||
        (operation==="save" && (typeof entry.day!=="string" || !/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(entry.day) ||
          typeof entry.time!=="string" || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(entry.time)))) {
        return reply({error:"Ungültige Angaben für die Terminliste."},400);
      }
      if(operation==="confirm" || operation==="save" && (entry.email || entry.source!=="calendar")){
        if(typeof entry.email!=="string" || entry.email.length>400 ||
          !entry.email.split(",").every((value:string)=>/^[^\s<>,;@]+@[^\s<>,;@]+\.[^\s<>,;@]+$/.test(value.trim()))){
          return reply({error:"Gib eine gültige Kunden-E-Mail-Adresse ein."},400);
        }
      }
      if(operation==="status" && role!=="admin")return reply({error:"Nur der Admin kann Terminergebnisse prüfen."},403);
      const {data,error}=await db.rpc("portal_appointment_list",{portal_token:body.token,op:operation,arguments:entry});
      if(error)throw error;
      return data ? reply(data,data.error ? 409 : 200) : reply({error:"Für diesen Termin fehlt der Zugriff."},403);
    }
    if(body.action==="admin_check"){
      return role==="admin" ? reply({authorized:true}) : reply({error:"Die Admin-Anmeldung ist abgelaufen."},401);
    }
    if(body.action==="workforce"){
      const {operation,personId,plannerId,name,password}=body;
      const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
      if(role!=="admin" && !(role==="employee" && operation==="directory")){
        return reply({error:"Melde dich für die Mitarbeiterverwaltung als Admin an."},401);
      }
      if(!["list","directory","create","rename","link","reset_password","delete"].includes(operation) ||
         (["create","rename"].includes(operation) && (typeof name!=="string" || name.trim().length>120 || !/\S+\s+\S+/.test(name.trim()))) ||
         (["create","reset_password"].includes(operation) && (typeof password!=="string" || password.length<6 || new TextEncoder().encode(password).length>72)) ||
         (["rename","link","reset_password","delete"].includes(operation) && (typeof personId!=="string" || !uuid.test(personId))) ||
         (operation==="link" && (typeof plannerId!=="string" || !uuid.test(plannerId)))){
        return reply({error:"Prüfe Vor- und Nachnamen, Passwort oder Personenzuordnung."},400);
      }
      if(operation==="delete"){
        const {data,error}=await db.rpc("employee_portal_request",{
          request:{action:"admin_delete",token:body.token,employeeId:personId},
        });
        if(error)throw error;
        if(data?.unauthorized)return reply({error:"Bitte melde dich erneut als Admin an."},401);
        if(data?.error)return reply(data,409);
        return reply({deleted:true});
      }
      if(operation==="reset_password"){
        const {data,error}=await db.rpc("portal_reset_employee_password",{
          portal_token:body.token,person_id:personId,new_password:password,
        });
        if(error)throw error;
        return data ? reply(data,data.error ? 409 : 200) : reply({error:"Bitte melde dich erneut als Admin an."},401);
      }
      const {data,error}=await db.rpc("portal_workforce",{
        portal_token:body.token,operation,
        person_id:operation==="rename" || operation==="link" ? personId : null,
        full_name:operation==="create" || operation==="rename" ? name : null,
        new_password:operation==="create" ? password : null,
        planner_id:operation==="link" ? plannerId : null,
      });
      if(error)throw error;
      if(Array.isArray(data?.staff))data.staff=data.staff.filter((person:{name:string})=>person.name!=="Gina Portal");
      return data ? reply(data,data.error ? 409 : 200) : reply({error:"Bitte melde dich erneut an."},401);
    }
    if(body.action==="commission_admin"){
      if(role!=="admin")return reply({error:"Bitte melde dich erneut als Admin an."},401);
      const {operation,personId,month}=body;
      if(operation!=="staff" && (operation!=="preview" ||
        typeof personId!=="string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(personId) ||
        typeof month!=="string" || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month))){
        return reply({error:"Prüfe Person und Monat."},400);
      }
      const {data,error}=await db.rpc("portal_commission_admin",operation==="staff" ?
        {portal_token:body.token} : {portal_token:body.token,person_id:personId,month_start:month+"-01"});
      if(error)throw error;
      return data ? reply(data) : reply({error:"Diese Provision ist nicht verfügbar."},404);
    }
    if(body.action==="commission"){
      const {operation,name,month,calendarId,eventId,googleToken,personId}=body;
      if(role!=="employee" || (isShared && operation==="list")) return reply({error:"Melde dich mit deinem persönlichen Portal-Konto an, um deine Provision zu sehen."},401);
      if(isShared && (typeof personId!=="string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(personId)))return reply({error:"Wähle zuerst den Terminierer aus."},409);
      if(operation==="profile" && name!=null) return reply({error:"Namen werden in der Mitarbeiterverwaltung geändert."},403);
      if(!["profile","list","reserve","record"].includes(operation) ||
         (operation==="list" && (typeof month!=="string" || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month))) ||
         (operation==="reserve" && (typeof calendarId!=="string" || !calendarId.trim() || calendarId.length>400 || calendarId==="primary")) ||
         (operation==="record" && (typeof eventId!=="string" || !/^[a-f0-9]{32}$/.test(eventId) ||
           typeof googleToken!=="string" || !googleToken.trim() || googleToken.length>4096))) {
        return reply({error:"Ungültige Provisionsanfrage."},400);
      }
      async function commission(subOperation: string, values: {booking_calendar_id?:string,booking_event_id?:string,verified_booked_at?:string,month_start?:string,profile_name?:string|null} = {}) {
        const {data,error}=isShared ? await db.rpc("portal_shared_commission",{
          portal_token:body.token,op:subOperation,employee:personId,
          calendar_id:values.booking_calendar_id ?? null,event_id:values.booking_event_id ?? null,verified_at:values.verified_booked_at ?? null,
        }) : await db.rpc("portal_commission",{portal_token:body.token,operation:subOperation,...values});
        if(error)throw error;
        return data;
      }
      if(operation==="record"){
        const booking=await commission("lookup",{booking_event_id:eventId});
        if(!booking || booking.missing)return reply({error:"Dieser Termin ist deinem Portal-Konto nicht zugeordnet."},404);
        if(booking.recorded)return reply({recorded:true});
        const endpoint="https://www.googleapis.com/calendar/v3/calendars/"+encodeURIComponent(booking.calendarId)+"/events/"+eventId;
        const fields="id,status,created,extendedProperties(private)";
        let response;
        try{
          response=await fetch(endpoint+"?fields="+encodeURIComponent(fields),{
            headers:{Authorization:"Bearer "+googleToken},signal:AbortSignal.timeout(8000),
          });
        }catch{return reply({error:"Google hat die Prüfung nicht rechtzeitig beantwortet. Versuche die Erfassung erneut."},503);}
        if(response.status===401 || response.status===403) return reply({error:"Google-Kalenderzugriff erneut erlauben und die Erfassung wiederholen.",renewGoogle:true},403);
        if(response.status===404) return reply({error:"Google hat den gespeicherten Termin noch nicht bestätigt. Versuche die Erfassung erneut."},409);
        if(!response.ok) return reply({error:"Der gespeicherte Termin konnte bei Google gerade nicht geprüft werden."},503);
        const event=await response.json();
        if(event.id!==eventId || event.status==="cancelled" || !Number.isFinite(Date.parse(event.created)) ||
           event.extendedProperties?.private?.mseBookedBy!==booking.name){
          return reply({error:"Google bestätigt diesen Termin nicht als provisionsfähige Buchung."},409);
        }
        const data=await commission("record",{booking_event_id:eventId,verified_booked_at:event.created});
        return data?.recorded ? reply(data) : reply({error:"Die Buchung konnte dem Provisionsmonat nicht zugeordnet werden."},409);
      }
      if(operation==="reserve"){
        const profile=await commission("profile");
        if(!profile)return reply({error:"Deine Portal-Anmeldung ist abgelaufen."},401);
        if(!/\S+\s+\S+/.test(profile.name?.trim() ?? "")){
          return reply({error:"Für die Terminbuchung muss ein Vor- und Nachname in der Mitarbeiterverwaltung hinterlegt sein."},409);
        }
      }
      const values=operation==="list" ? {month_start:month+"-01"} :
        operation==="reserve" ? {booking_calendar_id:calendarId} : {profile_name:name?.trim() ?? null};
      const data=await commission(operation,values);
      return data ? reply(data) : reply({error:"Deine Portal-Anmeldung ist abgelaufen."},401);
    }
    if(role!=="employee")return reply({error:"Bitte melde dich mit deinem persönlichen Portal-Konto an."},401);
    if(body.action==="check")return reply({authorized:true,shared:isShared});
    if (body.action==="confirmation_signatures" || body.action==="save_confirmation_signature") {
      const signature=typeof body.signature==="string" ? body.signature.trim() : "";
      const saving=body.action==="save_confirmation_signature";
      if(saving && isShared)return reply({error:"Signaturen sind an ein persönliches Mitarbeiterkonto gebunden."},403);
      if (saving && (!signature || signature.length>1500)) return reply({error:"Gib eine Signatur mit bis zu 1500 Zeichen ein."},400);
      const {data,error}=await db.rpc("portal_confirmation_signatures",{
        portal_token:body.token,new_signature:saving ? signature : null,
      });
      if(error)throw error;
      return data ? reply(data) : reply({error:"Bitte melde dich erneut an."},401);
    }
    if (body.action==="team_scheduler_names") {
      const names=body.names ?? [];
      if(!Array.isArray(names) || names.length>100 || names.some(name=>typeof name!=="string" || !name.trim() || name.trim().length>120)) {
        return reply({error:"Gib gültige Terminierernamen ein."},400);
      }
      const {data,error}=await db.rpc("portal_team_scheduler_names",{portal_token:body.token,new_names:names});
      if(error)throw error;
      return data ? reply({names:data}) : reply({error:"Bitte melde dich erneut an."},401);
    }
    if (body.action==="pending_confirmations") {
      const {operation,id,entry,claimId}=body;
      const claimOperation=["claim","release","complete"].includes(operation);
      if (!["list","save","remove","claim","release","complete"].includes(operation) ||
          (operation!=="list" && (typeof id!=="string" || !/^[a-f0-9]{32}$/.test(id))) ||
          (claimOperation && (typeof claimId!=="string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(claimId))) ||
          (operation==="save" && (!entry || typeof entry!=="object" || Array.isArray(entry) ||
            new TextEncoder().encode(JSON.stringify(entry)).length>9000))) {
        return reply({error:"Ungültiger Bestätigungseintrag."},400);
      }
      const {data,error}=await db.rpc("portal_pending_confirmations_for_team",{
        portal_token:body.token,operation,entry_id:id ?? null,entry_data:entry ?? null,
        operation_claim:claimOperation ? claimId : null,
      });
      if(error)throw error;
      return data ? reply(data) : reply({error:"Bitte melde dich erneut an."},401);
    }
    const table=db.from("vertriebler");
    if(body.action==="people"){
      const rows=[];
      for(let offset=0;;offset+=500){
        const {data,error}=await db.from("vertriebler").select("id,name,plz,lat,lon").order("name").order("id").range(offset,offset+499);
        if(error)throw error;
        rows.push(...data);
        if(data.length<500)return reply({data:rows});
      }
    }
    if(body.action==="insert"){
      if(!Array.isArray(body.rows)||!body.rows.length||body.rows.length>1000||body.rows.some((p: any)=>!p||typeof p.name!=="string"||!p.name.trim()||p.name.length>240||typeof p.plz!=="string"||!/^\d{5}$/.test(p.plz)||!Number.isFinite(p.lat)||Math.abs(p.lat)>90||!Number.isFinite(p.lon)||Math.abs(p.lon)>180))return reply({error:"Ungültige Vertrieblerdaten."},400);
      const {error}=await table.insert(body.rows.map(({name,plz,lat,lon}: any)=>({name,plz,lat,lon})));
      if(error)throw error;
      return reply({saved:true});
    }
    if(body.action==="delete"){
      if(!Number.isSafeInteger(body.id)||body.id<1)return reply({error:"Ungültiger Eintrag."},400);
      const {error}=await table.delete().eq("id",body.id);
      if(error)throw error;
      return reply({deleted:true});
    }
    return reply({error:"Unbekannte Aktion."},400);
  }catch(error){console.error("Portal request failed",error instanceof Error?error.message:"backend error");return reply({error:"Das Portal ist gerade nicht erreichbar."},503);}
});