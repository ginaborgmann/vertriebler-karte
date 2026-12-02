"use strict";
const byId = id => document.getElementById(id);
const base = window.SUPABASE_URL;
const pauseEndpoint = base + "/functions/v1/pausemanager";
const academyEndpoint = base + "/functions/v1/terminierungsakademie";
const employeeKey = "employee_portal_session";
let adminToken = "";
let libraryVersion = 0;
let playerVersion = 0;
let editingVideo = null;
let playingVideo = null;

async function post(endpoint, payload) {
  const response = await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
  const data = await response.json();
  if (!response.ok || data.error) {
    const error = new Error(data.error || "Die Anfrage ist fehlgeschlagen.");
    error.status = response.status;
    throw error;
  }
  return data;
}
function employeeToken() {
  try { return localStorage.getItem(employeeKey) || ""; } catch { return ""; }
}
function academy(action, params = {}) {
  return post(academyEndpoint,{action,token:adminToken || employeeToken(),...params});
}
function adminStatus(message) { byId("admin-status").textContent = message; }
function libraryStatus(message) { byId("library-status").textContent = message; }
function showAdmin(signedIn) {
  byId("admin-login").hidden = signedIn;
  byId("upload").hidden = !signedIn;
  byId("account-admin").hidden = !signedIn;
  byId("account-admin").open = false;
  byId("create-account").reset();
  byId("account-status").textContent = "";
}
function closeVideo() {
  playerVersion++;
  playingVideo = null;
  const player = byId("player");
  player.removeAttribute("src");
  player.load();
  player.hidden = false;
  byId("youtube-player").replaceChildren();
  byId("youtube-fallback").hidden = true;
  byId("player-section").hidden = true;
  byId("player-status").textContent = "";
}
async function playVideo(video) {
  closeVideo();
  playingVideo = video;
  const current = playerVersion;
  const player = byId("player");
  byId("player-section").hidden = false;
  byId("player-title").textContent = video.title;
  if (typeof video.youtubeId==="string" && /^[A-Za-z0-9_-]{11}$/.test(video.youtubeId)) {
    player.hidden = true;
    const frame = document.createElement("iframe");
    frame.title = video.title;
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    frame.allowFullscreen = true;
    frame.allow = "encrypted-media; picture-in-picture; fullscreen";
    frame.src = "https://www.youtube-nocookie.com/embed/"+video.youtubeId;
    byId("youtube-player").replaceChildren(frame);
    byId("youtube-link").href = "https://www.youtube.com/watch?v="+video.youtubeId;
    byId("youtube-fallback").hidden = false;
    return;
  }
  byId("player-status").textContent = "Video wird geladen …";
  try {
    const {url} = await academy("play",{path:video.path});
    if (current!==playerVersion) return;
    player.src = url;
    byId("player-status").textContent = "";
    player.play().catch(() => {});
  } catch (error) {
    if (current===playerVersion) byId("player-status").textContent = error.message;
  }
}
byId("player").onerror = () => {
  if (byId("player").hasAttribute("src")) byId("player-status").textContent = "Das Video konnte nicht abgespielt werden.";
};
function closeRename() {
  const button = editingVideo?.rename;
  editingVideo = null;
  byId("rename-video").hidden = true;
  button?.focus();
}
byId("rename-cancel").onclick = closeRename;
byId("rename-video").onsubmit = async event => {
  event.preventDefault();
  const status = byId("rename-status");
  const field = byId("rename-title");
  const title = field.value.trim();
  if (!adminToken || !editingVideo) return;
  if (!title) { status.textContent = "Bitte gib einen Titel ein."; return; }
  const editing = editingVideo;
  const {video, rename} = editing;
  const controls = Array.from(event.currentTarget.querySelectorAll("input,button"));
  controls.forEach(control => { control.disabled = true; });
  status.textContent = "Titel wird gespeichert …";
  try {
    const {title: saved} = await academy("rename",{title,...(video.youtubeId ? {youtubeId:video.youtubeId} : {path:video.path})});
    if (editingVideo!==editing) return;
    video.title = saved;
    editing.title.textContent = saved;
    rename.setAttribute("aria-label","Video verwalten: "+saved);
    if (playingVideo===video) {
      byId("player-title").textContent = saved;
      const frame = byId("youtube-player").firstElementChild;
      if (frame) frame.title = saved;
    }
    closeRename();
    libraryStatus("Videotitel wurde gespeichert.");
  } catch (error) {
    if (editingVideo===editing) status.textContent = error.message || "Der Titel konnte nicht gespeichert werden.";
  } finally { controls.forEach(control => { control.disabled = false; }); }
};
byId("remove-video").onclick = async () => {
  if (!adminToken || !editingVideo) return;
  const editing = editingVideo;
  const {video} = editing;
  if (!window.confirm("„"+video.title+"“ aus der Akademie entfernen?")) return;
  const status = byId("rename-status");
  const controls = Array.from(byId("rename-video").querySelectorAll("input,button"));
  controls.forEach(control => { control.disabled = true; });
  status.textContent = "Video wird entfernt …";
  try {
    await academy("remove",video.youtubeId ? {youtubeId:video.youtubeId} : {path:video.path});
    if (editingVideo!==editing) return;
    if (playingVideo===video) closeVideo();
    editing.rename.closest(".video-entry").remove();
    closeRename();
    libraryStatus("Video wurde aus der Akademie entfernt.");
  } catch (error) {
    if (editingVideo===editing) status.textContent = error.message || "Das Video konnte nicht entfernt werden.";
  } finally { controls.forEach(control => { control.disabled = false; }); }
};
async function loadLibrary() {
  if (editingVideo) closeRename();
  const current = ++libraryVersion;
  const list = byId("library-list");
  list.replaceChildren();
  byId("employee-login").hidden = true;
  const signedIn = Boolean(employeeToken());
  byId("employee-logout").hidden = !signedIn;
  if (!adminToken && !signedIn) {
    libraryStatus("Melde dich an, um die Schulungsvideos zu sehen.");
    byId("employee-login").hidden = false;
    return;
  }
  libraryStatus("Die Videothek wird geladen …");
  try {
    const {videos} = await academy("list");
    if (current!==libraryVersion) return;
    libraryStatus(videos.length ? "" : "Es wurden noch keine Schulungsvideos hochgeladen.");
    for (const video of videos) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "video-card";
      const icon = document.createElement("span");
      icon.setAttribute("aria-hidden","true");
      icon.textContent = "▶";
      const title = document.createElement("span");
      title.textContent = video.title;
      button.append(icon,title);
      button.onclick = () => playVideo(video);
      const entry = document.createElement("div");
      entry.className = "video-entry";
      entry.append(button);
      if (adminToken) {
        const rename = document.createElement("button");
        rename.type = "button";
        rename.className = "secondary rename-button";
        rename.textContent = "⚙";
        rename.title = "Video verwalten";
        rename.setAttribute("aria-label","Video verwalten: "+video.title);
        rename.onclick = () => {
          if (byId("rename-title").disabled) return;
          editingVideo = {video, title, rename};
          byId("rename-status").textContent = "";
          byId("rename-title").value = video.title;
          byId("rename-video").hidden = false;
          byId("rename-title").focus();
          byId("rename-title").select();
        };
        entry.append(rename);
      }
      list.append(entry);
    }
  } catch (error) {
    if (current!==libraryVersion) return;
    libraryStatus(error.message);
    byId("employee-login").hidden = error.status!==401;
  }
}
byId("employee-login").onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  button.disabled = true;
  libraryStatus("Anmeldung wird geprüft …");
  try {
    const data = await post(pauseEndpoint,{action:"login",...Object.fromEntries(new FormData(form))});
    localStorage.setItem(employeeKey,data.token);
    form.reset();
    await loadLibrary();
  } catch (error) { libraryStatus(error.message); }
  finally { button.disabled = false; }
};
byId("create-account").onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  const status = byId("account-status");
  button.disabled = true;
  status.textContent = "Zugang wird angelegt …";
  try {
    const data = await post(pauseEndpoint,{action:"admin_create",token:adminToken,...Object.fromEntries(new FormData(form))});
    form.reset();
    status.textContent = "Zugang für "+data.name+" wurde angelegt.";
  } catch (error) {
    if (error.status===401) {
      adminToken = "";
      showAdmin(false);
      adminStatus(error.message);
      await loadLibrary();
    } else status.textContent = error.message;
  } finally { button.disabled = false; }
};
byId("admin-login").onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  button.disabled = true;
  adminStatus("Anmeldung wird geprüft …");
  try {
    const data = await post(pauseEndpoint,{action:"admin_login",password:new FormData(form).get("password")});
    adminToken = data.token;
    showAdmin(true);
    adminStatus("");
    await loadLibrary();
  } catch (error) { adminStatus(error.message); }
  finally { form.reset(); button.disabled = false; }
};
byId("upload").onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const fields = new FormData(form);
  const title = String(fields.get("title")).trim();
  const file = fields.get("file");
  const button = form.querySelector('button:not([type="button"])');
  const logout = byId("admin-logout");
  const formats = {mp4:"video/mp4",webm:"video/webm"};
  const extension = file?.name.split(".").pop().toLowerCase();
  const mime = Object.hasOwn(formats,extension) ? formats[extension] : "";
  if (!title || !mime || !file.size || file.size>52428800) {
    adminStatus("Bitte wähle einen Titel und ein MP4- oder WebM-Video bis 50 MB.");
    return;
  }
  button.disabled = true;
  logout.disabled = true;
  adminStatus("Video wird hochgeladen …");
  try {
    const storage = window.supabase.createClient(base,window.SUPABASE_PUBLISHABLE_KEY).storage;
    const upload = await academy("upload",{title,mime,size:file.size});
    const {error} = await storage.from("terminierungsakademie").uploadToSignedUrl(upload.path,upload.token,file.slice(0,file.size,mime),{contentType:mime});
    if (error) throw error;
    form.reset();
    adminStatus("Das Video ist veröffentlicht und für das Team verfügbar.");
    await loadLibrary();
  } catch (error) {
    if (error.status===401) {
      adminToken = "";
      showAdmin(false);
    }
    adminStatus(error.message || "Das Video konnte nicht hochgeladen werden.");
  } finally { button.disabled = false; logout.disabled = false; }
};
byId("admin-logout").onclick = async () => {
  const token = adminToken;
  adminToken = "";
  closeVideo();
  showAdmin(false);
  adminStatus("");
  await Promise.all([loadLibrary(),post(pauseEndpoint,{action:"logout",token}).catch(()=>{})]);
};
byId("employee-logout").onclick = async () => {
  const button = byId("employee-logout");
  const token = employeeToken();
  if (!token || button.disabled) return;
  button.disabled = true;
  try {
    try { await post(pauseEndpoint,{action:"logout",token}); }
    catch (error) { if (error.status!==401) throw error; }
    if (employeeToken()===token) localStorage.removeItem(employeeKey);
    closeVideo();
    await loadLibrary();
  } catch (error) {
    libraryStatus(error.message || "Abmelden fehlgeschlagen. Bitte versuche es erneut.");
  } finally { button.disabled = false; }
};
window.addEventListener("storage",event => {
  if (event.key!==employeeKey) return;
  byId("employee-logout").hidden = !employeeToken();
  if (!adminToken) { closeVideo(); loadLibrary(); }
});
loadLibrary();