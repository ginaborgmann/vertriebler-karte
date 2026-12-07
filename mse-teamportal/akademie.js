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
  byId("academy-organizer").hidden = !signedIn;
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
const categoryIcons = {crm:"🗂️",gespraech:"🎙️",photovoltaik:"☀️"};
const contentTypeIcons = {video:"🎬",article:"📰",image:"🖼️",pdf:"📄",slides:"📊"};
const crmIcons = {
  "no-interest":"❌",qualification:"⁉️","open-lead":"🔎",call:"📞",
  route:"🗺️",mail:"📬",calendar:"📅",contact:"👤",
};
const titleIcons = {
  gespraech:[
    [/^leitfaden\b/,"🧶"],[/^warum\b/,"🥇"],[/^key\s?facts\b/,"ℹ️"],
    [/vorteile/,"⭐"],[/farbenlehre/,"🎨"],[/einwand|vorwand/,"💬"],
  ],
  photovoltaik:[
    [/e-auto/,"🚗"],[/förderung/,"💶"],[/wärmepumpe/,"🌡️"],[/speicher/,"🔋"],
    [/dacharten|dacheindeckung/,"🏠"],[/montage/,"🛠️"],
    [/autarkie/,"⚡"],[/14a/,"🔌"],
  ],
};
const pvIcons = {"solar-cell":"🔲","roof-pv":"🏡",sun:"☀️"};
function contentIcon(title,kind,category) {
  const match=titleIcons[category]?.find(([pattern])=>pattern.test(title.trim().toLocaleLowerCase("de")));
  const motif=category==="crm" ? crmIcons[crmMotif(title,kind)] :
    category==="photovoltaik" ? pvIcons[pvMotif(title,kind)] : "";
  return match?.[1] || motif || contentTypeIcons[kind] || "📚";
}
function setIconLabel(node,label,icon,replaceExisting=false) {
  const existing=label.match(/^(\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)*)\s+(.+)$/su);
  const mark=document.createElement("span");
  mark.setAttribute("aria-hidden","true");
  mark.textContent=(replaceExisting ? icon : existing?.[1] || icon)+"\u00a0";
  node.replaceChildren(mark,document.createTextNode(existing?.[2] || label));
}
function setContentLabel(node,title,kind,category=activeCategory) {
  const storageLesson=category==="photovoltaik" && /\bpv-anlage und speicher rechnen\b/i.test(title);
  setIconLabel(node,title,contentIcon(title,kind,category),storageLesson);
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
  setContentLabel(byId("player-title"),video.title,"video");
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
    setContentLabel(editing.title,saved,"video",category);
    applyContentMotif(editing.title.parentElement,saved,"video");
    rename.setAttribute("aria-label","Video verwalten: "+saved);
    if (playingVideo===video) {
      setContentLabel(byId("player-title"),saved,"video",category);
      const frame = byId("youtube-player").firstElementChild;
      if (frame) frame.title = saved;
    }
    closeRename();
    if (category!==activeCategory) await loadLibrary();
    loadLearningPath();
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
    loadLearningPath();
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
  setIconLabel(byId("library-title"),categoryNames[activeCategory]+" · Schulungsvideos",categoryIcons[activeCategory]);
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
      setContentLabel(title,video.title,"video");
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
    loadLearningPath();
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
    loadLearningPath();
    await loadLibrary();
  } catch (error) {
    libraryStatus(error.message || "Abmelden fehlgeschlagen. Bitte versuche es erneut.");
  } finally { button.disabled = false; }
};
window.addEventListener("storage",event => {
  if (event.key!==employeeKey) return;
  byId("employee-logout").hidden = !employeeToken();
  if (!adminToken) { closeVideo(); loadLibrary(); }
  loadLearningPath();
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
  if (!pvBook.open) bookImages = [];
  byId("pv-book-open").hidden = true;
  list.replaceChildren();
  if (section.hidden) return;
  status.textContent = "Lernmaterial wird geladen …";
  try {
    const result = await academy("materials",{category:activeCategory});
    const materials = orderedContent(result.materials.filter(entry=>(entry.category ?? "gespraech")===activeCategory),result.order,"material");
    if (current!==materialsVersion) return;
    const folderImages = activeCategory==="photovoltaik" ? materials.filter(entry=>entry.kind==="image") : [];
    if (!pvBook.open) bookImages = folderImages;
    byId("pv-book-open").hidden = !folderImages.length;
    byId("pv-book-open").onclick = () => openBook(0,folderImages);
    status.textContent = materials.length ? "" : "In diesem Ordner gibt es noch keine Artikel oder Dateien.";
    for (const entry of materials) {
      const format = materialKinds[entry.kind];
      if (!format) continue;
      const card = materialNode("details",null,"material-card");
      const summary = materialNode("summary");
      applyContentMotif(summary,entry.title,entry.kind);
      const titleLabel = materialNode("span");
      setContentLabel(titleLabel,entry.title,entry.kind);
      summary.append(materialNode("small",format.label),titleLabel);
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
            openBook(folderImages.findIndex(image=>image.id===entry.id),folderImages);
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
            loadLearningPath();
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
            loadLearningPath();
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
            loadLearningPath();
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
    loadLearningPath();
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
    loadLearningPath();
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
    loadLearningPath();
    await loadLibrary();
    status.textContent = "Verschoben nach „"+categoryNames[category]+"“.";
  } catch (error) { status.textContent = error.message || "Verschieben fehlgeschlagen."; }
  finally { movingContent = false; }
}
const pvBook = byId("pv-book");
const lens = byId("pv-book-lens");
const lensImage = byId("pv-book-lens-image");
const bookSheet = byId("pv-book-sheet");
function setBookLens(enabled) {
  const button = byId("pv-book-zoom");
  bookSheet.classList.toggle("lens-enabled",enabled);
  button.setAttribute("aria-pressed",String(enabled));
  button.textContent = enabled ? "Lupe aus" : "Lupe";
  lens.hidden = !enabled;
  if (!enabled) { lensImage.removeAttribute("src"); return; }
  const rect = byId("pv-book-image").getBoundingClientRect();
  positionBookLens(rect.left+rect.width/2,rect.top+rect.height/2);
}
function positionBookLens(clientX,clientY) {
  const image = byId("pv-book-image");
  if (image.hidden || !image.naturalWidth || !bookSheet.classList.contains("lens-enabled")) return;
  const frame = image.getBoundingClientRect();
  if (!frame.width || !frame.height) return;
  const sheet = bookSheet.getBoundingClientRect();
  const fit = Math.min(frame.width/image.naturalWidth,frame.height/image.naturalHeight);
  const width = image.naturalWidth*fit, height = image.naturalHeight*fit;
  const left = frame.left+(frame.width-width)/2, top = frame.top+(frame.height-height)/2;
  const x = Math.max(0,Math.min(width,clientX-left));
  const y = Math.max(0,Math.min(height,clientY-top));
  lens.hidden = false;
  const size = lens.offsetWidth;
  lens.style.left = Math.max(0,Math.min(sheet.width-size,left-sheet.left+x-size/2))+"px";
  lens.style.top = Math.max(0,Math.min(sheet.height-size,top-sheet.top+y-size/2))+"px";
  const factor = 2.8;
  const inner = lens.clientWidth/2;
  lensImage.style.width = width*factor+"px";
  lensImage.style.height = height*factor+"px";
  lensImage.style.transform = "translate("+(inner-x*factor)+"px,"+(inner-y*factor)+"px)";
  const source = image.currentSrc || image.src;
  if (lensImage.src!==source) lensImage.src = source;
}
byId("pv-book-zoom").onclick = event => setBookLens(event.currentTarget.getAttribute("aria-pressed")!=="true");
bookSheet.addEventListener("pointermove",event=>positionBookLens(event.clientX,event.clientY));
bookSheet.addEventListener("pointerdown",event=>{
  if (!bookSheet.classList.contains("lens-enabled")) return;
  positionBookLens(event.clientX,event.clientY);
  if (event.pointerType!=="mouse") bookSheet.setPointerCapture(event.pointerId);
});
bookSheet.addEventListener("pointerleave",event=>{ if (event.pointerType==="mouse") lens.hidden=true; });
async function showBookPage(index) {
  if (index<0 || index>=bookImages.length) return;
  const current = ++bookVersion;
  bookIndex = index;
  setBookLens(false);
  byId("pv-book-zoom").disabled = true;
  const page = bookImages[index];
  const image = byId("pv-book-image");
  const original = byId("pv-book-original");
  const status = byId("pv-book-status");
  image.hidden = true;
  image.removeAttribute("src");
  original.hidden = true;
  original.removeAttribute("href");
  setContentLabel(byId("pv-book-page-title"),page.title,"image","photovoltaik");
  byId("pv-book-caption").textContent = page.body || "";
  byId("pv-book-prev").disabled = index===0;
  byId("pv-book-next").disabled = index===bookImages.length-1;
  byId("pv-book-count").textContent = (index+1)+" / "+bookImages.length;
  status.textContent = "Bild wird geladen …";
  try {
    const {url} = await academy("material_open",{id:page.id});
    if (current!==bookVersion) return;
    image.alt = page.title;
    image.onload = () => { if (current===bookVersion) { image.hidden=false; byId("pv-book-zoom").disabled=false; status.textContent=""; } };
    image.onerror = () => { if (current===bookVersion) status.textContent="Bild konnte nicht angezeigt werden."; };
    image.src = url;
    original.href = url;
    original.hidden = false;
  } catch (error) {
    if (current===bookVersion) status.textContent = error.message || "Bild konnte nicht geladen werden.";
  }
}
function openBook(index=0,images=bookImages) {
  bookImages=images;
  if (!bookImages.length) return;
  if (!pvBook.open) pvBook.showModal();
  showBookPage(Math.max(0,index));
}
byId("pv-book-open").onclick = () => openBook();
byId("pv-book-close").onclick = () => pvBook.close();
byId("pv-book-prev").onclick = () => showBookPage(bookIndex-1);
byId("pv-book-next").onclick = () => showBookPage(bookIndex+1);
pvBook.addEventListener("close",()=>{ setBookLens(false); bookVersion++; byId("pv-book-image").removeAttribute("src"); });
pvBook.addEventListener("keydown",event=>{
  if (event.key==="ArrowLeft") showBookPage(bookIndex-1);
  if (event.key==="ArrowRight") showBookPage(bookIndex+1);
});
document.querySelectorAll("[data-category]").forEach(button => {
  const category=button.dataset.category;
  setIconLabel(button,categoryNames[category],categoryIcons[category]);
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

const curriculum=[
  {category:"gespraech",title:"Terminierung",intro:"Beginne mit dem Leitfaden. Danach lernst du, wie du My Solar Express und die Vorteile erklärst und im Gespräch mit Einwänden umgehst.",sequence:[/^leitfaden\b/,/^warum\b/,/^keyfacts\b/,/deine vorteile/,/farbenlehre/,/einwand|vorwand/]},
  {category:"crm",title:"CRM",intro:"Gehe den Ablauf vom Posteingang über den Erstkontakt bis zur Terminbestätigung durch.",sequence:[/posteingang/,/lead öffnen|qualifizier/,/nicht erreicht|rückruf/,/kein interesse/,/routenplaner/,/termin eintragen|bestätig/]},
  {category:"photovoltaik",title:"PV Wissen",intro:"Starte mit den Grundlagen und den Dacharten. Rechne danach in zwei Teilen vom Jahresstrombedarf zur PV-Anlage mit Speicher. Anschließend geht es um Montage, Eigenversorgung und Förderung.",sequence:[/grundlagen|aufbau/,/solarzelle/,/sonn?en?energie|sonnenergie/,/dacharten/,/dacheindeckung/,/teil 1.*e-auto/,/teil 2.*pv-anlage/,/montage/,/autarkie/,/14a/,/förderung/]},
];
let learningRevision=0;
let learningObserver;
let learningPdfTasks=[];
let learningPdfModule;
const pdfPackage="https://cdn.jsdelivr.net/npm/pdfjs-dist@5.7.284/";
const pdfLibrary=pdfPackage+"legacy/build/";
function learningStepRank(chapter,title) {
  const match=chapter.sequence.findIndex(rule=>rule.test(title.trim().toLocaleLowerCase("de")));
  return match<0 ? chapter.sequence.length : match;
}
function learningEntries(chapter,materials,videos) {
  const category=chapter.category;
  const documents=orderedContent(materials.materials.filter(entry=>(entry.category ?? "gespraech")===category && materialKinds[entry.kind]),materials.order,"material");
  const films=orderedContent(videos.videos.filter(entry=>(entry.category ?? "gespraech")===category),videos.order,"video");
  const items=[...documents.map(entry=>({kind:"material",entry})),...films.map(entry=>({kind:"video",entry}))]
    .sort((a,b)=>learningStepRank(chapter,a.entry.title)-learningStepRank(chapter,b.entry.title));
  for (const [kind,entries,order] of [["material",documents,materials.order],["video",films,videos.order]]) {
    if (!order?.length) continue;
    let index=0;
    for (const item of items) if (item.kind===kind) item.entry=entries[index++];
  }
  return items;
}
function learningAnchor(kind,entry) {
  return "lern-"+kind+"-"+Array.from(contentKey(kind,entry),char=>/[A-Za-z0-9-]/.test(char) ? char : "_"+char.codePointAt(0).toString(16)+"_").join("");
}
function learningLink(label,target) {
  const link=materialNode("a",label);
  link.href="#"+target;
  return link;
}
function externalLearningLink(label,url) {
  const link=materialNode("a",label);
  link.href=url;
  link.target="_blank";
  link.rel="noopener noreferrer";
  return link;
}
function approachLearningNode(node,callback) {
  if (!learningObserver) {callback();return;}
  node.onLearningVisible=callback;
  learningObserver.observe(node);
}
function getLearningPdfModule() {
  if (!learningPdfModule) {
    learningPdfModule=import(pdfLibrary+"pdf.min.mjs").then(pdf=>{
      pdf.GlobalWorkerOptions.workerSrc=pdfLibrary+"pdf.worker.min.mjs";
      return pdf;
    }).catch(error=>{learningPdfModule=null;throw error;});
  }
  return learningPdfModule;
}
async function renderLearningPdfPage(pdf,number,slot,title,revision) {
  if (revision!==learningRevision) return;
  try {
    const page=await pdf.getPage(number);
    if (revision!==learningRevision) return;
    const natural=page.getViewport({scale:1});
    const width=Math.min(1550,Math.max(800,(slot.clientWidth || 800)*Math.min(devicePixelRatio || 1,1.8)));
    const viewport=page.getViewport({scale:width/natural.width});
    const canvas=materialNode("canvas");
    canvas.width=Math.ceil(viewport.width);
    canvas.height=Math.ceil(viewport.height);
    canvas.setAttribute("role","img");
    canvas.setAttribute("aria-label",title+" · Seite "+number);
    await page.render({canvasContext:canvas.getContext("2d"),viewport}).promise;
    if (revision===learningRevision) {
      slot.classList.add("learning-pdf-ready");
      slot.style.removeProperty("aspect-ratio");
      slot.replaceChildren(canvas);
    }
    page.cleanup();
  } catch {
    if (revision===learningRevision) slot.textContent="Diese Seite kann hier gerade nicht angezeigt werden. Das Original findest du oberhalb.";
  }
}
async function renderLearningPdf(entry,url,holder,revision) {
  const library=await getLearningPdfModule();
  if (revision!==learningRevision) return;
  const task=library.getDocument({
    url,disableRange:true,isEvalSupported:false,
    cMapUrl:pdfPackage+"cmaps/",cMapPacked:true,
    standardFontDataUrl:pdfPackage+"standard_fonts/",
    wasmUrl:pdfPackage+"wasm/",
  });
  learningPdfTasks.push(task);
  const pdf=await task.promise;
  if (revision!==learningRevision) return;
  const first=await pdf.getPage(1);
  if (revision!==learningRevision) return;
  const format=first.getViewport({scale:1});
  const pages=materialNode("div",null,"learning-pdf-pages");
  holder.replaceChildren(pages);
  for (let number=1;number<=pdf.numPages;number++) {
    const slot=materialNode("div","Seite "+number+" wird beim Scrollen geladen …","learning-pdf-page");
    slot.style.aspectRatio=format.width+" / "+format.height;
    pages.append(slot);
    approachLearningNode(slot,()=>renderLearningPdfPage(pdf,number,slot,entry.title,revision));
  }
}
function attachLearningMaterial(entry,card,images,revision) {
  if (entry.kind==="article") return;
  const media=materialNode("div",null,"learning-media");
  const status=materialNode("p","Datei wird geladen …");
  const actions=materialNode("div",null,"actions learning-media-actions");
  status.setAttribute("role","status");
  media.append(actions,status);
  card.append(media);
  async function load() {
    try {
      const {url,previewUrl}=await academy("material_open",{id:entry.id});
      if (revision!==learningRevision) return;
      const link=externalLearningLink(entry.kind==="pdf" ? "PDF im neuen Tab öffnen" : entry.kind==="image" ? "Bild in Originalgröße öffnen" : "Präsentation öffnen",url);
      actions.replaceChildren(link);
      const pdfUrl=entry.kind==="pdf" ? url : previewUrl;
      if (pdfUrl) {
        if (previewUrl) actions.append(externalLearningLink("PDF-Vorschau im neuen Tab öffnen",previewUrl));
        const pages=materialNode("div");
        media.append(pages);
        try {await renderLearningPdf(entry,pdfUrl,pages,revision);}
        catch {
          if (revision!==learningRevision) return;
          status.textContent="Falls die Vorschau leer bleibt, öffne das PDF über den Link.";
          const frame=materialNode("iframe",null,"learning-pdf-fallback");
          frame.title=entry.title;
          frame.src=pdfUrl;
          pages.replaceChildren(frame);
        }
        return;
      }
      if (entry.kind==="image") {
        const img=materialNode("img");
        img.alt=entry.title;
        img.decoding="async";
        img.onerror=()=>{status.textContent="Das Bild konnte nicht angezeigt werden.";}
        img.src=url;
        media.append(img);
        if (images.length) {
          const book=materialNode("button","Mit Lupe im Bilderbuch ansehen","secondary");
          book.type="button";
          book.onclick=()=>openBook(images.indexOf(entry),images);
          actions.append(book);
        }
      }
    } catch (error) {
      if (revision!==learningRevision) return;
      status.textContent=error.message || "Die Datei konnte nicht geladen werden.";
      const retry=materialNode("button","Erneut laden","secondary");
      retry.type="button";
      retry.onclick=()=>{retry.remove();status.textContent="Datei wird geladen …";load();};
      actions.replaceChildren(retry);
      return;
    } finally {
      if (revision===learningRevision && status.textContent==="Datei wird geladen …") status.textContent="";
    }
  }
  approachLearningNode(card,load);
}
function attachLearningVideo(entry,card,revision) {
  const host=materialNode("div",null,"learning-video");
  const stage=materialNode("div",null,"learning-video-stage");
  const status=materialNode("p","Video wird beim Scrollen geladen …","learning-video-status");
  status.setAttribute("role","status");
  stage.append(status);
  host.append(stage);
  card.append(host);
  if (typeof entry.youtubeId==="string" && /^[A-Za-z0-9_-]{11}$/.test(entry.youtubeId)) {
    host.append(externalLearningLink("Auf YouTube ansehen","https://www.youtube.com/watch?v="+entry.youtubeId));
    approachLearningNode(stage,()=>{
      if (revision!==learningRevision) return;
      const frame=materialNode("iframe");
      frame.title=entry.title;
      frame.referrerPolicy="strict-origin-when-cross-origin";
      frame.allowFullscreen=true;
      frame.allow="encrypted-media; picture-in-picture; fullscreen";
      frame.src="https://www.youtube-nocookie.com/embed/"+entry.youtubeId;
      stage.replaceChildren(frame);
    });
    return;
  }
  async function loadVideo() {
    status.textContent="Video wird geladen …";
    stage.replaceChildren(status);
    try {
      const {url}=await academy("play",{path:entry.path});
      if (revision!==learningRevision) return;
      const player=materialNode("video");
      player.controls=true;
      player.playsInline=true;
      player.preload="none";
      player.setAttribute("aria-label",entry.title);
      player.onerror=()=>showRetry("Das Video konnte nicht abgespielt werden.");
      player.src=url;
      stage.replaceChildren(player);
    } catch (error) {
      showRetry(error.message || "Das Video konnte nicht geladen werden.");
    }
  }
  function showRetry(message) {
    if (revision!==learningRevision) return;
    status.textContent=message;
    const retry=materialNode("button","Video erneut laden","secondary");
    retry.type="button";
    retry.onclick=loadVideo;
    stage.replaceChildren(status,retry);
  }
  approachLearningNode(stage,loadVideo);
}
function learningOverviewLink() {
  const link=learningLink("↑ Zur Akademie-Übersicht","lernuebersicht");
  link.className="learning-back";
  return link;
}
function applyLearningRoute() {
  const anchor=location.hash.slice(1);
  const target=anchor ? document.getElementById(anchor) : null;
  const selected=target?.closest(".learning-chapter");
  byId("lernuebersicht").hidden=Boolean(selected);
  byId("academy-intro").hidden=Boolean(selected);
  for (const chapter of byId("learning-chapters").children) chapter.hidden=chapter!==selected;
  if (target && (selected || anchor==="lernuebersicht" || anchor==="admin")) {
    if (selected || anchor==="lernuebersicht") target.focus({preventScroll:true});
    target.scrollIntoView({block:"start"});
  }
}
window.addEventListener("hashchange",applyLearningRoute);
function renderLearningChapter(chapter,items,revision) {
  const id="lern-"+chapter.category;
  const group=materialNode("div",null,"learning-outline-group");
  const toc=materialNode("ol");
  const categoryLink=learningLink("",id);
  setIconLabel(categoryLink,chapter.title,categoryIcons[chapter.category]);
  categoryLink.className="learning-category-link";
  group.append(categoryLink,toc);
  const section=materialNode("section",null,"panel learning-chapter");
  section.id=id;
  section.tabIndex=-1;
  section.hidden=true;
  const heading=materialNode("h2");
  setIconLabel(heading,chapter.title,categoryIcons[chapter.category]);
  heading.id=id+"-titel";
  section.setAttribute("aria-labelledby",heading.id);
  const chapterHeader=materialNode("div",null,"learning-heading-row");
  chapterHeader.append(heading,learningOverviewLink());
  section.append(chapterHeader,materialNode("p",chapter.intro));
  const images=chapter.category==="photovoltaik" ? items.filter(item=>item.entry.kind==="image").map(item=>item.entry) : [];
  for (const {kind,entry} of items) {
    const anchor=learningAnchor(kind,entry);
    const li=materialNode("li");
    const iconKind=kind==="video" ? "video" : entry.kind;
    const link=learningLink("",anchor);
    setContentLabel(link,entry.title,iconKind,chapter.category);
    li.append(link);
    toc.append(li);
    const card=materialNode("article",null,"learning-card");
    card.id=anchor;
    card.tabIndex=-1;
    const type=kind==="video" ? "Video" : materialKinds[entry.kind].label;
    const title=materialNode("h3");
    setContentLabel(title,entry.title,iconKind,chapter.category);
    title.id=anchor+"-titel";
    card.setAttribute("aria-labelledby",title.id);
    const titleBlock=materialNode("div");
    const cardHeader=materialNode("div",null,"learning-heading-row");
    titleBlock.append(materialNode("span",type,"learning-type"),title);
    cardHeader.append(titleBlock,learningOverviewLink());
    card.append(cardHeader);
    if (entry.body) card.append(materialNode("p",entry.body,"material-text"));
    section.append(card);
    if (kind==="video") attachLearningVideo(entry,card,revision);
    else attachLearningMaterial(entry,card,images,revision);
  }
  section.append(learningOverviewLink());
  byId("learning-outline").append(group);
  byId("learning-chapters").append(section);
}
async function loadLearningPath() {
  const revision=++learningRevision;
  const status=byId("learning-status");
  learningObserver?.disconnect();
  for (const task of learningPdfTasks) task.destroy().catch(()=>{});
  learningPdfTasks=[];
  byId("learning-outline").replaceChildren();
  byId("learning-chapters").replaceChildren();
  byId("lernuebersicht").hidden=false;
  byId("academy-intro").hidden=false;
  if (!employeeToken()) {status.textContent="Melde dich im Portal an, um den Lernpfad zu sehen.";return;}
  if ("IntersectionObserver" in window) {
    learningObserver=new IntersectionObserver(entries=>{
      for (const {target,isIntersecting} of entries) {
        if (!isIntersecting || revision!==learningRevision) continue;
        learningObserver.unobserve(target);
        target.onLearningVisible();
        delete target.onLearningVisible;
      }
    },{rootMargin:"850px 0px"});
  }
  status.textContent="Die Akademie wird geladen …";
  const results=await Promise.allSettled(curriculum.map(async chapter=>{
    const params={category:chapter.category};
    const [materials,videos]=await Promise.all([academy("materials",params),academy("list",params)]);
    return {chapter,items:learningEntries(chapter,materials,videos)};
  }));
  if (revision!==learningRevision) return;
  for (const result of results) {
    if (result.status==="fulfilled" && result.value.items.length) renderLearningChapter(result.value.chapter,result.value.items,revision);
  }
  status.textContent=results.some(result=>result.status==="rejected") ? "Ein Teil des Lernpfads konnte nicht geladen werden. Lade die Seite erneut." :
    byId("learning-chapters").childElementCount ? "" : "In der Akademie sind noch keine Lerninhalte.";
  applyLearningRoute();
}
document.addEventListener("DOMContentLoaded",async()=>{
  if (await window.portalReady) loadLearningPath();
});
