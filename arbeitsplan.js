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
  try { return localStorage.getItem(employeeKey) || ""; } catch { return ""; }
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
function controls() {
  const employee = Boolean(storedToken());
  byId("login-panel").hidden = employee || Boolean(adminToken);
  byId("logout").hidden = !employee;
  byId("manage").textContent = adminToken ? "Admin abmelden" : "Admin";
  byId("add-shift").hidden = !adminToken;
  byId("people-admin").hidden = !adminToken;
  byId("person-calendar-field").hidden = !adminToken;
  if (!adminToken) selectedPerson = "";
  byId("add-series").hidden = !adminToken;
  if (!adminToken) byId("people-admin").open = false;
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
function drawVisibleEntries() {
  const entries = selectedPerson ? visibleEntries.filter(entry=>personKey(entry)===selectedPerson) : visibleEntries;
  drawCalendar(entries);
  return entries.length;
}
function emptyPlanMessage() {
  return selectedPerson ? "Für diese Person gibt es in diesem Monat noch keine Einträge." :
    "Für diesen Monat gibt es noch keine Einträge.";
}
function rangeText(start,end) {
  const from = start.slice(0,5), to = end?.slice(0,5);
  return to ? from+"–"+to+(to<from ? " (+1 Tag)" : "") : "ab "+from;
}
function drawCalendar(entries) {
  const days = byId("days");
  const grouped = new Map();
  for (const entry of entries) {
    if (!grouped.has(entry.work_day)) grouped.set(entry.work_day,[]);
    grouped.get(entry.work_day).push(entry);
  }
  const first = monthDate(month);
  const next = monthDate(shiftMonth(month,1));
  const offset = (first.getUTCDay()+6)%7;
  const content = document.createDocumentFragment();
  for (let i=0;i<offset;i++) {
    const empty = node("div",null,"offset");
    empty.setAttribute("aria-hidden","true");
    content.append(empty);
  }
  for (const date=new Date(first);date<next;date.setUTCDate(date.getUTCDate()+1)) {
    const iso = date.toISOString().slice(0,10);
    const day = node("section",null,"day");
    day.setAttribute("aria-label",longDate.format(date));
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
    for (const entry of grouped.get(iso) || []) {
      const item = node(adminToken ? "button" : "div",null,"shift");
      const label = entry.label.toLowerCase();
      item.dataset.shift = label.startsWith("früh") ? "early" : label.startsWith("spät") ? "late" :
        label.startsWith("mittel") ? "middle" : label.startsWith("nacht") ? "night" : "";
      item.dataset.kind = entry.kind || "shift";
      item.append(node("strong",entry.name),node("small",entry.label));
      if (entry.starts_at && entry.ends_at) {
        item.append(node("small",(adminToken ? "Geplant " : "")+rangeText(entry.starts_at,entry.ends_at)));
      }
      if (adminToken && entry.actual_start) {
        item.append(node("small","Tatsächlich "+rangeText(entry.actual_start,entry.actual_end),"actual"));
      }
      if (adminToken) {
        item.type = "button";
        item.title = "Eintrag bearbeiten";
        item.onclick = () => openEditor(iso,entry);
      }
      shifts.append(item);
    }
    day.append(head,shifts);
    content.append(day);
  }
  days.replaceChildren(content);
}
async function loadPlan() {
  const current = ++generation;
  const status = byId("plan-status");
  const plan = byId("plan");
  controls();
  visibleEntries = [];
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
    const {entries} = await planRequest("list",{month});
    if (current!==generation) return;
    visibleEntries = entries;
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
  form.elements.actualStart.disabled = !showActual;
  form.elements.actualEnd.disabled = !showActual;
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
  form.elements.actualStart.value = entry?.actual_start?.slice(0,5) || "";
  form.elements.actualEnd.value = entry?.actual_end?.slice(0,5) || "";
  byId("editor-title").textContent = seriesMode ? "Schichtserie eintragen" : entry ? "Eintrag bearbeiten" : "Eintrag hinzufügen";
  byId("editor-status").textContent = accounts.length ? "" : "Lege zuerst einen Mitarbeiter im Arbeitsplan an.";
  syncEntryFields();
  editor.showModal();
}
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
    accounts.sort((a,b)=>a.name.localeCompare(b.name,"de"));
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
    const auth = await request(portal,{action:admin ? "admin_login" : "login",...Object.fromEntries(new FormData(form))});
    if (admin) {
      const data = await request(schedule,{action:"team",token:auth.token}).catch(async error=>{
        await request(portal,{action:"logout",token:auth.token}).catch(()=>{});
        throw error;
      });
      accounts = data.accounts;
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
  await Promise.all([loadPlan(),request(portal,{action:"logout",token}).catch(()=>{})]);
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
  if (visibleEntries.length) {
    byId("plan-status").textContent = drawVisibleEntries() ? "" : emptyPlanMessage();
  }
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
      shift.actualStart = values.get("actualStart");
      shift.actualEnd = values.get("actualEnd");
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
loadPlan();