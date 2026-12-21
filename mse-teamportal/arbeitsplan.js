"use strict";

const byId = id => document.getElementById(id);
const portal = window.SUPABASE_URL+"/functions/v1/pausemanager";
const schedule = window.SUPABASE_URL+"/functions/v1/arbeitsplan";
const employeeKey = "employee_portal_session";
const today = new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Berlin"}).format(new Date());
const monthName = new Intl.DateTimeFormat("de-DE",{month:"long",year:"numeric",timeZone:"UTC"});
const longDate = new Intl.DateTimeFormat("de-DE",{weekday:"long",day:"numeric",month:"long",timeZone:"UTC"});
const weekday = new Intl.DateTimeFormat("de-DE",{weekday:"short",timeZone:"UTC"});
const editor = byId("editor");
let month = shiftMonth(today.slice(0,7),1);
let adminToken = "";
let accounts = [];
let selectedPerson = "";
let visibleEntries = [];
let draggingShift = null;
let dropHighlight = null;
let dragSaving = false;
const personOrder = ["faris","fatma","sascha"];
const defaultPersonColors = {faris:"#72d7e8",fatma:"#f5a6c8",sascha:"#ffd183",olga:"#a4df9f"};
const personPalette = ["#9fc9f7","#e8b8fb","#f7ac93","#82dfc4","#e0dc90","#dcbda7"];
const shiftPresets = new Map([
  ["frühschicht",["08:30","17:00"]],["spätschicht",["11:30","20:00"]],
  ["kurzschicht vormittags",["09:00","13:00"]],["kurzschicht abends",["16:00","20:00"]],
  ["samstagsschicht",["10:00","16:00"]],
]);
let copiedWeek = null;
const markedEntries = new Map();
let marking = false;
let bulkSaving = false;
let activeWeekMenu = null;
let pastingWeek = false;
let loadedMonth = "";
let pdfLibrary;
let exportingPdf = false;
let editing = null;
let seriesMode = false;
let generation = 0;
let savedMessage = "";

function monthDate(value) { return new Date(value+"-01T00:00:00Z"); }
function shiftMonth(value,delta) {
  const date = monthDate(value);
  date.setUTCMonth(date.getUTCMonth()+delta);
  return date.toISOString().slice(0,7);
}
function storedToken() {
  try { return window.portalSession?.generalToken() || localStorage.getItem(employeeKey) || ""; } catch { return ""; }
}
function node(tag,text,className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}
async function request(endpoint,body) {
  const response = await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data = await response.json();
  if (!response.ok || data.error) {
    const error = new Error(data.error || "Die Anfrage ist fehlgeschlagen.");
    error.status = response.status;
    throw error;
  }
  return data;
}
function planRequest(action,body={}) {
  return request(schedule,{action,token:adminToken || storedToken(),...body});
}
function addDays(date,days) {
  return new Date(date.getTime()+days*86400000);
}
function isoDay(date) { return date.toISOString().slice(0,10); }
function mondayOf(date) { return addDays(date,-((date.getUTCDay()+6)%7)); }
function easterSunday(year) {
  const a=year%19, b=Math.floor(year/100), c=year%100;
  const d=Math.floor(b/4), e=b%4, f=Math.floor((b+8)/25), g=Math.floor((b-f+1)/3);
  const h=(19*a+b-d-g+15)%30, i=Math.floor(c/4), k=c%4;
  const l=(32+2*e+2*i-h-k)%7, m=Math.floor((a+11*h+22*l)/451);
  const day=h+l-7*m+114;
  return new Date(Date.UTC(year,Math.floor(day/31)-1,day%31+1));
}
function holidaysForMonth(value) {
  const year=Number(value.slice(0,4)), easter=easterSunday(year);
  const holidays=[
    [year+"-01-01","Neujahr"],[year+"-05-01","Tag der Arbeit"],
    [year+"-10-03","Tag der Deutschen Einheit"],
    [year+"-12-25","1. Weihnachtstag"],[year+"-12-26","2. Weihnachtstag"],
    ...[[-2,"Karfreitag"],[1,"Ostermontag"],[39,"Christi Himmelfahrt"],[50,"Pfingstmontag"]]
      .map(([days,name])=>[isoDay(addDays(easter,days)),name]),
  ];
  if (year>=2017) holidays.push([year+"-10-31","Reformationstag"]);
  return new Map(holidays.filter(([date])=>date.startsWith(value)));
}
function controls() {
  const employee = Boolean(storedToken());
  byId("login-panel").hidden = employee || Boolean(adminToken);
  byId("logout").hidden = !employee || Boolean(window.portalSession?.team());
  byId("manage").textContent = adminToken ? "Admin abmelden" : "Admin";
  byId("add-shift").hidden = !adminToken;
  byId("people-admin").hidden = true;
  if (byId("workforce-link")) byId("workforce-link").hidden = !adminToken;
  byId("drag-hint").hidden = !adminToken || marking;
  byId("person-calendar-field").hidden = !adminToken;
  if (!adminToken) selectedPerson = "";
  syncPersonColor();
  byId("add-series").hidden = !adminToken;
  byId("days").classList.toggle("with-week-actions",Boolean(adminToken));
  byId("weekdays").classList.toggle("with-week-actions",Boolean(adminToken));
  if (!adminToken) copiedWeek = null;
  if (!adminToken) {
    byId("people-admin").open = false;
    marking = false;
    markedEntries.clear();
  }
  syncMarkControls();
}
function firstName(person) {
  const first = person.name.trim().toLocaleLowerCase("de").match(/^[\p{L}\p{M}]+/u)?.[0] || "";
  return first==="fares" ? "faris" : first;
}
function personColor(person) {
  if (typeof person.color==="string" && /^#[0-9a-f]{6}$/i.test(person.color)) return person.color;
  const first = firstName(person);
  if (Object.hasOwn(defaultPersonColors,first)) return defaultPersonColors[first];
  const hash = [...person.name.toLocaleLowerCase("de")].reduce((value,char)=>(value*31+char.codePointAt(0))%personPalette.length,0);
  return personPalette[hash];
}
function syncPersonColor() {
  const person = adminToken && accounts.find(entry=>entry.source+":"+entry.id===selectedPerson);
  byId("person-color-form").hidden = !person;
  byId("person-color-status").textContent = "";
  if (person) byId("person-color").value = personColor(person);
}
function comparePeople(a,b) {
  const rank = person=>{ const index=personOrder.indexOf(firstName(person)); return index===-1 ? personOrder.length : index; };
  return rank(a)-rank(b) || a.name.localeCompare(b.name,"de",{sensitivity:"base"});
}
function canDrag(entry) {
  return Boolean(entry?.id && entry.kind==="shift" && !entry.actual_start);
}
function setDropHighlight(element) {
  if (dropHighlight===element) return;
  dropHighlight?.classList.remove("drop-target");
  dropHighlight = element;
  dropHighlight?.classList.add("drop-target");
}
function clearDrag() {
  draggingShift?.element.classList.remove("is-dragging");
  draggingShift = null;
  setDropHighlight(null);
}
function personKey(entry) {
  return entry.planner_employee_id ? "planner:"+entry.planner_employee_id : "account:"+entry.employee_id;
}
function renderPersonOptions() {
  const selector = byId("person-calendar");
  const all = node("option","Ganzes Team");
  all.value = "";
  const options = [all];
  for (const person of accounts) {
    const option = node("option",person.name);
    option.value = person.source+":"+person.id;
    options.push(option);
  }
  selector.replaceChildren(...options);
  selector.value = selectedPerson;
}
function filteredEntries() {
  return selectedPerson ? visibleEntries.filter(entry=>personKey(entry)===selectedPerson) : visibleEntries;
}
function drawVisibleEntries() {
  const entries = filteredEntries();
  drawCalendar(entries);
  drawBalances(entries);
  return entries.length;
}
function durationMinutes(start,end) {
  const [sh,sm] = start.split(":").map(Number);
  const [eh,em] = end.split(":").map(Number);
  return (eh*60+em-sh*60-sm+1440)%1440;
}
function shiftDifference(entry) {
  if (entry.kind!=="shift" || !entry.starts_at || !entry.ends_at || !entry.actual_start || !entry.actual_end) return null;
  return durationMinutes(entry.actual_start,entry.actual_end)-durationMinutes(entry.starts_at,entry.ends_at);
}
function formatDifference(value) {
  const absolute = Math.abs(value);
  const hours = Math.floor(absolute/60), minutes = absolute%60;
  return (value>0 ? "+" : "−")+(hours ? hours+" Std."+(minutes ? " " : "") : "")+(minutes ? minutes+" Min." : "");
}
function drawBalances(entries) {
  const section = byId("time-balances");
  section.replaceChildren();
  section.hidden = true;
  if (!adminToken) return;
  const grouped = new Map();
  for (const entry of entries) {
    const difference = shiftDifference(entry);
    if (!difference) continue;
    const key = personKey(entry);
    const previous = grouped.get(key);
    grouped.set(key,{name:entry.name,difference:(previous?.difference || 0)+difference});
  }
  const balances = [...grouped.values()].filter(item=>item.difference).sort(comparePeople);
  if (!balances.length) return;
  section.hidden = false;
  section.append(node("h3","Abweichungen im Monat"));
  for (const {name,difference} of balances) {
    section.append(node("span", (selectedPerson ? "" : name+" · ")+formatDifference(difference),
      difference>0 ? "delta-positive" : "delta-negative"));
  }
}
function emptyPlanMessage() {
  return selectedPerson ? "Für diese Person gibt es in diesem Monat noch keine Einträge." :
    "Für diesen Monat gibt es noch keine Einträge.";
}
function markedWeek(entries) {
  const first = entries[0];
  if (!first || entries.some(entry=>entry.kind!=="shift")) return "";
  const monday = entry=>isoDay(mondayOf(new Date(entry.work_day+"T00:00:00Z")));
  const source = monday(first);
  return entries.every(entry=>monday(entry)===source) ? source : "";
}
function chosenTargetWeek() {
  const date = byId("marked-target").valueAsDate;
  return date ? isoDay(mondayOf(date)) : "";
}
function syncMarkControls() {
  const button = byId("mark-entries");
  button.hidden = !adminToken;
  button.textContent = marking ? "Markieren beenden" : "Einträge markieren";
  button.setAttribute("aria-pressed",String(marking));
  button.disabled = bulkSaving;
  byId("mark-actions").hidden = !adminToken || !marking;
  const entries = Array.from(markedEntries.values());
  const source = markedWeek(entries);
  const target = chosenTargetWeek();
  const copy = byId("copy-marked");
  byId("marked-count").textContent = entries.length+" "+(entries.length===1 ? "Eintrag markiert" : "Einträge markiert");
  byId("marked-target").disabled = bulkSaving || !source;
  byId("marked-week").textContent = source && target ? "Woche ab "+exportDate.format(new Date(target+"T00:00:00Z")) : "";
  copy.disabled = bulkSaving || !source || !target || target===source;
  byId("delete-marked").disabled = bulkSaving || !entries.length;
  byId("clear-marked").disabled = bulkSaving || !entries.length;
}
function resetMarkedEntries() {
  markedEntries.clear();
  byId("marked-target").value = "";
  byId("marked-status").textContent = "";
  syncMarkControls();
}
function toggleMarkedEntry(entry,item) {
  if (bulkSaving) return;
  if (markedEntries.has(entry.id)) {
    markedEntries.delete(entry.id);
  } else {
    if (markedEntries.size>=100) {
      byId("marked-status").textContent = "Bis zu 100 Einträge können auf einmal markiert werden.";
      return;
    }
    markedEntries.set(entry.id,entry);
  }
  if (!byId("marked-target").value && markedEntries.size) {
    const source = mondayOf(new Date(entry.work_day+"T00:00:00Z"));
    byId("marked-target").value = isoDay(addDays(source,7));
  }
  item.setAttribute("aria-pressed",String(markedEntries.has(entry.id)));
  byId("marked-status").textContent = "";
  syncMarkControls();
}
async function applyMarkedEntries(copying) {
  const entries = Array.from(markedEntries.values());
  if (!adminToken || !marking || bulkSaving || !entries.length) return;
  const source = markedWeek(entries);
  const targetMonday = chosenTargetWeek();
  if (copying && (!source || !targetMonday || targetMonday===source)) return;
  if (!copying && !window.confirm(entries.length===1 ? "Den markierten Eintrag löschen?" : entries.length+" markierte Einträge löschen?")) return;
  const status = byId("marked-status");
  const session = adminToken;
  bulkSaving = true;
  syncMarkControls();
  status.textContent = copying ? "Schichten werden kopiert …" : "Einträge werden gelöscht …";
  try {
    const {count} = await planRequest(copying ? "copy_selected" : "delete_selected",{
      entries:entries.map(({id,revision})=>({id,revision})),
      ...(copying ? {targetMonday} : {}),
    });
    if (session!==adminToken) return;
    resetMarkedEntries();
    const result = copying ? (count===1 ? "1 Schicht kopiert." : count+" Schichten kopiert.") :
      (count===1 ? "1 Eintrag gelöscht." : count+" Einträge gelöscht.");
    status.textContent = result;
    savedMessage = result;
    if (copying) {
      const firstDay = entries.map(entry=>entry.work_day).sort()[0];
      const offset = (Date.parse(firstDay)-Date.parse(source))/86400000;
      month = isoDay(addDays(new Date(targetMonday+"T00:00:00Z"),offset)).slice(0,7);
    }
    await loadPlan();
  } catch (error) {
    if (session===adminToken) status.textContent = error.message || "Die Aktion konnte nicht gespeichert werden.";
  } finally {
    bulkSaving = false;
    syncMarkControls();
  }
}
byId("mark-entries").onclick = () => {
  if (!adminToken || bulkSaving) return;
  marking = !marking;
  if (!marking) resetMarkedEntries();
  else clearDrag();
  controls();
  drawVisibleEntries();
};
byId("marked-target").onchange = syncMarkControls;
byId("clear-marked").onclick = () => { resetMarkedEntries(); drawVisibleEntries(); };
byId("copy-marked").onclick = () => applyMarkedEntries(true);
byId("delete-marked").onclick = () => applyMarkedEntries(false);
function rangeText(start,end) {
  const from = start.slice(0,5), to = end?.slice(0,5);
  return to ? from+"–"+to+(to<from ? " (+1 Tag)" : "") : "ab "+from;
}
function closeWeekMenu(restoreFocus=false) {
  if (!activeWeekMenu) return;
  const {menu,gear} = activeWeekMenu;
  menu.hidden = true;
  gear.setAttribute("aria-expanded","false");
  activeWeekMenu = null;
  if (restoreFocus) gear.focus();
}
function createWeekControl(date) {
  const monday = isoDay(mondayOf(date));
  const formatted = exportDate.format(new Date(monday+"T00:00:00Z"));
  const control = node("div",null,"week-control");
  const gear = node("button","⚙","secondary week-gear");
  gear.type = "button";
  gear.title = "Woche ab "+formatted;
  gear.setAttribute("aria-label","Aktionen für die Woche ab "+formatted);
  gear.setAttribute("aria-expanded","false");
  const menu = node("div",null,"week-menu");
  menu.hidden = true;
  const copy = node("button","Woche kopieren");
  const paste = node("button","Woche einfügen");
  copy.type = paste.type = "button";
  gear.onclick = () => {
    if (activeWeekMenu?.gear===gear) { closeWeekMenu(); return; }
    closeWeekMenu();
    paste.disabled = pastingWeek || !copiedWeek || copiedWeek.monday===monday;
    menu.hidden = false;
    gear.setAttribute("aria-expanded","true");
    activeWeekMenu = {control,gear,menu};
  };
  copy.onclick = () => {
    copiedWeek = {monday,person:selectedPerson};
    closeWeekMenu(true);
    byId("plan-status").textContent = "Woche ab "+formatted+" kopiert. Öffne das Zahnrad der Zielwoche und wähle „Woche einfügen“.";
  };
  paste.onclick = async () => {
    if (!adminToken || pastingWeek || !copiedWeek || copiedWeek.monday===monday) return;
    const sourceWeek = copiedWeek;
    closeWeekMenu(true);
    pastingWeek = true;
    const status = byId("plan-status");
    status.textContent = "Schichten werden eingefügt …";
    try {
      const [source,personId] = sourceWeek.person.split(":");
      const selection = {from:sourceWeek.monday,to:monday,personId,source:personId ? source : null};
      const preview = await planRequest("copy_week",selection);
      let count = preview.count;
      if (preview.conflicts && window.confirm(
        "An "+preview.conflicts+" Personentagen weichen die geplanten Schichten ab. Die geplanten Zeiten dort durch die Ausgangswoche ersetzen? Abwesenheiten und Ist-Zeiten bleiben erhalten."
      )) {
        const replaced = await planRequest("copy_week",{...selection,replacePlanned:true});
        count += replaced.count;
        savedMessage = count+" Schichten aus der Ausgangswoche übernommen.";
      } else {
        savedMessage = count+" Schichten eingefügt."+(preview.conflicts ? " "+preview.conflicts+" Personentage mit abweichenden Schichten blieben offen." : "");
      }
      await loadPlan();
    } catch (error) {
      status.textContent = error.message || "Die Woche konnte nicht eingefügt werden.";
    } finally { pastingWeek = false; }
  };
  menu.append(copy,paste);
  control.append(gear,menu);
  return control;
}
let highlightedWorker="";
function workerIdentity(entry){
  return entry.planner_employee_id || entry.employee_id ? personKey(entry) : "name:"+entry.name.trim();
}
function workerBadge(entry){
  const words=entry.name.trim().split(/\s+/);
  const initials=words.length>1 ? words[0].slice(0,1)+words.at(-1).slice(0,1) : words[0].slice(0,2);
  const badge=node("span",initials.toLocaleUpperCase("de"),"worker-badge");
  badge.setAttribute("aria-hidden","true");
  const color=personColor(entry);
  const lum=color.slice(1).match(/../g).reduce((sum,hex,i)=>{
    const v=parseInt(hex,16)/255;
    return sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  },0);
  badge.style.color=lum>.179?"#000":"#fff";
  return badge;
}
function applyWorkerHighlight(){
  for(const button of byId("worker-list").querySelectorAll("button")){
    button.setAttribute("aria-pressed",String(button.dataset.worker===highlightedWorker));
  }
  for(const card of byId("days").querySelectorAll(".shift")){
    const match=card.dataset.worker===highlightedWorker;
    card.classList.toggle("worker-match",match);
    card.classList.toggle("worker-muted",Boolean(highlightedWorker)&&!match);
  }
}
function drawWorkerList(entries){
  const list=byId("worker-list");
  const people=new Map(entries.map(entry=>[workerIdentity(entry),entry]));
  list.replaceChildren();
  byId("worker-focus").hidden=people.size<2;
  if(people.size<2 || !people.has(highlightedWorker))highlightedWorker="";
  if(people.size<2)return;
  for(const person of [null,...Array.from(people.values()).sort(comparePeople)]){
    const button=node("button",null,"worker-choice");
    button.type="button";
    button.dataset.worker=person?workerIdentity(person):"";
    if(person){
      button.style.setProperty("--person-color",personColor(person));
      button.append(workerBadge(person));
    }
    button.append(node("span",person?person.name:"Alle"));
    button.onclick=()=>{
      highlightedWorker=highlightedWorker===button.dataset.worker?"":button.dataset.worker;
      applyWorkerHighlight();
    };
    list.append(button);
  }
}
function drawCalendar(entries) {
  closeWeekMenu();
  const days = byId("days");
  const grouped = new Map();
  for (const entry of entries) {
    if (!grouped.has(entry.work_day)) grouped.set(entry.work_day,[]);
    grouped.get(entry.work_day).push(entry);
  }
  const holidays = holidaysForMonth(month);
  const first = monthDate(month);
  const next = monthDate(shiftMonth(month,1));
  const offset = (first.getUTCDay()+6)%7;
  const content = document.createDocumentFragment();
  if (adminToken) content.append(createWeekControl(first));
  for (let i=0;i<offset;i++) {
    const empty = node("div",null,"offset");
    empty.setAttribute("aria-hidden","true");
    content.append(empty);
  }
  for (const date=new Date(first);date<next;date.setUTCDate(date.getUTCDate()+1)) {
    const iso = date.toISOString().slice(0,10);
    if (adminToken && date.getUTCDate()>1 && date.getUTCDay()===1) content.append(createWeekControl(date));
    const holiday = holidays.get(iso);
    const day = node("section",null,holiday ? "day holiday" : "day");
    day.setAttribute("aria-label",longDate.format(date)+(holiday ? " · "+holiday : ""));
    const head = node("div",null,"day-head");
    const number = node("time",String(date.getUTCDate()));
    number.dateTime = iso;
    if (iso===today) number.setAttribute("aria-current","date");
    number.prepend(node("span",weekday.format(date)+" ","day-weekday"));
    head.append(number);
    if (adminToken) {
      const add = node("button","+","secondary");
      add.type = "button";
      add.setAttribute("aria-label","Eintrag hinzufügen am "+longDate.format(date));
      add.onclick = () => openEditor(iso);
      head.append(add);
    }
    const shifts = node("div",null,"shifts");
    const entriesForDay = (grouped.get(iso) || []).sort((a,b)=>comparePeople(a,b) || (a.starts_at || "").localeCompare(b.starts_at || ""));
    const dropEntries = new Map();
    for (const entry of entriesForDay) {
      const item = node(adminToken ? "button" : "div",null,"shift");
      const label = entry.label.toLowerCase();
      item.dataset.shift = label.startsWith("früh") ? "early" : label.startsWith("spät") ? "late" :
        label.startsWith("mittel") ? "middle" : label.startsWith("nacht") ? "night" : "";
      item.dataset.kind = entry.kind || "shift";
      item.dataset.worker=workerIdentity(entry);
      const identity=node("span",null,"worker-heading");
      identity.append(workerBadge(entry),node("strong",entry.name,"shift-name"));
      item.append(identity,node("small",entry.label,"shift-type"));
      item.style.setProperty("--person-color",personColor(entry));
      if (entry.starts_at && entry.ends_at) {
        item.append(node("small",(adminToken ? "Geplant " : "")+rangeText(entry.starts_at,entry.ends_at)));
      }
      if (adminToken && entry.actual_start) {
        item.append(node("small","Tatsächlich "+rangeText(entry.actual_start,entry.actual_end),"actual"));
        const difference = shiftDifference(entry);
        if (difference) item.append(node("strong",formatDifference(difference),difference>0 ? "delta-positive" : "delta-negative"));
      }
      if (adminToken) {
        item.type = "button";
        item.title = marking ? "Eintrag markieren oder abwählen" : "Eintrag bearbeiten";
        item.onclick = marking ? () => toggleMarkedEntry(entry,item) : () => openEditor(iso,entry);
        if (marking) item.setAttribute("aria-pressed",String(markedEntries.has(entry.id)));
        item.dataset.entryId = entry.id;
        dropEntries.set(entry.id,entry);
        if (!marking && canDrag(entry)) {
          item.draggable = true;
          item.ondragstart = event => {
            if (dragSaving) { event.preventDefault(); return; }
            clearDrag();
            draggingShift = {entry,element:item};
            event.dataTransfer.setData("text/plain",entry.id);
            event.dataTransfer.effectAllowed = "move";
            item.classList.add("is-dragging");
          };
          item.ondragend = clearDrag;
        }
      }
      shifts.append(item);
    }
    if (adminToken) {
      function dropDestination(event) {
        const card = event.target.closest(".shift");
        const target = card ? dropEntries.get(card.dataset.entryId) : null;
        if (!draggingShift || dragSaving) return null;
        const original = draggingShift.entry;
        if (card && (!canDrag(target) || target.id===original.id || personKey(target)===personKey(original))) return null;
        if (!card && iso===original.work_day) return null;
        return {target,element:card || day};
      }
      day.ondragover = event => {
        if (!draggingShift) return;
        const drop = dropDestination(event);
        setDropHighlight(drop?.element ?? null);
        if (!drop) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      };
      day.ondragleave = event => {
        if (!day.contains(event.relatedTarget) && day.contains(dropHighlight)) setDropHighlight(null);
      };
      day.ondrop = event => {
        const drop = dropDestination(event);
        if (!drop) return;
        event.preventDefault();
        const original = draggingShift.entry;
        clearDrag();
        moveShift(original,iso,drop.target);
      };
    }
    day.append(head);
    if (holiday) day.append(node("p",holiday,"holiday-name"));
    day.append(shifts);
    content.append(day);
  }
  days.replaceChildren(content);
  drawWorkerList(entries);
  applyWorkerHighlight();
}
async function moveShift(entry,destination,target) {
  const status = byId("plan-status");
  dragSaving = true;
  status.textContent = target ? "Schichten werden getauscht …" : "Schicht wird verschoben …";
  try {
    await planRequest("move_shift",{id:entry.id,revision:entry.revision,destination,targetId:target?.id,targetRevision:target?.revision});
    savedMessage = target ? "Schichten wurden getauscht." : "Schicht wurde verschoben.";
    await loadPlan();
  } catch (error) {
    status.textContent = error.message || "Die Schicht konnte nicht verschoben werden.";
  } finally { dragSaving = false; }
}
async function loadPlan() {
  clearDrag();
  closeWeekMenu();
  const current = ++generation;
  const status = byId("plan-status");
  const plan = byId("plan");
  controls();
  visibleEntries = [];
  byId("worker-focus").hidden=true;
  byId("worker-list").replaceChildren();
  loadedMonth = "";
  syncExportControls();
  byId("time-balances").hidden = true;
  byId("export-status").textContent = "";
  if (!adminToken && !storedToken()) {
    plan.hidden = true;
    byId("days").replaceChildren();
    return;
  }
  plan.hidden = false;
  byId("month-title").textContent = monthName.format(monthDate(month));
  byId("days").replaceChildren();
  status.textContent = "Arbeitsplan wird geladen …";
  try {
    const {entries,colors} = await planRequest("list",{month});
    if (current!==generation) return;
    if (adminToken && colors) {
      accounts = accounts.map(person=>({...person,color:colors[person.source+":"+person.id] ?? null}));
      syncPersonColor();
    }
    visibleEntries = entries;
    loadedMonth = month;
    syncExportControls();
    const count = drawVisibleEntries();
    status.textContent = savedMessage || (count ? "" : emptyPlanMessage());
    savedMessage = "";
  } catch (error) {
    if (current!==generation) return;
    if (error.status===401) {
      if (adminToken) {
        adminToken = "";
        accounts = [];
        byId("admin-panel").hidden = false;
        byId("admin-status").textContent = "Deine Admin-Anmeldung ist abgelaufen.";
        await loadPlan();
      } else {
        localStorage.removeItem(employeeKey);
        controls();
        plan.hidden = true;
        byId("login-status").textContent = "Deine Anmeldung ist abgelaufen.";
      }
    } else status.textContent = error.message || "Der Arbeitsplan konnte nicht geladen werden.";
  }
}
function syncEntryFields() {
  const form = byId("shift-form");
  const isShift = form.elements.kind.value==="shift";
  for (const field of form.querySelectorAll(".shift-field")) {
    field.hidden = !isShift;
    const input = field.querySelector("input");
    input.required = isShift;
    input.disabled = !isShift;
  }
  const lastDay = form.elements.lastDay;
  const showEnd = seriesMode || (!isShift && !editing);
  byId("entry-kind-field").hidden = seriesMode;
  byId("first-day-label").textContent = seriesMode ? "Von" : "Datum";
  byId("last-day-label").textContent = seriesMode ? "Bis einschließlich" : "Bis einschließlich (optional)";
  byId("last-day-field").hidden = !showEnd;
  lastDay.disabled = !showEnd;
  lastDay.required = seriesMode;
  lastDay.min = form.elements.date.value;
  byId("series-days").hidden = !seriesMode;
  byId("save-entry").textContent = seriesMode ? "Schichtserie speichern" : "Eintrag speichern";
  const showActual = isShift && !seriesMode;
  byId("actual-times").hidden = !showActual;
  const toggle = byId("record-actual");
  toggle.disabled = !showActual;
  const enabled = showActual && toggle.checked;
  byId("actual-inputs").hidden = !enabled;
  byId("actual-remove").hidden = !showActual || enabled || !(editing?.actual_start || editing?.actual_end);
  form.elements.actualStart.disabled = !enabled;
  form.elements.actualStart.required = enabled;
  form.elements.actualEnd.disabled = !enabled;
  byId("delete-entry").hidden = !editing;
  if (seriesMode) updateSeriesPreview();
}
function updateSeriesPreview() {
  const form = byId("shift-form");
  const from = Date.parse(form.elements.date.value+"T00:00:00Z");
  const to = Date.parse(form.elements.lastDay.value+"T00:00:00Z");
  const weekdays = new Set([...form.querySelectorAll('[name="weekdays"]:checked')].map(input=>Number(input.value)));
  const length = (to-from)/86400000;
  const status = byId("series-preview");
  if (!(length>=0 && length<=365) || !weekdays.size) {
    status.textContent = "Wähle einen gültigen Zeitraum bis 366 Tage und mindestens einen Wochentag.";
    return;
  }
  let count = 0;
  for (let date=from;date<=to;date+=86400000) {
    if (weekdays.has(new Date(date).getUTCDay() || 7)) count++;
  }
  status.textContent = count+" passende Kalendertage. Bereits belegte Tage werden übersprungen.";
}
function openEditor(iso,entry=null,series=false) {
  if (!adminToken) return;
  const form = byId("shift-form");
  editing = entry;
  seriesMode = series;
  form.reset();
  const options = [node("option","Bitte auswählen")];
  options[0].value = "";
  const previous = entry ? {
    id:entry.planner_employee_id || entry.employee_id,
    source:entry.planner_employee_id ? "planner" : "account",
    name:entry.name,
  } : null;
  const available = previous && !accounts.some(account=>account.id===previous.id && account.source===previous.source) ?
    [...accounts,{...previous,name:previous.name+" (nicht aktiv)"}] : accounts;
  for (const account of available) {
    const option = node("option",account.name);
    option.value = account.source+":"+account.id;
    options.push(option);
  }
  byId("employee").replaceChildren(...options);
  form.elements.employee.value = previous ? previous.source+":"+previous.id : selectedPerson;
  form.elements.date.value = iso;
  form.elements.kind.value = entry?.kind || "shift";
  if (seriesMode) {
    const last = monthDate(shiftMonth(month,1));
    last.setUTCDate(0);
    form.elements.lastDay.value = last.toISOString().slice(0,10);
  }
  form.elements.label.value = entry?.kind==="shift" ? entry.label : "";
  form.elements.start.value = entry?.starts_at?.slice(0,5) || "";
  form.elements.end.value = entry?.ends_at?.slice(0,5) || "";
  byId("record-actual").checked = Boolean(entry?.actual_start || entry?.actual_end);
  form.elements.actualStart.value = entry?.actual_start?.slice(0,5) || "";
  form.elements.actualEnd.value = entry?.actual_end?.slice(0,5) || "";
  byId("editor-title").textContent = seriesMode ? "Schichtserie eintragen" : entry ? "Eintrag bearbeiten" : "Eintrag hinzufügen";
  byId("editor-status").textContent = accounts.length ? "" : "Lege zuerst einen Mitarbeiter im Arbeitsplan an.";
  syncEntryFields();
  editor.showModal();
}
function applyShiftPreset(form) {
  if (form.elements.kind.value!=="shift") return;
  const preset = shiftPresets.get(form.elements.label.value.trim().toLocaleLowerCase("de"));
  if (preset) [form.elements.start.value,form.elements.end.value] = preset;
}
byId("shift-form").elements.label.oninput = () => applyShiftPreset(byId("shift-form"));
byId("record-actual").onchange = syncEntryFields;
byId("entry-kind").onchange = syncEntryFields;
byId("shift-form").elements.date.onchange = syncEntryFields;
byId("shift-form").elements.lastDay.onchange = updateSeriesPreview;
byId("series-days").onchange = updateSeriesPreview;
byId("person-form").onsubmit = async event => {
  event.preventDefault();
  if (!adminToken) return;
  const form = event.currentTarget;
  const button = form.querySelector("button");
  const status = byId("person-status");
  const token = adminToken;
  button.disabled = true;
  status.textContent = "Mitarbeiter wird angelegt …";
  try {
    const {person} = await planRequest("create_person",{name:new FormData(form).get("name")});
    if (adminToken!==token) return;
    accounts.push(person);
    accounts.sort(comparePeople);
    renderPersonOptions();
    form.reset();
    status.textContent = person.name+" kann jetzt eingeplant werden.";
  } catch (error) {
    if (adminToken===token) status.textContent = error.message || "Mitarbeiter konnte nicht angelegt werden.";
  } finally { button.disabled = false; }
};
async function submitLogin(event,admin) {
  event.preventDefault();
  const form = event.currentTarget;
  const status = byId(admin ? "admin-status" : "login-status");
  const button = form.querySelector('button:not([type="button"])');
  button.disabled = true;
  status.textContent = "Anmeldung wird geprüft …";
  try {
    const fields=Object.fromEntries(new FormData(form));
    const auth = admin ? await window.portalAdmin.login(fields.password) : await request(portal,{action:"login",...fields});
    if (admin) {
      const data = await request(schedule,{action:"team",token:auth.token}).catch(async error=>{
        await window.portalAdmin.logout(auth.token).catch(()=>{});
        throw error;
      });
      accounts = data.accounts.sort(comparePeople);
      renderPersonOptions();
      adminToken = auth.token;
      byId("admin-panel").hidden = true;
    } else localStorage.setItem(employeeKey,auth.token);
    form.reset();
    status.textContent = "";
    await loadPlan();
  } catch (error) { status.textContent = error.message || "Anmeldung fehlgeschlagen."; }
  finally { button.disabled = false; }
}
byId("login").onsubmit = event => submitLogin(event,false);
byId("admin-login").onsubmit = event => submitLogin(event,true);
byId("admin-cancel").onclick = () => { byId("admin-panel").hidden = true; };
byId("manage").onclick = async () => {
  if (!adminToken) {
    const panel = byId("admin-panel");
    panel.hidden = !panel.hidden;
    if (!panel.hidden) byId("admin-login").elements.password.focus();
    return;
  }
  const token = adminToken;
  adminToken = "";
  accounts = [];
  if (editor.open) editor.close();
  await Promise.all([loadPlan(),window.portalAdmin.logout(token).catch(()=>{})]);
};
byId("logout").onclick = async () => {
  const token = storedToken();
  if (!token) return;
  const button = byId("logout");
  button.disabled = true;
  try {
    await request(portal,{action:"logout",token}).catch(error=>{ if (error.status!==401) throw error; });
    if (storedToken()===token) localStorage.removeItem(employeeKey);
    await loadPlan();
  } catch (error) { byId("plan-status").textContent = error.message; }
  finally { button.disabled = false; }
};
byId("person-calendar").onchange = event => {
  selectedPerson = event.currentTarget.value;
  syncPersonColor();
  if (visibleEntries.length) {
    byId("plan-status").textContent = drawVisibleEntries() ? "" : emptyPlanMessage();
  }
};
byId("person-color-form").onsubmit = async event => {
  event.preventDefault();
  if (!adminToken || !selectedPerson) return;
  const key = selectedPerson, token = adminToken;
  const [source,id] = key.split(":");
  const input = byId("person-color");
  const button = event.currentTarget.querySelector("button");
  const status = byId("person-color-status");
  input.disabled = button.disabled = true;
  status.textContent = "Wird gespeichert …";
  try {
    const {color} = await planRequest("set_person_color",{id,source,color:input.value.toLowerCase()});
    if (adminToken!==token) return;
    accounts = accounts.map(person=>person.source+":"+person.id===key ? {...person,color} : person);
    visibleEntries = visibleEntries.map(entry=>personKey(entry)===key ? {...entry,color} : entry);
    drawVisibleEntries();
    if (selectedPerson===key) status.textContent = "Farbe gespeichert.";
  } catch (error) {
    if (adminToken===token && selectedPerson===key) status.textContent = error.message || "Farbe konnte nicht gespeichert werden.";
  } finally { input.disabled = button.disabled = false; }
};
byId("previous").onclick = () => { month = shiftMonth(month,-1); loadPlan(); };
byId("next").onclick = () => { month = shiftMonth(month,1); loadPlan(); };
byId("refresh").onclick = loadPlan;
byId("add-shift").onclick = () => openEditor(month===today.slice(0,7) ? today : month+"-01");
byId("add-series").onclick = () => openEditor(month+"-01",null,true);
byId("edit-cancel").onclick = () => editor.close();
editor.addEventListener("cancel",event => {
  if (byId("shift-form").querySelector("button").disabled) event.preventDefault();
});
byId("shift-form").onsubmit = async event => {
  event.preventDefault();
  if (!adminToken) return;
  const form = event.currentTarget;
  const values = new FormData(form);
  const fields = [...form.elements];
  const status = byId("editor-status");
  const date = values.get("date");
  fields.forEach(field=>{field.disabled=true;});
  status.textContent = "Eintrag wird gespeichert …";
  try {
    const [source,employeeId] = values.get("employee").split(":");
    const shift = {
      source,employeeId,workDay:date,lastDay:values.get("lastDay"),kind:values.get("kind"),
      label:values.get("label"),start:values.get("start"),end:values.get("end"),
    };
    if (!seriesMode && shift.kind==="shift") {
      shift.actualStart = values.get("actualStart") ?? "";
      shift.actualEnd = values.get("actualEnd") ?? "";
    }
    if (editing) { shift.id=editing.id; shift.revision=editing.revision; }
    if (seriesMode) {
      shift.weekdays = values.getAll("weekdays").map(Number);
      if (!shift.weekdays.length) { status.textContent = "Wähle mindestens einen Wochentag."; return; }
    }
    const {count,skipped} = await planRequest(seriesMode ? "save_series" : "save",shift);
    month = date.slice(0,7);
    savedMessage = seriesMode ? count+" Schichten eingetragen"+(skipped ? ", "+skipped+" belegte Tage übersprungen." : ".") :
      count>1 ? count+" Tage wurden gespeichert." : "Eintrag wurde gespeichert.";
    editor.close();
    await loadPlan();
  } catch (error) {
    status.textContent = error.message || "Der Eintrag konnte nicht gespeichert werden.";
  } finally { fields.forEach(field=>{field.disabled=false;}); syncEntryFields(); }
};
byId("delete-entry").onclick = async () => {
  if (!adminToken || !editing) return;
  const entry = editing;
  const day = longDate.format(new Date(entry.work_day+"T00:00:00Z"));
  if (!window.confirm("„"+entry.label+"“ für "+entry.name+" am "+day+" löschen?")) return;
  const fields = [...byId("shift-form").elements];
  const status = byId("editor-status");
  fields.forEach(field=>{field.disabled=true;});
  status.textContent = "Eintrag wird gelöscht …";
  try {
    await planRequest("delete_entry",{id:entry.id,revision:entry.revision});
    savedMessage = "Eintrag wurde gelöscht.";
    editor.close();
    await loadPlan();
  } catch (error) {
    status.textContent = error.message || "Der Eintrag konnte nicht gelöscht werden.";
  } finally { fields.forEach(field=>{field.disabled=false;}); syncEntryFields(); }
};
window.addEventListener("storage",event=>{ if (event.key===employeeKey) loadPlan(); });
const exportHeadings = ["Datum","Teammitglied","Eintrag","Geplante Zeit"];
const exportDate = new Intl.DateTimeFormat("de-DE",{day:"2-digit",month:"2-digit",year:"numeric",timeZone:"UTC"});

function syncExportControls() {
  byId("download-plan").disabled = loadedMonth!==month || exportingPdf;
  byId("print-plan-button").disabled = loadedMonth!==month;
}
function exportPlan() {
  const records = filteredEntries().map(entry=>({date:entry.work_day,cells:[
    entry.name,entry.kind==="sick" ? "Abwesend" : entry.label,
    entry.starts_at && entry.ends_at ? rangeText(entry.starts_at,entry.ends_at) : "",
  ]}));
  for (const [date,name] of holidaysForMonth(month)) records.push({date,cells:["","Feiertag: "+name,""]});
  records.sort((a,b)=>a.date.localeCompare(b.date) || comparePeople({name:a.cells[0]},{name:b.cells[0]}));
  const rows = records.map(({date,cells})=>[exportDate.format(new Date(date+"T00:00:00Z")),...cells]);
  const person = selectedPerson ? byId("person-calendar").selectedOptions[0]?.textContent : "";
  return {title:"Arbeitsplan · "+monthName.format(monthDate(month)),subtitle:person || "Ganzes Team",rows,
    filename:"Arbeitsplan-"+month+".pdf"};
}
function renderPrintPlan() {
  const target = byId("print-plan");
  target.replaceChildren();
  if (loadedMonth!==month) return;
  const plan = exportPlan();
  target.append(node("h1",plan.title),node("p",plan.subtitle));
  if (!plan.rows.length) { target.append(node("p","Keine Einträge für diese Auswahl.")); return; }
  const table = node("table");
  const heading = node("thead");
  const headerRow = node("tr");
  for (const text of exportHeadings) headerRow.append(node("th",text));
  heading.append(headerRow);
  const body = node("tbody");
  for (const row of plan.rows) {
    const line = node("tr");
    for (const text of row) line.append(node("td",text));
    body.append(line);
  }
  table.append(heading,body);
  target.append(table);
}
function loadPdfLibrary() {
  if (window.jspdf?.jsPDF) return Promise.resolve(window.jspdf.jsPDF);
  if (!pdfLibrary) {
    pdfLibrary = new Promise((resolve,reject)=>{
      const script = document.createElement("script");
      script.src = "vendor/jspdf-4.2.1.umd.min.js";
      script.onload = () => window.jspdf?.jsPDF ? resolve(window.jspdf.jsPDF) : reject(new Error("PDF-Modul konnte nicht gestartet werden."));
      script.onerror = () => reject(new Error("PDF-Modul konnte nicht geladen werden."));
      document.head.append(script);
    }).catch(error=>{ pdfLibrary=undefined; throw error; });
  }
  return pdfLibrary;
}
function downloadPlanPdf(Pdf,plan) {
  const doc = new Pdf({format:"a4",unit:"mm"});
  const margin = 14, columns = [margin,44,106,155], widths = [30,62,49,41];
  const rowEnd = 196;
  let y;
  function pageHeader() {
    doc.setFont("helvetica","bold").setFontSize(16).text(plan.title,margin,19);
    doc.setFont("helvetica","normal").setFontSize(10).text(plan.subtitle,margin,25);
    doc.setFont("helvetica","bold").setFontSize(9);
    exportHeadings.forEach((value,i)=>doc.text(value,columns[i],34));
    doc.setDrawColor(85).line(margin,37,rowEnd,37);
    doc.setFont("helvetica","normal");
    y = 42;
  }
  pageHeader();
  if (!plan.rows.length) doc.text("Keine Einträge für diese Auswahl.",margin,y);
  for (const row of plan.rows) {
    const cells = row.map((value,i)=>doc.splitTextToSize(value,widths[i]-3));
    const height = Math.max(1,...cells.map(lines=>lines.length))*4+2;
    if (y+height>283) { doc.addPage(); pageHeader(); }
    cells.forEach((lines,i)=>{ if (lines.length) doc.text(lines,columns[i],y); });
    y += height;
  }
  doc.save(plan.filename);
}
window.addEventListener("beforeprint",renderPrintPlan);
byId("print-plan-button").onclick = () => {
  if (loadedMonth!==month) return;
  renderPrintPlan();
  window.print();
};
byId("download-plan").onclick = async () => {
  if (loadedMonth!==month || exportingPdf) return;
  const plan = exportPlan();
  const status = byId("export-status");
  exportingPdf = true;
  syncExportControls();
  status.textContent = "PDF wird erstellt …";
  try {
    const Pdf = await loadPdfLibrary();
    downloadPlanPdf(Pdf,plan);
    status.textContent = "";
  } catch {
    status.textContent = "PDF-Download fehlgeschlagen. Über „Drucken“ kannst du den Plan als PDF speichern.";
  } finally { exportingPdf = false; syncExportControls(); }
};

document.addEventListener("pointerdown",event=>{
  if (activeWeekMenu && !activeWeekMenu.control.contains(event.target)) closeWeekMenu();
});
document.addEventListener("keydown",event=>{
  if (event.key==="Escape" && activeWeekMenu) { event.preventDefault(); closeWeekMenu(true); }
});
document.addEventListener("DOMContentLoaded",async()=>{
  const current=window.portalAdmin.token();
  if (current) {
    try {
      const data=await request(schedule,{action:"team",token:current});
      accounts=data.accounts.sort(comparePeople);
      adminToken=current;
      renderPersonOptions();
    } catch (error) {if(error.status===401)window.portalAdmin.clear(current);}
  }
  await loadPlan();
});
