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
let activeCategory = "";
let draggedContent = null;
let movingContent = false;
let bookImages = [];
let bookIndex = 0;
let bookVersion = 0;
function contentKey(kind,entry) {
  return kind==="material" ? entry.id : entry.youtubeId ? "youtube:"+entry.youtubeId : entry.path;
}
function orderedContent(items,order,kind) {
  const positions = new Map((order ?? []).map((key,index)=>[key,index]));
  return items.sort((a,b)=>(positions.get(contentKey(kind,a)) ?? Infinity)-(positions.get(contentKey(kind,b)) ?? Infinity) || 0);
}
const categoryNames = {crm:"CRM",gespraech:"Terminierung",photovoltaik:"PV Wissen"};
let materialsVersion = 0;
let pendingMaterial = null;
const materialKinds = {
  article:{label:"Artikel"},
  image:{label:"Bild",accept:".jpg,.jpeg,.png,.webp,.gif",hint:"JPG, PNG, WebP oder GIF"},
  pdf:{label:"PDF",accept:".pdf",hint:"PDF"},
  slides:{label:"Präsentation",accept:".ppt,.pptx,.odp",hint:"PPT, PPTX oder ODP"}
};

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
  byId("material-admin").hidden = !signedIn;
  byId("material-admin").open = false;
  byId("material-form").reset();
  byId("material-category").value = activeCategory;
  byId("upload-category").value = activeCategory;
  byId("material-admin-status").textContent = "";
  pendingMaterial = null;
  syncMaterialFields();
  byId("account-admin").hidden = !signedIn;
  byId("account-admin").open = false;
  byId("create-account").reset();
  byId("account-status").textContent = "";
}
function crmMotif(title,kind) {
  const name = title.toLocaleLowerCase("de");
  if (/kein(?:e|en)?[\s-]+interesse|desinteresse/.test(name)) return "no-interest";
  if (/qualifizier|qualifikationsfrage/.test(name)) return "qualification";
  if (/lead[^.!?]*öffnen|öffnen[^.!?]*lead/.test(name)) return "open-lead";
  if (/nicht[\s-]+erreicht|rückruf|zurückrufen/.test(name)) return "call";
  if (/route|anfahrt|fahrzeit|vertrieblerkarte|navigation/.test(name)) return "route";
  if (/e[ -]?mail|posteingang|postfach|outlook|gmail|nachricht/.test(name)) return "mail";
  if (/termin|kalender|bestätig/.test(name)) return "calendar";
  if (/anruf|telefon|anrufen/.test(name)) return "call";
  if (/kontakt|kunde|lead/.test(name)) return "contact";
  return kind;
}
function pvMotif(title,kind) {
  const name = title.toLocaleLowerCase("de");
  if (/solarzelle|solar[\s-]*zelle/.test(name)) return "solar-cell";
  if (/pv[\s-]*anlagen?|photovoltaik[\s-]*anlagen?|solaranlage|grundlagen.*aufbau/.test(name)) return "roof-pv";
  if (/energie|sonne|solarstrom/.test(name)) return "sun";
  return kind;
}
function applyContentMotif(element,title,kind) {
  if (activeCategory==="crm") element.dataset.motif = crmMotif(title,kind);
  if (activeCategory==="photovoltaik") element.dataset.motif = pvMotif(title,kind);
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
  const category = byId("rename-category").value;
  if (!adminToken || !editingVideo) return;
  if (!title) { status.textContent = "Bitte gib einen Titel ein."; return; }
  const editing = editingVideo;
  const {video, rename} = editing;
  const controls = Array.from(event.currentTarget.querySelectorAll("input,select,button"));
  controls.forEach(control => { control.disabled = true; });
  status.textContent = "Titel wird gespeichert …";
  try {
    const {title: saved} = await academy("rename",{title,category,...(video.youtubeId ? {youtubeId:video.youtubeId} : {path:video.path})});
    if (editingVideo!==editing) return;
    video.title = saved;
    editing.title.textContent = saved;
    applyContentMotif(editing.title.parentElement,saved,"video");
    rename.setAttribute("aria-label","Video verwalten: "+saved);
    if (playingVideo===video) {
      byId("player-title").textContent = saved;
      const frame = byId("youtube-player").firstElementChild;
      if (frame) frame.title = saved;
    }
    closeRename();
    if (category!==activeCategory) await loadLibrary();
    libraryStatus("Video wurde gespeichert.");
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
  const controls = Array.from(byId("rename-video").querySelectorAll("input,select,button"));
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
  loadMaterials();
  const current = ++libraryVersion;
  const list = byId("library-list");
  list.replaceChildren();
  byId("employee-login").hidden = true;
  const signedIn = Boolean(employeeToken());
  byId("employee-logout").hidden = !signedIn;
  byId("folder-library").hidden = !activeCategory;
  if (!activeCategory) return;
  byId("library-title").textContent = categoryNames[activeCategory]+" · Schulungsvideos";
  if (!adminToken && !signedIn) {
    libraryStatus("Melde dich an, um die Schulungsvideos zu sehen.");
    byId("employee-login").hidden = false;
    return;
  }
  libraryStatus("Die Videothek wird geladen …");
  try {
    const result = await academy("list",{category:activeCategory});
    const videos = orderedContent(result.videos.filter(video=>(video.category ?? "gespraech")===activeCategory),result.order,"video");
    if (current!==libraryVersion) return;
    libraryStatus(videos.length ? "" : "In diesem Ordner gibt es noch keine Videos.");
    for (const video of videos) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "video-card";
      applyContentMotif(button,video.title,"video");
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
        enableContentDrag(button,"video",video);
        enableContentOrder(entry,"video",video,videos);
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
          byId("rename-category").value = video.category ?? "gespraech";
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
    const upload = await academy("upload",{title,mime,size:file.size,category:fields.get("category")});
    const {error} = await storage.from("terminierungsakademie").uploadToSignedUrl(upload.path,upload.token,file.slice(0,file.size,mime),{contentType:mime});
    if (error) throw error;
    form.reset();
    byId("upload-category").value = activeCategory;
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
function syncMaterialFields() {
  const format = materialKinds[byId("material-kind").value];
  const acceptsFile = Boolean(format.accept);
  byId("material-file-row").hidden = !acceptsFile;
  byId("material-file-hint").hidden = !acceptsFile;
  byId("material-file-hint").textContent = acceptsFile ? format.hint+" · bis 25 MB" : "";
  byId("material-file").accept = format.accept || "";
  byId("material-file").required = acceptsFile;
  byId("material-text").required = !acceptsFile;
  byId("material-text-label").textContent = acceptsFile ? "Beschreibung (optional)" : "Artikeltext";
}
function materialNode(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}
async function loadMaterials() {
  const current = ++materialsVersion;
  const section = byId("materials");
  const list = byId("material-list");
  const status = byId("materials-status");
  section.hidden = !activeCategory || (!adminToken && !employeeToken());
  bookImages = [];
  byId("pv-book-open").hidden = true;
  list.replaceChildren();
  if (section.hidden) return;
  status.textContent = "Lernmaterial wird geladen …";
  try {
    const result = await academy("materials",{category:activeCategory});
    const materials = orderedContent(result.materials.filter(entry=>(entry.category ?? "gespraech")===activeCategory),result.order,"material");
    if (current!==materialsVersion) return;
    bookImages = activeCategory==="photovoltaik" ? bookPagesFor(materials.filter(entry=>entry.kind==="image")) : [];
    byId("pv-book-open").hidden = !bookImages.length;
    status.textContent = materials.length ? "" : "In diesem Ordner gibt es noch keine Artikel oder Dateien.";
    for (const entry of materials) {
      const format = materialKinds[entry.kind];
      if (!format) continue;
      const card = materialNode("details",null,"material-card");
      const summary = materialNode("summary");
      applyContentMotif(summary,entry.title,entry.kind);
      summary.append(materialNode("small",format.label),document.createTextNode(entry.title));
      if (adminToken) {
        enableContentDrag(summary,"material",entry);
        enableContentOrder(card,"material",entry,materials);
      }
      card.append(summary);
      if (entry.body) card.append(materialNode("p",entry.body,"material-text"));
      const actions = materialNode("div",null,"actions");
      const message = materialNode("p");
      message.setAttribute("role","status");
      if (entry.kind!=="article") {
        const open = materialNode("button",entry.kind==="image" ? activeCategory==="photovoltaik" ? "Im Bilderbuch ansehen" : "Bild anzeigen" : entry.kind==="pdf" ? "PDF öffnen" : "Präsentation herunterladen","secondary");
        open.type = "button";
        open.onclick = async () => {
          if (entry.kind==="image" && activeCategory==="photovoltaik") {
            openBook(bookImages.findIndex(image=>image.id===entry.id));
            return;
          }
          open.disabled = true;
          message.textContent = "Datei wird geladen …";
          try {
            const {url} = await academy("material_open",{id:entry.id});
            if (current!==materialsVersion) return;
            if (entry.kind==="image") {
              const image = materialNode("img");
              image.alt = entry.title;
              image.src = url;
              card.insertBefore(image,actions);
              open.hidden = true;
            } else {
              const link = materialNode("a",entry.kind==="pdf" ? "PDF im neuen Tab öffnen" : "Präsentation herunterladen");
              link.href = url;
              link.target = "_blank";
              link.rel = "noopener noreferrer";
              open.replaceWith(link);
              link.focus();
            }
            message.textContent = "";
          } catch (error) { message.textContent = error.message; }
          finally { open.disabled = false; }
        };
        actions.append(open);
      }
      if (adminToken) {
        const remove = materialNode("button","Löschen","remove-video");
        remove.type = "button";
        remove.onclick = async () => {
          if (!window.confirm("„"+entry.title+"“ aus der Akademie entfernen?")) return;
          remove.disabled = true;
          try {
            await academy("material_remove",{id:entry.id});
            await loadMaterials();
            status.textContent = "Beitrag wurde entfernt.";
          } catch (error) { message.textContent = error.message; }
          finally { remove.disabled = false; }
        };
        const categoryLabel = materialNode("label","Ordner");
        const categorySelect = materialNode("select");
        for (const [value,name] of Object.entries(categoryNames)) {
          const option = materialNode("option",name);
          option.value = value;
          categorySelect.append(option);
        }
        categorySelect.value = entry.category ?? "gespraech";
        categoryLabel.append(categorySelect);
        const save = materialNode("button","Verschieben","secondary");
        save.type = "button";
        save.onclick = async () => {
          save.disabled = true;
          try {
            await academy("material_category",{id:entry.id,category:categorySelect.value});
            await loadMaterials();
          } catch (error) { message.textContent = error.message; }
          finally { save.disabled = false; }
        };
        const categoryControls = materialNode("div",null,"material-category");
        categoryControls.append(categoryLabel,save);
        const manage = materialNode("div",null,"content-controls");
        const edit = materialNode("button","Ändern","secondary");
        edit.type = "button";
        const editForm = materialNode("form",null,"content-controls");
        editForm.hidden = true;
        const titleLabel = materialNode("label","Titel");
        const title = materialNode("input");
        title.maxLength = 100;
        title.required = true;
        title.value = entry.title;
        titleLabel.append(title);
        const textLabel = materialNode("label",entry.kind==="article" ? "Artikeltext" : "Beschreibung");
        const text = materialNode("textarea");
        text.maxLength = 12000;
        text.rows = 4;
        text.required = entry.kind==="article";
        text.value = entry.body || "";
        textLabel.append(text);
        const update = materialNode("button","Änderungen speichern");
        editForm.append(titleLabel,textLabel,update);
        edit.onclick = () => {
          editForm.hidden = !editForm.hidden;
          if (!editForm.hidden) title.focus();
        };
        editForm.onsubmit = async event => {
          event.preventDefault();
          update.disabled = true;
          try {
            await academy("material_edit",{id:entry.id,title:title.value,text:text.value});
            await loadMaterials();
          } catch (error) { message.textContent = error.message; }
          finally { update.disabled = false; }
        };
        manage.append(edit,categoryControls,remove);
        actions.append(manage,editForm);
      }
      card.append(actions,message);
      list.append(card);
    }
  } catch (error) {
    if (current!==materialsVersion) return;
    if (error.status===401) section.hidden = true;
    else status.textContent = error.message || "Lernmaterial konnte nicht geladen werden.";
  }
}
byId("material-kind").onchange = () => {
  byId("material-file").value = "";
  pendingMaterial = null;
  syncMaterialFields();
};
byId("material-file").onchange = () => { pendingMaterial = null; };
byId("material-form").onsubmit = async event => {
  event.preventDefault();
  if (!adminToken) return;
  const form = event.currentTarget;
  const fields = new FormData(form);
  const kind = fields.get("kind"), title = fields.get("title").trim(), text = fields.get("text").trim();
  const file = byId("material-file").files[0];
  const status = byId("material-admin-status");
  if (!title || (kind==="article" && !text) || (kind!=="article" && (!file?.size || file.size>26214400))) {
    status.textContent = "Bitte prüfe den Titel, Artikeltext oder die ausgewählte Datei (max. 25 MB).";
    return;
  }
  const controls = [...form.elements,byId("admin-logout")];
  controls.forEach(control => { control.disabled = true; });
  try {
    const payload = {kind,title,text,category:fields.get("category")};
    if (kind!=="article") {
      payload.fileName = file.name;
      if (!pendingMaterial || pendingMaterial.file!==file) {
        status.textContent = "Datei wird hochgeladen …";
        const upload = await academy("material_upload",{...payload,size:file.size});
        const client = window.supabase.createClient(base,window.SUPABASE_PUBLISHABLE_KEY);
        const {error} = await client.storage.from("akademie-material").uploadToSignedUrl(upload.path,upload.token,
          file.slice(0,file.size,upload.mime),{contentType:upload.mime});
        if (error) throw error;
        pendingMaterial = {file,path:upload.path};
      }
      payload.path = pendingMaterial.path;
    }
    status.textContent = "Beitrag wird veröffentlicht …";
    await academy("material_publish",payload);
    pendingMaterial = null;
    form.reset();
    byId("material-category").value = activeCategory;
    syncMaterialFields();
    status.textContent = "Beitrag ist für das Team veröffentlicht.";
    await loadMaterials();
  } catch (error) {
    status.textContent = error.message || "Der Beitrag konnte nicht veröffentlicht werden.";
  } finally { controls.forEach(control => { control.disabled = false; }); }
};
syncMaterialFields();

function enableContentDrag(element,kind,entry) {
  element.draggable = true;
  element.title = "Zum Sortieren oder in einen Ordner ziehen";
  element.ondragstart = event => {
    if (!adminToken || movingContent) { event.preventDefault(); return; }
    draggedContent = {kind,entry};
    event.dataTransfer.setData("text/plain",entry.title);
    event.dataTransfer.effectAllowed = "move";
  };
  element.ondragend = clearFolderDrag;
}
function enableContentOrder(target,kind,entry,items) {
  const canDrop = () => adminToken && !movingContent && draggedContent?.kind===kind &&
    contentKey(kind,draggedContent.entry)!==contentKey(kind,entry);
  const position = event => {
    const rect = target.getBoundingClientRect();
    return kind==="video" ? event.clientX>=rect.left+rect.width/2 : event.clientY>=rect.top+rect.height/2;
  };
  target.ondragover = event => {
    if (!canDrop()) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    target.classList.toggle("sort-before",!position(event));
    target.classList.toggle("sort-after",position(event));
  };
  target.ondragleave = event => {
    if (!target.contains(event.relatedTarget)) target.classList.remove("sort-before","sort-after");
  };
  target.ondrop = event => {
    if (!canDrop()) return;
    event.preventDefault();
    const moving = draggedContent.entry;
    const after = position(event);
    clearFolderDrag();
    const remaining = items.filter(item=>contentKey(kind,item)!==contentKey(kind,moving));
    const at = remaining.findIndex(item=>contentKey(kind,item)===contentKey(kind,entry));
    remaining.splice(at+(after ? 1 : 0),0,moving);
    saveContentOrder(kind,remaining);
  };
}
async function saveContentOrder(type,items) {
  if (!adminToken || movingContent) return;
  movingContent = true;
  const status = byId("organize-status");
  status.textContent = "Reihenfolge wird gespeichert …";
  try {
    await academy("reorder",{category:activeCategory,type,keys:items.map(item=>contentKey(type,item))});
    await loadLibrary();
    status.textContent = "Reihenfolge gespeichert.";
  } catch (error) { status.textContent = error.message || "Sortieren fehlgeschlagen."; }
  finally { movingContent = false; }
}
function clearFolderDrag() {
  draggedContent = null;
  document.querySelectorAll(".sort-before,.sort-after").forEach(item=>item.classList.remove("sort-before","sort-after"));
  document.querySelectorAll("[data-category]").forEach(folder=>folder.classList.remove("drop-folder"));
}
async function moveContent({kind,entry},category) {
  if (!adminToken || movingContent) return;
  movingContent = true;
  const status = byId("organize-status");
  status.textContent = "Inhalt wird verschoben …";
  try {
    if (kind==="video") {
      await academy("rename",{title:entry.title,category,...(entry.youtubeId ? {youtubeId:entry.youtubeId} : {path:entry.path})});
      if (playingVideo===entry) closeVideo();
    } else await academy("material_category",{id:entry.id,category});
    await loadLibrary();
    status.textContent = "Verschoben nach „"+categoryNames[category]+"“.";
  } catch (error) { status.textContent = error.message || "Verschieben fehlgeschlagen."; }
  finally { movingContent = false; }
}
const montageId = "8bd1af86-d2f5-4cd6-8679-1b6eb7ea7dcc";
const montagePages = [
  [
    "Vom Wechselrichter zum AC-Schutz",
    "Typischer Stromweg: PV-Module → Wechselrichter → AC-Leitung → Schutzgeräte → Zählerschrank → Haus und Stromnetz.",
    [
      [
        "Wechselrichter",
        "Wandelt den Gleichstrom aus den PV-Modulen in Wechselstrom für Haus und Netz um."
      ],
      [
        "AC-Leitung",
        "Verbindet den Wechselrichter mit der Unterverteilung oder dem Zählerschrank."
      ],
      [
        "Leitungsschutzschalter (LS)",
        "Schaltet bei Überlast oder Kurzschluss ab und schützt dadurch die Leitung."
      ],
      [
        "Fehlerstromschutz (RCD/FI)",
        "Erkennt Fehlerströme und kann den betroffenen Stromkreis abschalten."
      ],
      [
        "AC-Überspannungsschutz (SPD)",
        "Begrenzt Überspannungen, etwa durch Blitzereignisse oder Schaltvorgänge."
      ]
    ]
  ],
  [
    "Netzanschluss, Zähler und Steuerung",
    "Hier geht es darum, wie die Anlage mit dem Netz verbunden ist und wie Strombezug und Einspeisung erfasst werden.",
    [
      [
        "Netz- und Anlagenschutz (NA-Schutz)",
        "Überwacht Spannung und Frequenz und trennt die Anlage bei Netzproblemen."
      ],
      [
        "Zählerschrank",
        "Bündelt Zähler, Schutzgeräte und Anschlusskomponenten."
      ],
      [
        "Zweirichtungszähler",
        "Erfasst getrennt, wie viel Strom aus dem Netz bezogen und wie viel eingespeist wird."
      ],
      [
        "Smart Meter / intelligentes Messsystem (iMSys)",
        "Digitales Messsystem mit Kommunikationseinheit für die Übermittlung von Messdaten."
      ],
      [
        "Steuerbox / Steuertechnik",
        "Ermöglicht je nach Anlage die vom Netzbetreiber vorgegebene Leistungssteuerung."
      ]
    ]
  ],
  [
    "Hauptleitung, Erdung und Verteilung",
    "Diese Bauteile schützen die Hauptleitung und verteilen den Strom im Gebäude.",
    [
      [
        "SLS-Schalter",
        "Selektiver Hauptleitungsschutzschalter im Zählerschrank. Er schützt die Hauptleitung und ermöglicht das Freischalten der Kundenanlage."
      ],
      [
        "Hauptleitungsabzweigklemme",
        "Verteilt die Hauptleitung auf die vorgesehenen Strompfade."
      ],
      [
        "Potenzialausgleich / Schutzleiter (PE)",
        "Verbindet leitfähige Teile mit dem Schutz- und Erdungssystem."
      ],
      [
        "Erdungsanlage",
        "Leitet Fehler- und Blitzströme ins Erdreich und bildet einen Bezugspunkt für Schutzmaßnahmen."
      ],
      [
        "Unterverteilung",
        "Verteilt Wechselstrom auf die Stromkreise und nimmt Schutzgeräte auf."
      ]
    ]
  ],
  [
    "Freischaltung, Speicher und Zusatztechnik",
    "Speicher, Ersatzstrom, Wallbox und Energiemanagement sind je nach Anlage zusätzliche Komponenten.",
    [
      [
        "AC-Trennstelle / Freischaltung",
        "Ermöglicht, den Wechselrichter auf der Wechselstromseite vom Netz zu trennen."
      ],
      [
        "Energiemeter des Wechselrichters",
        "Misst den Leistungsfluss am Netzanschluss und liefert Daten für Regelung und Energiemanagement."
      ],
      [
        "Batteriespeicher",
        "Speichert überschüssige PV-Energie für die spätere Nutzung."
      ],
      [
        "Backup- oder Ersatzstrombox",
        "Versorgt bei einem Stromausfall ausgewählte Verbraucher, sofern die Anlage dafür ausgelegt ist."
      ],
      [
        "Wallbox / Energiemanagement",
        "Kann PV-Überschuss gezielt für das Laden eines E-Autos und für andere steuerbare Verbraucher nutzen."
      ]
    ]
  ]
];
function bookPagesFor(images) {
  return images.flatMap(entry=>entry.id===montageId ?
    montagePages.map(([heading,intro,components],part)=>({...entry,chapter:{heading,intro,components,part}})) : [entry]);
}
function renderMontageChapter(chapter) {
  const reading = byId("pv-book-reading");
  reading.replaceChildren();
  reading.hidden = !chapter;
  if (!chapter) return;
  reading.append(materialNode("p","PV AC Montage · "+(chapter.part+1)+" von "+montagePages.length,"reading-kicker"),
    materialNode("h3",chapter.heading),materialNode("p",chapter.intro));
  const list = materialNode("ol",null,"montage-components");
  list.start = chapter.part*5+1;
  for (const [title,description] of chapter.components) {
    const item = materialNode("li");
    item.append(materialNode("strong",title),materialNode("p",description));
    list.append(item);
  }
  reading.append(list);
  if (chapter.part===montagePages.length-1) reading.append(materialNode("p",
    "AC-Arbeiten gehören in die Hände einer qualifizierten Elektrofachkraft oder eines eingetragenen Installationsunternehmens.","montage-note"));
}
const pvBook = byId("pv-book");
function setBookZoom(zoomed) {
  const button = byId("pv-book-zoom");
  const sheet = byId("pv-book-sheet");
  sheet.classList.toggle("is-zoomed",zoomed);
  button.setAttribute("aria-pressed",String(zoomed));
  button.textContent = zoomed ? "Ganze Seite" : "Vergrößern";
  if (!zoomed) { sheet.scrollLeft=0; sheet.scrollTop=0; }
}
byId("pv-book-zoom").onclick = event => setBookZoom(event.currentTarget.getAttribute("aria-pressed")!=="true");
async function showBookPage(index) {
  if (index<0 || index>=bookImages.length) return;
  const current = ++bookVersion;
  bookIndex = index;
  setBookZoom(false);
  byId("pv-book-zoom").disabled = true;
  const page = bookImages[index];
  renderMontageChapter(page.chapter);
  const image = byId("pv-book-image");
  const original = byId("pv-book-original");
  const status = byId("pv-book-status");
  image.hidden = true;
  image.removeAttribute("src");
  original.hidden = true;
  original.removeAttribute("href");
  byId("pv-book-page-title").textContent = page.title;
  byId("pv-book-caption").textContent = page.body || "";
  byId("pv-book-prev").disabled = index===0;
  byId("pv-book-next").disabled = index===bookImages.length-1;
  byId("pv-book-count").textContent = (index+1)+" / "+bookImages.length;
  status.textContent = page.chapter ? "" : "Bild wird geladen …";
  try {
    const {url} = await academy("material_open",{id:page.id});
    if (current!==bookVersion) return;
    original.href = url;
    original.hidden = false;
    if (page.chapter) return;
    image.alt = page.title;
    image.onload = () => { if (current===bookVersion) { image.hidden=false; byId("pv-book-zoom").disabled=false; status.textContent=""; } };
    image.onerror = () => { if (current===bookVersion) status.textContent="Bild konnte nicht angezeigt werden."; };
    image.src = url;
  } catch (error) {
    if (current===bookVersion) status.textContent = error.message || "Bild konnte nicht geladen werden.";
  }
}
function openBook(index=0) {
  if (!bookImages.length) return;
  if (!pvBook.open) pvBook.showModal();
  showBookPage(Math.max(0,index));
}
byId("pv-book-open").onclick = () => openBook();
byId("pv-book-close").onclick = () => pvBook.close();
byId("pv-book-prev").onclick = () => showBookPage(bookIndex-1);
byId("pv-book-next").onclick = () => showBookPage(bookIndex+1);
pvBook.addEventListener("close",()=>{ bookVersion++; byId("pv-book-image").removeAttribute("src"); });
pvBook.addEventListener("keydown",event=>{
  if (event.key==="ArrowLeft") showBookPage(bookIndex-1);
  if (event.key==="ArrowRight") showBookPage(bookIndex+1);
});
document.querySelectorAll("[data-category]").forEach(button => {
  const validDrop = () => adminToken && draggedContent && (draggedContent.entry.category ?? "gespraech")!==button.dataset.category;
  button.ondragover = event => {
    if (!validDrop()) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    button.classList.add("drop-folder");
  };
  button.ondragleave = () => button.classList.remove("drop-folder");
  button.ondrop = event => {
    if (!validDrop()) return;
    event.preventDefault();
    const item = draggedContent;
    clearFolderDrag();
    moveContent(item,button.dataset.category);
  };
  button.onclick = () => {
    if (button.dataset.category===activeCategory) return;
    activeCategory = button.dataset.category;
    document.querySelectorAll("[data-category]").forEach(tab=>tab.setAttribute("aria-pressed",String(tab===button)));
    byId("upload-category").value = activeCategory;
    byId("material-category").value = activeCategory;
    closeVideo();
    loadLibrary();
    byId("library-title").focus();
  };
});
loadLibrary();
