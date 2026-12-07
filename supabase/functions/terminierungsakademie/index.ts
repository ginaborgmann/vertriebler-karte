import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const cors = {
  "Access-Control-Allow-Origin": "https://ginaborgmann.github.io",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
};
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { headers: cors, status });
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const videos = db.storage.from("terminierungsakademie");
const materialBucket = db.storage.from("akademie-material");
const documents = () => db.from("academy_materials");
const folderOrders = () => db.from("academy_folder_orders");
async function fetchOrder(category: string, type: string) {
  const {data,error} = await folderOrders().select("item_keys").eq("category",category).eq("content_type",type).maybeSingle();
  if (error) throw error;
  return data?.item_keys ?? [];
}
const materialTypes = {
  jpg: { kind:"image", mime:"image/jpeg" },
  jpeg: { kind:"image", mime:"image/jpeg" },
  png: { kind:"image", mime:"image/png" },
  webp: { kind:"image", mime:"image/webp" },
  gif: { kind:"image", mime:"image/gif" },
  pdf: { kind:"pdf", mime:"application/pdf" },
  ppt: { kind:"slides", mime:"application/vnd.ms-powerpoint" },
  pptx: { kind:"slides", mime:"application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  odp: { kind:"slides", mime:"application/vnd.oasis.opendocument.presentation" },
};
const uuidPattern = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const validMaterialId = new RegExp("^"+uuidPattern+"$");
const validMaterialPath = new RegExp("^"+uuidPattern+"\\.([a-z]+)$");
const categories = new Set(["gespraech","photovoltaik","crm"]);
const youtubeVideos = [
  { title: "PV-Anlagen – Grundlagen und Aufbau", youtubeId: "8RwZTTnHXAc", category:"photovoltaik" },
  { title: "Wie funktioniert eine Solarzelle?", youtubeId: "ZFlG4bz0Cfg", category:"photovoltaik" },
  { title: "Erklärvideo 3", youtubeId: "kEujwGGoyjQ", category:"gespraech" },
];
const validPath = /^[0-9a-f-]{36}_[A-Za-z0-9_-]+\.(mp4|webm)$/;
const extensions: Record<string, string> = { "video/mp4": "mp4", "video/webm": "webm" };

function encodeTitle(title: string) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(title))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function decodeTitle(path: string) {
  const part = path.slice(37, path.lastIndexOf(".")).replace(/-/g, "+").replace(/_/g, "/");
  return new TextDecoder().decode(Uint8Array.from(atob(part), char => char.charCodeAt(0)));
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors, status: 204 });
  if (request.method !== "POST") return reply({ error: "POST erforderlich." }, 405);
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 96000) return reply({ error: "Anfrage zu groß." }, 413);
    body = JSON.parse(raw);
  } catch {
    return reply({ error: "Ungültige Anfrage." }, 400);
  }
  if (typeof body?.token !== "string" || !/^[0-9a-f]{64}$/.test(body.token)) {
    return reply({ error: "Bitte melde dich an." }, 401);
  }
  try {
    const { data: role, error: roleError } = await db.rpc("academy_portal_role", { session_token: body.token });
    if (roleError) throw roleError;
    if (role !== "admin" && role !== "employee") return reply({ error: "Die Anmeldung ist abgelaufen." }, 401);
    const category = body.category ?? "gespraech";
    if (!categories.has(category)) return reply({error:"Ungültige Kategorie."},400);
    if (body.action === "material_category" || body.action === "material_edit") {
      if (role!=="admin") return reply({error:"Nur Admins können Kategorien ändern."},403);
      if (typeof body.id!=="string" || !validMaterialId.test(body.id)) return reply({error:"Ungültiger Beitrag."},400);
      let change: Record<string,string> = {category};
      if (body.action==="material_edit") {
        const title = typeof body.title==="string" ? body.title.trim() : "";
        const text = typeof body.text==="string" ? body.text.trim() : "";
        if (!title || title.length>100 || text.length>12000) return reply({error:"Bitte prüfe Titel und Text."},400);
        const {data:entry,error:entryError} = await documents().select("kind").eq("id",body.id).is("removed_at",null).maybeSingle();
        if (entryError) throw entryError;
        if (!entry) return reply({error:"Beitrag nicht gefunden."},404);
        if (entry.kind==="article" && !text) return reply({error:"Bitte gib einen Artikeltext ein."},400);
        change = {title,body:text};
      }
      const {data,error} = await documents().update(change).eq("id",body.id).is("removed_at",null).select("id").maybeSingle();
      if (error) throw error;
      return data ? reply({category}) : reply({error:"Beitrag nicht gefunden."},404);
    }
    if (body.action === "reorder") {
      if (role!=="admin") return reply({error:"Nur Admins können Inhalte sortieren."},403);
      const {type,keys} = body;
      if (!["video","material"].includes(type) || !Array.isArray(keys) || keys.length<2 || keys.length>200 ||
          new Set(keys).size!==keys.length || keys.some((key:unknown)=>typeof key!=="string" || key.length>480 ||
            !(type==="material" ? validMaterialId.test(key) : validPath.test(key) || /^youtube:[A-Za-z0-9_-]{11}$/.test(key)))) {
        return reply({error:"Ungültige Reihenfolge."},400);
      }
      const {error} = await folderOrders().upsert({category,content_type:type,item_keys:keys},{onConflict:"category,content_type"});
      if (error) throw error;
      return reply({saved:true});
    }
    if (body.action === "materials") {
      const entries = [];
      const limit = 100;
      for (let offset = 0;; offset += limit) {
        const { data, error } = await documents().select("id,kind,title,body,file_name,created_at,category").is("removed_at",null)
          .order("created_at",{ascending:false}).order("id").range(offset,offset+limit-1);
        if (error) throw error;
        entries.push(...data);
        if (data.length < limit) break;
      }
      return reply({ materials:entries,order:await fetchOrder(category,"material") });
    }
    if (body.action === "material_open" || body.action === "material_remove" || body.action === "material_preview_upload") {
      const removing = body.action === "material_remove";
      const uploadingPreview = body.action === "material_preview_upload";
      if ((removing || uploadingPreview) && role !== "admin") {
        return reply({ error:"Nur Admins können Beiträge entfernen oder Vorschauen hochladen." },403);
      }
      if (typeof body.id !== "string" || !validMaterialId.test(body.id)) return reply({ error:"Ungültiger Beitrag." },400);
      if (removing) {
        const { error } = await documents().update({removed_at:new Date().toISOString()}).eq("id",body.id).is("removed_at",null);
        if (error) throw error;
        return reply({ removed:true });
      }
      const { data:entry, error } = await documents().select("kind,file_path,file_name").eq("id",body.id).is("removed_at",null).maybeSingle();
      if (error) throw error;
      if (!entry?.file_path) return reply({ error:"Datei nicht gefunden." },404);
      const hasSlideSource = entry.kind === "slides" && /\.(?:pptx?|odp)$/i.test(entry.file_path);
      const previewPath = hasSlideSource ? entry.file_path.replace(/\.[^.]+$/, ".preview.pdf") : "";
      if (uploadingPreview) {
        if (!previewPath) return reply({error:"Vorschauen sind nur für Präsentationen verfügbar."},400);
        const { data, error } = await materialBucket.createSignedUploadUrl(previewPath,{upsert:true});
        if (error) throw error;
        return reply({path:previewPath,token:data.token,mime:"application/pdf"});
      }
      const options = entry.kind === "slides" ? {download:entry.file_name} : undefined;
      const [original,preview] = await Promise.all([
        materialBucket.createSignedUrl(entry.file_path,3600,options),
        previewPath ? materialBucket.createSignedUrl(previewPath,3600) : null,
      ]);
      if (original.error) throw original.error;
      return reply({url:original.data.signedUrl,...(preview?.data?.signedUrl ? {previewUrl:preview.data.signedUrl} : {})});
    }
    if (body.action === "material_upload" || body.action === "material_publish") {
      if (role !== "admin") return reply({ error:"Nur Admins können Beiträge veröffentlichen." },403);
      const title = typeof body.title==="string" ? body.title.trim() : "";
      const text = typeof body.text==="string" ? body.text.trim() : "";
      if (!title || title.length>100 || text.length>12000) {
        return reply({ error:"Bitte prüfe den Titel und den Beitragstext." },400);
      }
      if (body.kind === "article" && body.action === "material_publish") {
        if (!text) return reply({ error:"Bitte gib einen Artikeltext ein." },400);
        const { error } = await documents().insert({kind:"article",title,body:text,category});
        if (error) throw error;
        return reply({ published:true });
      }
      const fileName = typeof body.fileName==="string" ? body.fileName.trim() : "";
      const extension = fileName.split(".").pop()?.toLowerCase();
      const format = extension && Object.hasOwn(materialTypes,extension) ? materialTypes[extension as keyof typeof materialTypes] : null;
      if (!format || format.kind!==body.kind || fileName.length>180 || /[\\/\u0000-\u001f]/.test(fileName)) {
        return reply({ error:"Die Datei passt nicht zum ausgewählten Beitragstyp." },400);
      }
      if (body.action === "material_upload") {
        if (!Number.isInteger(body.size) || body.size<1 || body.size>26214400) {
          return reply({ error:"Dateien dürfen höchstens 25 MB groß sein." },400);
        }
        const path = crypto.randomUUID()+"."+extension;
        const { data, error } = await materialBucket.createSignedUploadUrl(path,{upsert:false});
        if (error) throw error;
        return reply({ path,token:data.token,mime:format.mime });
      }
      const path = typeof body.path==="string" ? body.path : "";
      if (validMaterialPath.exec(path)?.[1]!==extension) return reply({ error:"Ungültiger Dateipfad." },400);
      const { data:files, error:lookupError } = await materialBucket.list("",{search:path,limit:10});
      if (lookupError) throw lookupError;
      if (!files.some(item=>item.id && item.name===path)) return reply({ error:"Die Datei wurde noch nicht vollständig hochgeladen." },400);
      const { error } = await documents().upsert({kind:format.kind,title,body:text,category,file_path:path,file_name:fileName},
        {onConflict:"file_path",ignoreDuplicates:true});
      if (error) throw error;
      return reply({ published:true });
    }
    if (body.action === "list") {
      const library = [];
      const limit = 100;
      for (let offset = 0;; offset += limit) {
        const { data, error } = await videos.list("", { limit, offset, sortBy: { column: "created_at", order: "desc" } });
        if (error) throw error;
        for (const item of data) {
          if (item.id && validPath.test(item.name)) library.push({ path: item.name, title: decodeTitle(item.name), createdAt: item.created_at });
        }
        if (data.length < limit) break;
      }
      const titles = new Map<string,string>();
      const assignments = new Map<string,string>();
      const removed = new Set<string>();
      for (let offset = 0;; offset += 400) {
        const { data, error } = await db.from("academy_video_titles").select("video_key,title,removed,category").order("video_key").range(offset,offset+399);
        if (error) throw error;
        for (const row of data) {
          if (row.removed) removed.add(row.video_key);
          else if (row.title) titles.set(row.video_key,row.title);
          if (row.category) assignments.set(row.video_key,row.category);
        }
        if (data.length < 400) break;
      }
      return reply({ order:await fetchOrder(category,"video"),videos: [
        ...youtubeVideos.filter(video => !removed.has("youtube:"+video.youtubeId)).map(video => ({ ...video, title: titles.get("youtube:"+video.youtubeId) ?? video.title, category:assignments.get("youtube:"+video.youtubeId) ?? video.category })),
        ...library.filter(video => !removed.has(video.path)).map(video => ({ ...video, title: titles.get(video.path) ?? video.title, category:assignments.get(video.path) ?? "gespraech" })),
      ] });
    }
    if (body.action === "rename" || body.action === "remove") {
      if (role !== "admin") return reply({ error: "Nur Admins können Videos verwalten." }, 403);
      const removing = body.action === "remove";
      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!removing && (!title || title.length > 80)) return reply({ error: "Bitte gib einen Titel mit bis zu 80 Zeichen ein." }, 400);
      let videoKey;
      if (youtubeVideos.some(video => video.youtubeId === body.youtubeId)) {
        videoKey = "youtube:"+body.youtubeId;
      } else if (typeof body.path === "string" && body.path.length <= 480 && validPath.test(body.path)) {
        const { data, error } = await videos.list("", { search:body.path, limit:10 });
        if (error) throw error;
        if (data.some(item => item.id && item.name === body.path)) videoKey = body.path;
      }
      if (!videoKey) return reply({ error: "Dieses Video wurde nicht gefunden." }, 404);
      const change = removing ? {video_key:videoKey,removed:true} : {video_key:videoKey,title,...(body.category!=null ? {category} : {})};
      const { error } = await db.from("academy_video_titles").upsert(change,{ onConflict:"video_key" });
      if (error) throw error;
      return reply(removing ? { removed:true } : { title,category });
    }
    if (body.action === "play") {
      if (typeof body.path !== "string" || body.path.length > 480 || !validPath.test(body.path)) {
        return reply({ error: "Ungültiges Video." }, 400);
      }
      const { data: removed, error: stateError } = await db.from("academy_video_titles").select("video_key").eq("video_key",body.path).eq("removed",true).maybeSingle();
      if (stateError) throw stateError;
      if (removed) return reply({ error: "Dieses Video wurde aus der Akademie entfernt." }, 404);
      const { data, error } = await videos.createSignedUrl(body.path, 3600);
      if (error) throw error;
      return reply({ url: data.signedUrl });
    }
    if (body.action === "upload") {
      if (role !== "admin") return reply({ error: "Uploads sind nur mit Admin-Anmeldung möglich." }, 403);
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const extension = typeof body.mime === "string" && Object.hasOwn(extensions, body.mime) ? extensions[body.mime] : "";
      if (!title || title.length > 80 || !extension || !Number.isInteger(body.size) || body.size < 1 || body.size > 52428800) {
        return reply({ error: "Bitte wähle einen Titel und ein MP4- oder WebM-Video bis 50 MB." }, 400);
      }
      const path = crypto.randomUUID()+"_"+encodeTitle(title)+"."+extension;
      const { data, error } = await videos.createSignedUploadUrl(path, { upsert: false });
      if (error) throw error;
      const {error:categoryError} = await db.from("academy_video_titles").insert({video_key:path,title,category});
      if (categoryError) throw categoryError;
      return reply({ path, token: data.token });
    }
    return reply({ error: "Unbekannte Aktion." }, 400);
  } catch (error) {
    console.error("Academy request failed", error instanceof Error ? error.message : "backend error");
    return reply({ error: "Die Akademie ist gerade nicht erreichbar. Bitte versuche es erneut." }, 503);
  }
});