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
const youtubeVideos = [
  { title: "PV-Anlagen – Grundlagen und Aufbau", youtubeId: "8RwZTTnHXAc" },
  { title: "Wie funktioniert eine Solarzelle?", youtubeId: "ZFlG4bz0Cfg" },
  { title: "Erklärvideo 3", youtubeId: "kEujwGGoyjQ" },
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
    if (raw.length > 4096) return reply({ error: "Anfrage zu groß." }, 413);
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
      const removed = new Set<string>();
      for (let offset = 0;; offset += 400) {
        const { data, error } = await db.from("academy_video_titles").select("video_key,title,removed").order("video_key").range(offset,offset+399);
        if (error) throw error;
        for (const row of data) {
          if (row.removed) removed.add(row.video_key);
          else if (row.title) titles.set(row.video_key,row.title);
        }
        if (data.length < 400) break;
      }
      return reply({ videos: [
        ...youtubeVideos.filter(video => !removed.has("youtube:"+video.youtubeId)).map(video => ({ ...video, title: titles.get("youtube:"+video.youtubeId) ?? video.title })),
        ...library.filter(video => !removed.has(video.path)).map(video => ({ ...video, title: titles.get(video.path) ?? video.title })),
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
      const change = removing ? {video_key:videoKey,removed:true} : {video_key:videoKey,title};
      const { error } = await db.from("academy_video_titles").upsert(change,{ onConflict:"video_key" });
      if (error) throw error;
      return reply(removing ? { removed:true } : { title });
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
      return reply({ path, token: data.token });
    }
    return reply({ error: "Unbekannte Aktion." }, 400);
  } catch (error) {
    console.error("Academy request failed", error instanceof Error ? error.message : "backend error");
    return reply({ error: "Die Akademie ist gerade nicht erreichbar. Bitte versuche es erneut." }, 503);
  }
});