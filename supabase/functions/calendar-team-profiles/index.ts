const website = "https://ginaborgmann.github.io";
const clientId = "444244182229-vq6lu1e5jl5fcnr1u0fh53q0an7p1kp4.apps.googleusercontent.com";
const headers = {"Access-Control-Allow-Origin":website,"Access-Control-Allow-Headers":"authorization, content-type",
  "Access-Control-Allow-Methods":"GET, PUT, OPTIONS","Cache-Control":"no-store","Vary":"Origin","Content-Type":"application/json"};
const result = (value,status=200) => new Response(JSON.stringify(value),{status,headers});
const cached = new Map();
const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))),
  byte=>byte.toString(16).padStart(2,"0")).join("");
const normalize = value => String(value ?? "").split("@")[0].normalize("NFD").replace(/[\u0300-\u036f]/g,"")
  .toLowerCase().replace(/[^a-z0-9]/g,"");
async function googleIdentity(token) {
  const tokenHash = await hash(token);
  const known = cached.get(tokenHash);
  if (known && known.expires>Date.now()) return known.email;
  const [info, user] = await Promise.all([
    fetch("https://oauth2.googleapis.com/tokeninfo?access_token="+encodeURIComponent(token),{signal:AbortSignal.timeout(8000)}),
    fetch("https://www.googleapis.com/oauth2/v3/userinfo",{headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(8000)})
  ]);
  if (!info.ok || !user.ok) return null;
  const client = await info.json(), identity = await user.json();
  const scopes = new Set(String(client.scope ?? "").split(/\s+/));
  const audience = client.azp ?? client.aud ?? client.issued_to ?? client.audience;
  const email = String(identity.email ?? "").toLowerCase();
  const remaining = Number(client.expires_in);
  if (audience!==clientId || !Number.isFinite(remaining) || remaining<=0 ||
    !scopes.has("https://www.googleapis.com/auth/calendar.readonly") || identity.email_verified!==true ||
    !email.endsWith("@mysolarexpress.de") || (client.sub && client.sub!==identity.sub)) return null;
  if (cached.size>=100) cached.delete(cached.keys().next().value);
  cached.set(tokenHash,{email,expires:Date.now()+Math.min(45000,remaining*1000)});
  return email;
}
function validated(value) {
  if (!value || typeof value!=="object") return null;
  const strings = ["name","postal","phone","start","end","windowEnd","satStart","satEnd","note"];
  if (strings.some(key=>typeof value[key]!=="string")) return null;
  if (value.salutation!==undefined && !["","Herr","Frau"].includes(value.salutation)) return null;
  const salutation:string|undefined=value.salutation;
  if (value.email!==undefined && (typeof value.email!=="string" || value.email.length>160 ||
    (value.email.trim() && (!/^[^\s<>,;@]+@[^\s<>,;@]+\.[^\s<>,;@]+$/.test(value.email.trim()) || /@(?:[^@]+\.)?calendar\.google\.com$/i.test(value.email.trim()))))) return null;
  const email:string|undefined=value.email?.trim();
  const name = value.name.trim(), postal = value.postal.trim(), phone = value.phone.trim(), note=value.note.trim();
  const time=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const optionalNumber = (n,min,max) => n===null || Number.isInteger(n) && n>=min && n<=max;
  if (name.length<1 || name.length>100 || !/^(?:\d{5})?$/.test(postal) || !/^[0-9+() /.-]{0,30}$/.test(phone) || note.length>220 ||
    !time.test(value.start) || !time.test(value.end) || value.end<value.start ||
    (value.windowEnd && !time.test(value.windowEnd)) ||
    Boolean(value.satStart)!==Boolean(value.satEnd) ||
    (value.satStart && (!time.test(value.satStart)||!time.test(value.satEnd)||value.satEnd<value.satStart)) ||
    !Number.isInteger(value.duration) || !optionalNumber(value.duration,5,480) ||
    !optionalNumber(value.maxKm,1,1000) || !optionalNumber(value.maxTravel,1,600) || !optionalNumber(value.maxDay,1,50) ||
    !Number.isInteger(value.buffer) || !optionalNumber(value.buffer,0,480) || !["min","extra"].includes(value.bufferMode) ||
    !Array.isArray(value.days) || value.days.some(day=>!Number.isInteger(day)||day<0||day>6)) return null;
  return {name,postal,phone,note,salutation,email,start:value.start,end:value.end,windowEnd:value.windowEnd,satStart:value.satStart,satEnd:value.satEnd,
    duration:value.duration,maxKm:value.maxKm,maxTravel:value.maxTravel,maxDay:value.maxDay,buffer:value.buffer,bufferMode:value.bufferMode,
    days:[...new Set(value.days)].sort((a,b)=>a-b)};
}
async function db(query,method="GET",body) {
  const secret=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const url=Deno.env.get("SUPABASE_URL")+"/rest/v1/calendar_team_profiles?"+query;
  return fetch(url,{method,signal:AbortSignal.timeout(8000),headers:{apikey:secret,Authorization:"Bearer "+secret,
    "Content-Type":"application/json",Prefer:"return=representation"},...(body ? {body:JSON.stringify(body)} : {})});
}
const fields="key,aliases,data,revision";
Deno.serve(async req => {
  if (req.method==="OPTIONS") return new Response(null,{status:204,headers});
  if (!["GET","PUT"].includes(req.method)) return result({error:"Ungültige Anfrage."},405);
  const bearer=req.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9._~+\/=-]{16,4096})$/i)?.[1];
  if (!bearer) return result({error:"Google-Anmeldung erforderlich."},401);
  try {
    const email=await googleIdentity(bearer);
    if (!email) return result({error:"Bitte melde dich erneut mit einem Firmenkonto von My Solar Express an."},401);
    if (req.method==="GET") {
      const response=await db("select="+fields+"&order=key");
      if (!response.ok) throw Error();
      return result({profiles:await response.json()});
    }
    const raw=await req.text();
    if (raw.length>5000) return result({error:"Profil ist zu groß."},413);
    let params;
    try { params=JSON.parse(raw); } catch { return result({error:"Ungültiges Profil."},400); }
    const data=validated(params?.data);
    const calendarId=typeof params?.calendarId==="string" ? params.calendarId.trim() : "";
    const alias=normalize(calendarId);
    if (!data || calendarId.length>240 || !alias) return result({error:"Ungültige Profilangaben."},400);
    const revision=crypto.randomUUID();
    const update={data, revision,updated_at:new Date().toISOString(),updated_by:email};
    const key=params.key;
    if (key) {
      if (typeof key!=="string" || !/^[a-z0-9-]{2,200}$/.test(key) ||
        typeof params.revision!=="string" || !/^[0-9a-f-]{36}$/.test(params.revision)) return result({error:"Ungültige Profilversion."},400);
      const target="select="+fields+"&key=eq."+key+"&revision=eq."+params.revision;
      if (data.salutation===undefined || data.email===undefined) {
        const previous=await db(target);
        if (!previous.ok) throw Error();
        const current=(await previous.json())[0];
        if (!current) return result({error:"Das Profil wurde inzwischen geändert. Lade es erneut."},409);
        data.salutation ??= current.data?.salutation;
        data.email ??= current.data?.email;
      }
      const response=await db(target,"PATCH",update);
      if (!response.ok) throw Error();
      const saved=(await response.json())[0];
      return saved ? result({profile:saved}) : result({error:"Das Profil wurde inzwischen geändert. Lade es erneut."},409);
    }
    const response=await db("select="+fields,"POST",{...update,key:"cal-"+await hash(calendarId.toLowerCase()),aliases:[alias]});
    if (response.status===409) return result({error:"Dieses Profil wurde inzwischen angelegt. Lade es erneut."},409);
    if (!response.ok) throw Error();
    return result({profile:(await response.json())[0]});
  } catch {
    return result({error:"Die gemeinsamen Beraterprofile sind gerade nicht erreichbar."},503);
  }
});