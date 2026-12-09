import {createClient} from "npm:@supabase/supabase-js@2.49.4";
const database=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const headers={"Access-Control-Allow-Origin":"https://ginaborgmann.github.io","Access-Control-Allow-Headers":"content-type",
  "Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json","Cache-Control":"no-store"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{headers,status});
const maxFile=5*1024*1024;
const maxBody=maxFile+64*1024;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
async function boundedForm(request:Request) {
  const type=request.headers.get("content-type") ?? "";
  if(!type.startsWith("multipart/form-data;") || !request.body)throw Error("Ungültiges Meldeformular.");
  const parts:Uint8Array<ArrayBuffer>[]=[];
  const reader=request.body.getReader();
  let total=0;
  try {
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>maxBody){await reader.cancel();throw Error("Screenshots dürfen höchstens 5 MB groß sein.");}
      parts.push(new Uint8Array(value));
    }
  } finally {reader.releaseLock();}
  return new Response(new Blob(parts),{headers:{"Content-Type":type}}).formData();
}
async function screenshotType(file:File) {
  if(file.size>maxFile)throw Error("Screenshots dürfen höchstens 5 MB groß sein.");
  const bytes=new Uint8Array(await file.slice(0,16).arrayBuffer());
  const text=new TextDecoder().decode(bytes);
  if([137,80,78,71,13,10,26,10].every((value,index)=>bytes[index]===value))return {type:"image/png",ending:"png"};
  if(bytes[0]===255 && bytes[1]===216 && bytes[2]===255)return {type:"image/jpeg",ending:"jpg"};
  if(text.startsWith("RIFF") && String.fromCharCode(...bytes.slice(8,12))==="WEBP")return {type:"image/webp",ending:"webp"};
  throw Error("Wähle einen Screenshot als PNG, JPG oder WebP aus.");
}
Deno.serve(async request=>{
  if(request.method==="OPTIONS")return new Response(null,{status:204,headers});
  if(request.method!=="POST")return reply({error:"POST erforderlich."},405);
  let form;
  try {form=await boundedForm(request);}
  catch(error) {return reply({error:error instanceof Error ? error.message : "Ungültiges Meldeformular."},400);}
  const value=(key:string)=>String(form.get(key) || "").trim();
  const id=value("id"),linkToken=value("linkToken");
  const reporter=value("reporter"),customer=value("customer"),reason=value("reason"),postal=value("postal"),day=value("day"),note=value("note");
  if(!uuid.test(id) || !/^[a-f0-9]{64}$/.test(linkToken))return reply({error:"Dieser Meldelink ist ungültig."},400);
  if(reporter.length<2 || reporter.length>120 || customer.length<2 || customer.length>120 ||
     !["Abgesagt","Nicht erschienen","Verschoben","Sonstiges"].includes(reason) ||
     (postal && !/^[0-9]{5}$/.test(postal)) || (day && !/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(day)) ||
     note.length>1000 || (reason==="Sonstiges" && !note))return reply({error:"Prüfe die Namen, den Grund und die optionalen Angaben."},400);
  let uploaded="";
  try {
    const {data:target,error:targetError}=await database.rpc("portal_feedback_upload_target",{link_token:linkToken,submission_id:id});
    if(targetError)throw targetError;
    if(!target)return reply({error:"Dieser Meldelink ist ungültig oder deaktiviert."},404);
    if(target.submitted)return reply({submitted:true});
    if(target.limited)return reply({error:"Das Tageslimit für diesen Meldelink ist erreicht."},429);
    const file=form.get("screenshot");
    let screenshotPath="";
    if(file instanceof File && file.size){
      let format;
      try{format=await screenshotType(file);}
      catch(error){return reply({error:error instanceof Error ? error.message : "Ungültiger Screenshot."},400);}
      screenshotPath=target.linkId+"/"+id+"."+format.ending;
      const {error}=await database.storage.from("terminmeldungen").upload(screenshotPath,file,{contentType:format.type,upsert:false});
      if(error && !["409","Duplicate","ResourceAlreadyExists"].includes(String(error.statusCode ?? "")) &&
        !/already exists/i.test(error.message))throw error;
      if(!error)uploaded=screenshotPath;
    }
    const {data,error}=await database.rpc("portal_feedback_submit",{
      link_token:linkToken,payload:{id,reporter,customer,reason,postal,day,note,screenshotPath},
    });
    if(error)throw error;
    if (!data?.submitted && uploaded) await database.storage.from("terminmeldungen").remove([uploaded]);
    return data ? reply(data,data.error ? 409 : 200) : reply({error:"Dieser Meldelink ist ungültig oder deaktiviert."},404);
  } catch {
    return reply({error:"Die Meldung konnte gerade nicht gespeichert werden. Versuche es erneut."},503);
  }
});
