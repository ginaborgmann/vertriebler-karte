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
  if(typeof body?.token!=="string"||! /^[a-f0-9]{64}$/.test(body.token))return reply({error:"Bitte melde dich an."},401);
  try{
    const {data:role,error:authError}=await db.rpc("academy_portal_role",{session_token:body.token});
    if(authError)throw authError;
    if(role!=="employee")return reply({error:"Bitte melde dich mit deinem persönlichen Portal-Konto an."},401);
    if(body.action==="check")return reply({authorized:true});
    if (body.action==="confirmation_signatures" || body.action==="save_confirmation_signature") {
      const signature=typeof body.signature==="string" ? body.signature.trim() : "";
      const saving=body.action==="save_confirmation_signature";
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