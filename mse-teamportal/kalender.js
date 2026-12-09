
"use strict";
const byId = id => document.getElementById(id);
const form = byId("planner");
const planStatus = message => { byId("plan-status").textContent = message; };
let routePlan = null;
const defaultAppointmentMinutes = 60;
const sharedEndpoint = "https://gaoihgqhnoooljlfhxgw.supabase.co/functions/v1/calendar-team-profiles";
let sharedRows = [];
let sharedAvailable = false;
let sharedPendingToken = "";
let sharedPendingRequest;
let sharedNeedsAuth = false;
let sharedFailure = "";
let sharedMutation = 0;
let editingProfile = null;
const searchStorageKey = "mse-week-search-v1";
const readLocal = (key,fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const saveLocal = (key,value) => {
  try { localStorage.setItem(key,JSON.stringify(value)); return true; } catch { return false; }
};
let editingCalendar = null;
let activeSearch = readLocal(searchStorageKey,null);
if (/^\d{5}$/.test(activeSearch?.target ?? "")) {
  byId("postal").value = activeSearch.target;
} else activeSearch = null;
let journeyDay = "";
let journeyVersion = 0;
let journeyMap;
let journeyLayers;
let adviserLocations;
const journeyOverrides = new Map();
let timelineMode = "week";
const googleScope = "https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/userinfo.email";
const calendarBase = "https://www.googleapis.com/calendar/v3/";
const berlin = "Europe/Berlin";
const dateFormatter = new Intl.DateTimeFormat("sv-SE", {timeZone:berlin});
const clock = new Intl.DateTimeFormat("de-DE", {timeZone:berlin,hour:"2-digit",minute:"2-digit"});
const zonedParts = new Intl.DateTimeFormat("en-GB", {timeZone:berlin,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const config = window.calendarPlannerConfig ?? {};
const escapes = {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"};
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g,char => escapes[char]);
const status = message => { byId("status").textContent = message; };
const minutes = value => Math.ceil(value / 60);
let token = "";
let tokenExpires = 0;
let lastActivity = 0;
let googleAccount = "";
let oauthAttempt = 0;
const idleLimit = 4*60*60*1000;
const needsGoogleToken = () => !token || Date.now() >= tokenExpires;
function storeGoogleSession() {
  try { sessionStorage.setItem(googleSessionKey,JSON.stringify({token,expiresAt:tokenExpires,lastActivity,googleAccount})); } catch {}
}
function endIdleSession() {
  if (!token || Date.now()-lastActivity<idleLimit) return false;
  reset();
  status("Nach vier Stunden ohne Nutzung wurde der Kalender getrennt.");
  return true;
}
function recordActivity(event) {
  if (!event.isTrusted || !token || endIdleSession()) return;
  lastActivity = Date.now();
  storeGoogleSession();
}
function googleTokenExpired() {
  if (!token) return;
  tokenExpires = 0;
  storeGoogleSession();
  byId("connect").textContent = "Google-Zugriff erneuern";
  byId("connect").hidden = false;
  status("Google-Zugriff abgelaufen. Über „Woche prüfen“ oder „Google-Zugriff erneuern“ geht es weiter.");
}
let eventColors = {};
let refreshingWeek = false;
const googleSessionKey = "mse-calendar-google-session-v1";
let calendars = [];
let selectedCalendar = null;
let weekEvents = [];
const weekCache = new Map();
const pendingWeeks = new Map();
const weekCacheMs = 30000;
let weekVersion = 0;
let loadedWeek = "";
let revision = 0;
const geocodes = new Map();
const drives = new Map();
let geocodeQueue = Promise.resolve();
let geocodeLast = 0;
let selectedDay = dateFormatter.format(new Date());

function calendarMidnight(day, addDays = 0, hour = 0) {
  const local = new Date(day+"T00:00:00Z");
  local.setUTCHours(hour);
  local.setUTCDate(local.getUTCDate()+addDays);
  const target = local.getTime();
  let guess = target;
  for (let i=0;i<3;i++) {
    const parts = Object.fromEntries(zonedParts.formatToParts(guess).map(part => [part.type,part.value]));
    const represented = Date.UTC(parts.year,Number(parts.month)-1,parts.day,parts.hour,parts.minute,parts.second);
    if (represented === target) break;
    guess += target-represented;
  }
  return guess;
}
async function request(url, options = {}) {
  const response = await fetch(url,{...options,signal:AbortSignal.timeout(14000)});
  if (!response.ok) {
    const error = new Error("Dienst antwortet mit HTTP "+response.status+".");
    error.httpStatus = response.status;
    if (url.startsWith("https://sheets.googleapis.com/") || url.startsWith("https://gmail.googleapis.com/")) {
      const payload=await response.json().catch(()=>null);
      error.gmail=payload?.error;
    }
    throw error;
  }
  return response.json();
}
async function googleItems(path, query, accessToken) {
  const items = [];
  let pageToken;
  do {
    const params = new URLSearchParams(query);
    if (pageToken) params.set("pageToken",pageToken);
    const page = await request(calendarBase+path+"?"+params,{headers:{Authorization:"Bearer "+accessToken}});
    items.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return items;
}
function reset() {
  bookingWrite = null;
  bookingSheetWrite = null;
  gmailWrite = null;
  gmailBlock = "";
  bookingDialog.close();
  revision++;
  oauthAttempt++;
  token = "";
  lastActivity = 0;
  googleAccount = "";
  byId("connect").textContent = "Google-Kalender verbinden";
  sharedRows = [];
  sharedAvailable = false;
  sharedNeedsAuth = false;
  sharedFailure = "";
  renderPlanningProfile();
  byId("shared-status").textContent = "";
  byId("shared-reauth").hidden = true;
  byId("adviser-dialog").close();
  hideJourney();
  if (confirmationOpen) setConfirmationMode(false);
  confirmationRevision++;
  journeyOverrides.clear();
  tokenExpires = 0;
  eventColors = {};
  try { sessionStorage.removeItem(googleSessionKey); } catch {}
  calendars = [];
  selectedCalendar = null;
  weekVersion++;
  loadedWeek = "";
  weekEvents = [];
  weekCache.clear();
  pendingWeeks.clear();
  byId("workspace").hidden = true;
  byId("calculate").disabled = false;
  byId("week").replaceChildren();
  byId("connect").hidden = false;
  byId("disconnect").hidden = true;
  byId("calendars").replaceChildren();
  routePlan = null;
  planStatus("");
}
async function connect(accessToken, expiresAt, activity = Date.now()) {
  const priorCalendarId = selectedCalendar?.id;
  const priorDuration = byId("duration").value;
  if (token && token!==accessToken) {
    weekCache.clear();
    pendingWeeks.clear();
    sharedAvailable = false;
    sharedRows = [];
    renderPlanningProfile();
  }
  token = accessToken;
  tokenExpires = expiresAt;
  lastActivity = activity;
  storeGoogleSession();
  const current = ++revision;
  status("Google-Kalender werden geladen …");
  const [items, colors] = await Promise.all([
    googleItems("users/me/calendarList",{showHidden:"true",maxResults:"250"},accessToken),
    request(calendarBase+"colors",{headers:{Authorization:"Bearer "+accessToken}}).catch(() => null),
    refreshShared(false)
  ]);
  if (current !== revision) return;
  eventColors = colors?.event ?? {};
  calendars = items.filter(item => !item.deleted)
    .sort((a,b) => adviserName(a).localeCompare(adviserName(b),"de",{sensitivity:"base"}));
  byId("workspace").hidden = !calendars.length;
  byId("disconnect").hidden = false;
  byId("connect").hidden = true;
  byId("filter").value = "";
  drawAdvisers();
  const first = calendars.find(calendar => calendar.id===priorCalendarId) ?? calendars.find(calendar => !calendar.primary && calendar.accessRole!=="freeBusyReader" && !/@group\.v\.calendar\.google\.com$/i.test(calendar.id)) ?? calendars[0];
  if (first) {
    selectAdviser(first);
    if (first.id===priorCalendarId) byId("duration").value = priorDuration;
  }
  const primary = calendars.find(calendar => calendar.primary);
  googleAccount = primary?.id ?? "";
  storeGoogleSession();
  if (confirmationOpen && byId("confirmation-existing").open) showConfirmationCalendars();
  status(first ? "Verbunden"+(primary ? " mit "+primary.id : "")+" · "+calendars.length+
    (calendars.length===1 ? " gespeicherter Kalender" : " gespeicherte Kalender") :
    "Für dieses Google-Konto sind keine gespeicherten Kalender verfügbar.");
}

const weekday = new Intl.DateTimeFormat("de-DE",{timeZone:berlin,weekday:"short",day:"2-digit",month:"2-digit"});
const shortDate = new Intl.DateTimeFormat("de-DE",{timeZone:berlin,day:"2-digit",month:"2-digit",year:"numeric"});
function shiftDay(day, offset) {
  const utc = new Date(day+"T00:00:00Z");
  utc.setUTCDate(utc.getUTCDate()+offset);
  return utc.toISOString().slice(0,10);
}
function monday(day) {
  const weekdayNumber = new Date(day+"T00:00:00Z").getUTCDay();
  return shiftDay(day,-((weekdayNumber+6)%7));
}
function sharedRow(calendar) {
  if (!calendar) return undefined;
  const id = normalizeAdviser(calendar.id);
  const names = [calendar.summaryOverride,calendar.summary].map(normalizeAdviser).filter(Boolean);
  return sharedRows.find(row=>row.aliases.includes(id)) ??
    sharedRows.find(row=>names.some(name=>row.aliases.includes(name)));
}
function profileFor(calendar) { return sharedRow(calendar)?.data; }
async function sharedRequest(method, body) {
  const requestOptions = {method,headers:{Authorization:"Bearer "+token}};
  if (body) {
    requestOptions.headers["Content-Type"] = "application/json";
    requestOptions.body = JSON.stringify(body);
  }
  return request(sharedEndpoint,requestOptions);
}
function refreshShared(updateView = true) {
  if (!token) return;
  if (sharedPendingToken===token) return sharedPendingRequest;
  const currentToken = token;
  sharedPendingToken = currentToken;
  sharedPendingRequest = fetchSharedProfiles(updateView,currentToken);
  return sharedPendingRequest;
}
async function fetchSharedProfiles(updateView,currentToken) {
  const mutation = sharedMutation;
  try {
    const data = await sharedRequest("GET");
    if (token!==currentToken || mutation!==sharedMutation) return;
    const before = profileFor(selectedCalendar);
    const changed = !sharedAvailable || JSON.stringify(sharedRows)!==JSON.stringify(data.profiles);
    sharedRows = data.profiles;
    sharedAvailable = true;
    sharedNeedsAuth = false;
    sharedFailure = "";
    byId("shared-reauth").hidden = true;
    byId("shared-status").textContent = sharedRows.length+" gemeinsame Beraterprofile";
    if (changed && updateView) {
      drawAdvisers();
      renderPlanningProfile();
      if (before!==profileFor(selectedCalendar) && JSON.stringify(before)!==JSON.stringify(profileFor(selectedCalendar))) applySelectedProfile(before,false);
    }
  } catch (error) {
    if (token!==currentToken) return;
    const needsAuth = [401,403].includes(error.httpStatus);
    sharedNeedsAuth = needsAuth;
    sharedFailure = needsAuth ? "Google-Freigabe fehlt oder ist abgelaufen." : "Die Teamprofile sind gerade nicht erreichbar.";
    byId("shared-reauth").hidden = !needsAuth;
    byId("shared-status").textContent = needsAuth ? "Bitte bestätige dein Google-Firmenkonto für die gemeinsamen Beraterprofile." :
      "Gemeinsame Beraterprofile sind gerade nicht erreichbar.";
    if (needsAuth) {
      sharedRows = [];
      sharedAvailable = false;
      if (updateView && selectedCalendar) { drawAdvisers(); renderPlanningProfile(); }
    }
  } finally { if (sharedPendingToken===currentToken) sharedPendingToken = ""; }
}

const planningWeekdays = ["So","Mo","Di","Mi","Do","Fr","Sa"];
function planningDays(days) {
  const clean = new Set(days);
  if (clean.size===7) return "Mo–So";
  if (clean.size===5 && [1,2,3,4,5].every(day=>clean.has(day))) return "Mo–Fr";
  if (clean.size===6 && !clean.has(0)) return "Mo–Sa";
  return [1,2,3,4,5,6,0].filter(day=>clean.has(day)).map(day=>planningWeekdays[day]).join(", ") || "Keine";
}
function planningCard(profile, name, postal) {
  const num = (value, unit) => Number.isFinite(value) ? value+" "+unit : "Ohne Limit";
  const cards = [
    ["Termindauer",profile.duration+" Min."],["Arbeitstage",planningDays(profile.days)],
    ["Terminstart",profile.start+"–"+profile.end+" Uhr"],["Start-PLZ",postal || "Offen"],
    ["Max. Termine pro Tag",num(profile.maxDay,"Termine")],
  ];
  if (profile.satStart && profile.satEnd && profile.days.includes(6)) cards.push(["Terminstart Sa",profile.satStart+"–"+profile.satEnd+" Uhr"]);
  if (profile.windowEnd && profile.windowEnd!==profile.end) cards.push(["Terminzeit laut Vorgabe bis",profile.windowEnd+" Uhr"]);
  const tel = String(profile.phone ?? "").replace(/[^\d+]/g,"");
  const phone = tel ? '<p class="muted"><a href="tel:'+escapeHtml(tel)+'">'+escapeHtml(profile.phone)+'</a></p>' : '';
  return '<div class="plan-adviser-header"><div><h3>'+escapeHtml(name)+'</h3>'+phone+
    '</div><button type="button" class="secondary plan-pencil" id="plan-edit">Bearbeiten</button></div><dl>'+
    cards.map(([label,value])=>'<div><dt>'+escapeHtml(label)+'</dt><dd>'+escapeHtml(value)+'</dd></div>').join("")+'</dl>'+
    (profile.note ? '<p class="plan-notes muted">'+escapeHtml(profile.note)+'</p>' : '');
}
let planningCardVersion = 0;
function renderPlanningProfile() {
  const panel = byId("plan-adviser");
  const version = ++planningCardVersion;
  const calendar = selectedCalendar;
  if (!calendar || !sharedAvailable) {
    panel.replaceChildren();
    return;
  }
  const profile = profileFor(calendar);
  if (!profile) {
    panel.innerHTML = '<div class="plan-adviser-header"><h3>'+escapeHtml(adviserName(calendar))+
      '</h3><button type="button" class="secondary plan-pencil" id="plan-edit">Profil anlegen</button></div>'+
      '<p class="muted">Für diesen Kalender sind noch keine Vorgaben hinterlegt.</p>';
    byId("plan-edit").onclick = () => openProfile(calendar);
    return;
  }
  const draw = postal => {
    panel.innerHTML = planningCard(profile,adviserName(calendar),postal);
    byId("plan-edit").onclick = () => openProfile(calendar);
  };
  const postal = journeyOverrides.get(calendar.id) ?? profile.postal;
  draw(postal);
  if (!postal) loadAdviserLocations().then(people => {
    if (version!==planningCardVersion) return;
    const fallback = findHome(calendar,people);
    if (fallback) draw(fallback);
  }).catch(() => {});
}

function adviserName(calendar) {
  return profileFor(calendar)?.name || calendar.summaryOverride || calendar.summary || "Google-Kalender";
}
function drawAdvisers() {
  const container = byId("calendars");
  const search = byId("filter").value.trim().toLocaleLowerCase("de");
  const visible = calendars.filter(calendar => (adviserName(calendar)+" "+calendar.id).toLocaleLowerCase("de").includes(search))
    .sort((a,b) => adviserName(a).localeCompare(adviserName(b),"de",{sensitivity:"base"}));
  container.replaceChildren(...visible.map(calendar => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary adviser-pick";
    const dot = document.createElement("span");
    dot.className = "calendar-color";
    dot.setAttribute("aria-hidden","true");
    dot.style.setProperty("--event-color",validColor(calendar.backgroundColor));
    button.append(dot,adviserName(calendar)+(calendar.accessRole==="freeBusyReader" ? " · nur Belegtzeiten" : ""));
    button.setAttribute("aria-pressed",String(calendar === selectedCalendar));
    button.onclick = () => selectAdviser(calendar);
    const gear = document.createElement("button");
    gear.type = "button";
    gear.className = "secondary adviser-gear";
    gear.textContent = "⚙";
    gear.title = "Beraterprofil bearbeiten";
    gear.setAttribute("aria-label","Profil für "+adviserName(calendar)+" bearbeiten");
    gear.onclick = () => openProfile(calendar);
    const row = document.createElement("div");
    row.className = "adviser-row";
    row.append(button,gear);
    return row;
  }));
  if (!visible.length) container.textContent = "Keine passenden Berater gefunden.";
}
const profileDialog = byId("adviser-dialog");
const profileForm = byId("adviser-profile");
function openProfile(calendar) {
  editingCalendar = calendar;
  editingProfile = sharedRow(calendar);
  const profile = editingProfile?.data;
  for (const [field,key] of Object.entries(profileFields)) byId(field).value = profile?.[key] ?? "";
  byId("profile-save").disabled = !sharedAvailable;
  byId("profile-name").value = adviserName(calendar);
  const emailField = byId("profile-email");
  const fromCalendar = calendarEmail(calendar);
  emailField.value = fromCalendar || profile?.email || "";
  emailField.readOnly = Boolean(fromCalendar);
  byId("profile-email-source").textContent = fromCalendar ? "Aus dem Google-Kalender übernommen." : "Die E-Mail-Adresse kannst du hier hinterlegen.";
  byId("profile-postal").value = profile?.postal ?? "";
  byId("profile-duration").value = profile?.duration ?? defaultAppointmentMinutes;
  byId("profile-start").value = profile?.start ?? "08:00";
  byId("profile-end").value = profile?.end ?? "18:00";
  for (const box of profileForm.querySelectorAll("[name=workday]")) box.checked = (profile?.days ?? [1,2,3,4,5]).includes(Number(box.value));
  byId("profile-error").textContent = sharedAvailable ? "" : "Bestätige dein Google-Firmenkonto, um Teamprofile zu bearbeiten.";
  profileDialog.showModal();
  const field = byId("profile-postal");
  field.placeholder = "Aus der Vertrieblerkarte";
  loadAdviserLocations().then(people => {
    if (profileDialog.open && editingCalendar===calendar && !field.value) {
      const postal = findHome(calendar,people);
      if (postal) field.placeholder = postal+" aus der Vertrieblerkarte";
    }
  }).catch(() => {});
}
const profileFields = {
  "profile-salutation":"salutation","profile-email":"email","profile-phone":"phone","profile-window-end":"windowEnd","profile-sat-start":"satStart","profile-sat-end":"satEnd",
  "profile-max-day":"maxDay","profile-note":"note"
};
function applySelectedProfile(previous, forceDuration) {
  if (!selectedCalendar) return;
  const profile = profileFor(selectedCalendar);
  byId("calendar-title").textContent = adviserName(selectedCalendar);
  renderPlanningProfile();
  if (forceDuration || Number(byId("duration").value)===(previous?.duration ?? defaultAppointmentMinutes)) {
    byId("duration").value = profile?.duration ?? defaultAppointmentMinutes;
  }
  clearCalculation();
  if (loadedWeek) drawWeek();
  if (activeSearch) calculateWeek(false);
  else if (journeyDay) openJourney(journeyDay,undefined,false);
}
byId("profile-cancel").onclick = () => profileDialog.close();
profileForm.onsubmit = async event => {
  event.preventDefault();
  if (!sharedAvailable || !editingCalendar) return;
  const start = byId("profile-start").value, end = byId("profile-end").value;
  const name = byId("profile-name").value.trim();
  const extra = Object.fromEntries(Object.entries(profileFields).map(([field,key])=>[key,byId(field).value.trim()]));
  if (!name || end<start || Boolean(extra.satStart)!==Boolean(extra.satEnd) || extra.satEnd<extra.satStart) {
    byId("profile-error").textContent = "Prüfe den Namen sowie den ersten und letzten Terminstart.";
    return;
  }
  const calendar = editingCalendar;
  const opened = editingProfile;
  const currentToken = token;
  const profile = {...extra,name,postal:byId("profile-postal").value.trim(),duration:Number(byId("profile-duration").value),start,end,
    buffer:0,bufferMode:"extra",maxKm:opened?.data?.maxKm ?? null,maxTravel:opened?.data?.maxTravel ?? null,
    days:Array.from(profileForm.querySelectorAll("[name=workday]:checked"),box => Number(box.value))};
  profile.maxDay = profile.maxDay ? Number(profile.maxDay) : null;
  byId("profile-save").disabled = true;
  byId("profile-error").textContent = "Profil wird für das Team gespeichert …";
  try {
    const data = await sharedRequest("PUT",{calendarId:calendar.id,key:opened?.key,revision:opened?.revision,data:profile});
    if (token!==currentToken) return;
    const saved = data.profile;
    sharedMutation++;
    sharedRows = [...sharedRows.filter(row=>row.key!==saved.key),saved];
    journeyOverrides.delete(calendar.id);
    profileDialog.close();
    drawAdvisers();
    if (calendar===selectedCalendar) applySelectedProfile(opened?.data,true);
  } catch (error) {
    if (error.httpStatus===409) {
      byId("profile-error").textContent = "Das Profil wurde inzwischen geändert. Schließe es und öffne es erneut.";
      await refreshShared();
    } else byId("profile-error").textContent = "Das Profil konnte nicht gespeichert werden. Prüfe deine Google-Verbindung und die Eingaben.";
  } finally { byId("profile-save").disabled = !sharedAvailable; }
};
function workPeriod(day,calendar = selectedCalendar) {
  const profile = profileFor(calendar);
  if (!profile) return null;
  const dow = new Date(day+"T00:00:00Z").getUTCDay();
  const asMinute = input => { const [h,m] = input.split(":").map(Number); return h*60+m; };
  const start = asMinute(dow===6 && profile.satStart ? profile.satStart : profile.start);
  const end = asMinute(dow===6 && profile.satEnd ? profile.satEnd : profile.end);
  return {start,end,off:!profile.days.includes(dow)};
}
function workShading(day,first,last) {
  const work = workPeriod(day);
  if (!work) return "";
  const from = first*60, to = last*60;
  const spans = work.off ? [[from,to]] : [[from,Math.min(to,work.start)],[Math.max(from,work.end),to]];
  return spans.filter(([a,b])=>b>a).map(([a,b])=>'<div class="timeline-off" aria-hidden="true" style="--top:'+
    (a-from)*.8+'px;--height:'+(b-a)*.8+'px"></div>').join("");
}
function clearCalculation() {
  revision++;
  byId("calculate").disabled = false;
  routePlan = null;
  planStatus("");
}
function selectAdviser(calendar) {
  hideJourney();
  selectedCalendar = calendar;
  renderPlanningProfile();
  byId("duration").value = profileFor(calendar)?.duration ?? defaultAppointmentMinutes;
  drawAdvisers();
  clearCalculation();
  loadWeek();
}
function setDay(day) {
  if (!day) return;
  selectedDay = day;
  if (loadedWeek === monday(day)) drawWeek();
  else { hideJourney(); clearCalculation(); loadWeek(); }
}
function eventQuery(from,to) {
  return {singleEvents:"true",orderBy:"startTime",timeZone:berlin,timeMin:new Date(calendarMidnight(from)).toISOString(),
    timeMax:new Date(calendarMidnight(to)).toISOString(),fields:"nextPageToken,items(id,status,transparency,start,end,summary,location,description,colorId,attendees(email,displayName,self,organizer,resource),hangoutLink,extendedProperties(private))"};
}
async function calendarEvents(calendar, from, to, accessToken) {
  const query = eventQuery(from,to);
  if (calendar.accessRole!=="freeBusyReader") {
    return googleItems("calendars/"+encodeURIComponent(calendar.id)+"/events",query,accessToken);
  }
  const response = await request(calendarBase+"freeBusy",{
    method:"POST",headers:{Authorization:"Bearer "+accessToken,"Content-Type":"application/json"},
    body:JSON.stringify({timeMin:query.timeMin,timeMax:query.timeMax,timeZone:berlin,items:[{id:calendar.id}]})
  });
  const result = response.calendars?.[calendar.id];
  if (!result || result.errors?.length) throw new Error("Belegtzeiten konnten nicht geladen werden.");
  return (result.busy ?? []).map(period => ({
    summary:"Belegt",start:{dateTime:period.start},end:{dateTime:period.end}
  }));
}
function fetchWeekEvents(calendar, from, accessToken, refresh = false) {
  const key = JSON.stringify([calendar.id,from,calendar.accessRole]);
  const cached = weekCache.get(key);
  if (!refresh && cached && Date.now()-cached.loadedAt<weekCacheMs) return cached.events;
  if (pendingWeeks.has(key)) return pendingWeeks.get(key);
  const job = calendarEvents(calendar,from,shiftDay(from,7),accessToken).then(items => {
    const events = normalizeEvents(items,true);
    if (pendingWeeks.get(key)===job && token===accessToken) {
      weekCache.delete(key);
      if (weekCache.size>=24) weekCache.delete(weekCache.keys().next().value);
      weekCache.set(key,{events,loadedAt:Date.now()});
    }
    return events;
  }).finally(() => {
    if (pendingWeeks.get(key)===job) pendingWeeks.delete(key);
  });
  pendingWeeks.set(key,job);
  return job;
}
async function loadWeek(background = false) {
  if (!selectedCalendar || !token || endIdleSession()) return;
  const current = ++weekVersion;
  const from = monday(selectedDay);
  const calendar = selectedCalendar;
  const accessToken = token;
  const range = shortDate.format(calendarMidnight(from))+" – "+shortDate.format(calendarMidnight(shiftDay(from,6)));
  const retry = byId("week-retry");
  const weekStatus = byId("week-status");
  if (!background) {
    retry.hidden = true;
    loadedWeek = "";
    weekEvents = [];
    byId("calendar-title").textContent = adviserName(calendar);
    weekStatus.textContent = range+" · Kalender wird geladen …";
    byId("week").replaceChildren();
    }
  function showExpiredWeek() {
    googleTokenExpired();
    if (!background) {
      weekStatus.textContent = range+" · Google-Zugriff abgelaufen.";
      retry.textContent = "Google-Zugriff erneuern";
      retry.hidden = false;
    }
  }
  if (needsGoogleToken()) {
    showExpiredWeek();
    return;
  }
  try {
    const nextEvents = await fetchWeekEvents(calendar,from,accessToken,background);
    if (current !== weekVersion || token!==accessToken) return;
    if (background && JSON.stringify(weekEvents) === JSON.stringify(nextEvents)) return;
    if (background && (routePlan || byId("calculate").disabled)) {
      clearCalculation();

    }
    weekEvents = nextEvents;
    loadedWeek = from;
    weekStatus.textContent = range+(weekEvents.length ? "" : " · Keine Termine in dieser Woche");
    drawWeek();
    if (calendar.accessRole==="freeBusyReader") planStatus("Dieser Kalender gibt nur Belegtzeiten frei. Für Fahrzeiten werden Terminorte benötigt.");
    else if (activeSearch) calculateWeek(false);
    else if (journeyDay) openJourney(journeyDay,undefined,false);
  } catch (error) {
    if (current !== weekVersion || token!==accessToken) return;
    if (error.httpStatus === 401) showExpiredWeek();
    else if (!background) {
      const reason = error.httpStatus===403 ? "Google verweigert den Kalenderzugriff (HTTP 403)." :
        error.httpStatus===429 ? "Google erhält gerade zu viele Anfragen (HTTP 429)." :
        error.httpStatus ? "Google meldet HTTP "+error.httpStatus+"." :
        "Kalender konnte gerade nicht geladen werden.";
      weekStatus.textContent = range+" · "+reason;
      retry.textContent = "Woche erneut laden";
      retry.hidden = false;
    }
  }
}
function validColor(value) {
  return /^#[0-9a-f]{6}$/i.test(value ?? "") ? value : "#86b69b";
}
function eventColor(event) {
  return validColor(eventColors[event.colorId]?.background || selectedCalendar?.backgroundColor);
}
function wallMinute(stamp) {
  const parts = clock.formatToParts(stamp);
  return Number(parts.find(part => part.type==="hour").value)*60+Number(parts.find(part => part.type==="minute").value);
}
function dayBlocks(day) {
  const start = calendarMidnight(day), end = calendarMidnight(day,1);
  const items = weekEvents.filter(event => event.start<end && event.end>start);
  const bookings = items.filter(event => event.timed).map(event => ({
    ...event, top:event.start<=start ? 0 : wallMinute(event.start), bottom:event.end>=end ? 1440 : wallMinute(event.end)
  }));
  const slots = (routePlan?.week===loadedWeek ? upcomingRouteSlots(day) : []).map(slot => ({
    ...slot,day,fit:true,top:wallMinute(slot.earliest),bottom:slot.latestStart+slot.duration*60000>=end ? 1440 : wallMinute(slot.latestStart+slot.duration*60000)
  }));
  return {day,allDay:items.filter(event => !event.timed),blocks:[...bookings,...slots].sort((a,b) => a.top-b.top || b.bottom-a.bottom)};
}
function positionBlocks(blocks) {
  const lanes = [];
  let group = [], clusterEnd = 0;
  function flush() {
    for (const block of group) block.columns = lanes.length;
    group = [];
    lanes.length = 0;
  }
  for (const block of blocks) {
    if (group.length && block.top>=clusterEnd) flush();
    let lane = lanes.findIndex(end => end<=block.top);
    if (lane<0) lane = lanes.length;
    lanes[lane] = block.bottom;
    block.lane = lane;
    clusterEnd = Math.max(clusterEnd,block.bottom);
    group.push(block);
  }
  flush();
  return blocks;
}
function timelineBlock(block, firstHour, plan) {
  const top = (block.top-firstHour*60)*.8;
  const height = Math.max(2,(block.bottom-block.top)*.8);
  const width = 100/block.columns;
  const style = '--top:'+top+'px;--height:'+height+'px;--offset:'+(width*block.lane)+'%;--width:'+width+
    '%;--event-color:'+eventColor(block);
  if (block.fit) return '<button type="button" class="timeline-block fit'+(block.tight ? ' tight' : '')+(block.best ? ' best-fit' : '')+'" data-journey-day="'+block.day+'" data-journey-slot="'+block.earliest+'" style="'+style+'" title="'+escapeHtml(markerDetails(block))+'">'+
    '<strong class="fit-title">'+(block.best ? '★ Bester Vorschlag' : block.tight ? 'Knapp · Vorschlag' : '✓ Vorschlag')+'</strong>'+
    '<time class="fit-time">'+recommendationRange(block)+'</time>'+
    '<span>Hin: '+(block.towardAssumed ? '30 Min. pauschal'+(block.towardPadded>30 ? ' → '+block.towardPadded+' Min.' : '') : minutes(block.toward)+' → '+block.towardPadded+' Min.')+' · '+
      (block.endOfDay ? 'kein Folgetermin' : 'Weiter: '+(block.onwardAssumed ? '30 Min. pauschal'+(block.onwardPadded>30 ? ' → '+block.onwardPadded+' Min.' : '') : minutes(block.onward)+' → '+block.onwardPadded+' Min.'))+'</span></button>';
  const range = clock.format(block.start)+'–'+clock.format(block.end);
  const travel = plan?.times.get(block.postal);
  const travelLabel = Number.isFinite(travel?.to) && Number.isFinite(travel?.from)
    ? ' · '+minutes(travel.to)+' Min. zur neuen PLZ, '+minutes(travel.from)+' Min. von dort hierher' : '';
  return '<div class="timeline-block'+(block.transparent ? ' transparent' : '')+'" tabindex="0" style="'+style+
    '" title="'+escapeHtml(range+' · '+block.title+travelLabel)+'"><time>'+range+'</time><strong>'+
    escapeHtml(block.title)+'</strong>'+(travelLabel ? '<br><span>'+escapeHtml(travelLabel.slice(3))+'</span>' : '')+'</div>';
}
function drawWeek() {
  const currentDay = selectedDay;
  const dates = timelineMode==="day" ? [currentDay] : Array.from({length:7},(_,i) => shiftDay(loadedWeek,i));
  const days = dates.map(dayBlocks);
  const blocks = days.flatMap(day => day.blocks);
  const firstHour = Math.min(7,...blocks.map(block => Math.floor(block.top/60)));
  const lastHour = Math.max(23,...blocks.map(block => Math.ceil(block.bottom/60)));
  const hours = lastHour-firstHour;
  const header = days.map(({day}) => '<div class="timeline-head"><button type="button" class="day-pick" data-day="'+day+
      '" aria-pressed="'+(day===currentDay)+'">'+weekday.format(calendarMidnight(day))+'</button></div>').join("");
  const allDay = days.some(day => day.allDay.length) ? '<div class="timeline-all">Ganzt.</div>'+days.map(day =>
    '<div class="timeline-all">'+day.allDay.map(event => '<div class="week-event" style="--event-color:'+
      eventColor(event)+'">'+escapeHtml(event.title)+'</div>').join("")+'</div>').join("") : "";
  const ruler = Array.from({length:hours},(_,i) => '<span class="timeline-hour">'+String(i+firstHour).padStart(2,"0")+':00</span>').join("");
  const columns = days.map(day => '<div class="timeline-body" aria-label="'+weekday.format(calendarMidnight(day.day))+'">'+
      workShading(day.day,firstHour,lastHour)+positionBlocks(day.blocks).map(block => timelineBlock(block,firstHour,routePlan)).join("")+'</div>').join("");
  const week = byId("week");
  const x = week.scrollLeft, y = week.scrollTop;
  week.innerHTML = '<div class="timeline" style="--columns:'+days.length+';--hours:'+hours+'">'+
    '<div class="timeline-head timeline-clock">Uhr</div>'+header+allDay+'<div class="timeline-ruler">'+ruler+'</div>'+columns+'</div>';
  week.scrollLeft = x;
  week.scrollTop = y;
  week.querySelectorAll("[data-day]").forEach(button => {
    button.onclick = () => { const day = button.dataset.day; setDay(day); openJourney(day); };
  });
  week.querySelectorAll("[data-journey-slot]").forEach(button => {
    button.onclick = () => {
      const day = button.dataset.journeyDay;
      setDay(day);
      openJourney(day,Number(button.dataset.journeySlot));
    };
  });
}
function setTimelineMode(mode) {
  timelineMode = mode;
  byId("week-view").setAttribute("aria-pressed",String(mode==="week"));
  byId("day-view").setAttribute("aria-pressed",String(mode==="day"));
  if (loadedWeek) drawWeek();
}
byId("week-view").onclick = () => setTimelineMode("week");
byId("day-view").onclick = () => setTimelineMode("day");
async function refreshCalendar() {
  if (endIdleSession() || document.hidden || !token) return;
  if (needsGoogleToken()) { googleTokenExpired(); return; }
  refreshShared();
  if (!selectedCalendar || !loadedWeek || refreshingWeek) return;
  refreshingWeek = true;
  try { await loadWeek(true); } finally { refreshingWeek = false; }
}
setInterval(refreshCalendar,40000+Math.floor(Math.random()*10001));
document.addEventListener("visibilitychange",refreshCalendar);
document.addEventListener("pointerdown",recordActivity);
document.addEventListener("keydown",recordActivity);
byId("filter").oninput = drawAdvisers;
byId("today").onclick = () => setDay(dateFormatter.format(new Date()));
byId("prev").onclick = () => setDay(shiftDay(selectedDay,-7));
byId("next").onclick = () => setDay(shiftDay(selectedDay,7));
byId("week-retry").onclick = () => {
  if (endIdleSession()) return;
  if (needsGoogleToken()) startGoogleConnection();
  else loadWeek();
};

function geocode(postal) {
  if (!geocodes.has(postal)) {
    const job = geocodeQueue.then(async () => {
      const remaining = Math.max(0,1100-(Date.now()-geocodeLast));
      if (remaining) await new Promise(resolve => setTimeout(resolve,remaining));
      geocodeLast = Date.now();
      const url = new URL(config.geocoder || "https://nominatim.openstreetmap.org/search");
      url.search = new URLSearchParams({format:"json",countrycodes:"de",postalcode:postal,limit:"1"});
      const data = await request(url);
      const point = data[0];
      if (!point) return null;
      const coords = [Number(point.lon),Number(point.lat)];
      return coords.every(Number.isFinite) ? coords : null;
    });
    geocodeQueue = job.catch(() => {});
    geocodes.set(postal,job);
    job.catch(() => geocodes.delete(postal));
  }
  return geocodes.get(postal);
}
const driveLegs = new Map();
function getDrives(target, postals) {
  const key = target+"|"+[...postals].sort().join(",");
  if (drives.has(key)) return drives.get(key);
  const job = (async () => {
    const targetLookup = geocode(target).catch(() => null);
    const result = new Map();
    const missing = postals.filter(postal => {
      const known = driveLegs.get(target+"|"+postal);
      if (known) result.set(postal,known);
      return !known;
    });
    const [targetCoord,...coords] = await Promise.all([targetLookup,...missing.map(postal => geocode(postal).catch(() => null))]);
    if (!targetCoord) throw new Error("Die neue PLZ konnte nicht aufgelöst werden.");
    result.set(target,{to:0,from:0,coord:targetCoord});
    const resolved = missing.map((postal,index) => ({postal,coord:coords[index]})).filter(item => item.coord);
    if (!resolved.length) return result;
    const positions = [targetCoord,...resolved.map(item => item.coord)].map(coord => coord.join(",")).join(";");
    const table = (config.routing || "https://router.project-osrm.org")+"/table/v1/driving/"+positions+"?annotations=duration";
    const data = await request(table);
    if (data.code !== "Ok" || !data.durations) throw new Error("Fahrzeiten konnten nicht berechnet werden.");
    resolved.forEach((item,index) => {
      const leg = {to:data.durations[index+1]?.[0],from:data.durations[0]?.[index+1],coord:item.coord};
      result.set(item.postal,leg);
      if (Number.isFinite(leg.to) && Number.isFinite(leg.from)) {
        if (driveLegs.size>=400) driveLegs.delete(driveLegs.keys().next().value);
        driveLegs.set(target+"|"+item.postal,leg);
      }
    });
    return result;
  })();
  if (drives.size>=48) drives.delete(drives.keys().next().value);
  drives.set(key,job);
  job.then(result => {
    if (result.size!==postals.length+1 && drives.get(key)===job) drives.delete(key);
  },() => { if (drives.get(key)===job) drives.delete(key); });
  return job;
}
function eventPostal(event) {
  function plain(value) {
    return String(value ?? "")
      .replace(/<\s*br\b[^>]*>|<\/(?:p|div|li)>/gi,"\n")
      .replace(/<[^>]*>/g," ")
      .replace(/&(?:nbsp|#160|#xA0);/gi," ")
      .replace(/https?:\/\/[^\s<>]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi," ");
  }
  function candidates(value) {
    const clean = plain(value);
    const explicit = clean.match(/\b(?:plz|postleitzahl|postal(?:\s+code)?)\s*[:=–-]?\s*(?:D[E]?[- ])?(\d{5})(?!\d)/i);
    if (explicit) return {postal:explicit[1],rank:3};
    const lines = clean.split(/\r?\n/).filter(line=>!/^\s*(?:tel(?:efon)?|mobil|handy|fax|kundennummer|vorgangsnummer|auftragsnummer)\b/i.test(line));
    const text = lines.join("\n");
    const address = text.match(/(?:^|[^\p{L}\d])(?:D[E]?[- ])?(\d{5})(?=[\t ,]+(?:[\p{L}][\p{L}\p{M}'’-]*))/imu);
    if (address) return {postal:address[1],rank:2};
    const values = new Set(Array.from(text.matchAll(/(?:^|[^\p{L}\d])(\d{5})(?![\p{L}\d])/gu),match=>match[1]));
    return values.size===1 ? {postal:values.values().next().value,rank:1} : null;
  }
  const routeLocation = candidates(event.location);
  if (routeLocation) return routeLocation.postal;
  const title = candidates(event.summary), description = candidates(event.description);
  return ((description?.rank ?? 0)>(title?.rank ?? 0) ? description : title ?? description)?.postal;
}
function normalizeEvents(items, includeFree = false) {
  return items.filter(event => event.status !== "cancelled" && (includeFree || event.transparency !== "transparent")).map(event => {
    const timed = Boolean(event.start?.dateTime && event.end?.dateTime);
    const start = timed ? Date.parse(event.start.dateTime) : event.start?.date ? calendarMidnight(event.start.date) : NaN;
    const end = timed ? Date.parse(event.end.dateTime) : event.end?.date ? calendarMidnight(event.end.date) : NaN;
    const postal = timed ? eventPostal(event) : undefined;
    return {start,end,timed,postal,transparent:event.transparency === "transparent",colorId:event.colorId,title:event.summary || "Termin ohne Titel"};
  }).filter(event => Number.isFinite(event.start) && event.end>event.start)
    .sort((a,b) => a.start-b.start || b.end-a.end);
}
function paddedMinutes(seconds) {
  return Math.ceil(seconds/900)*15;
}
const missingPostalTravelSeconds = 30*60;
const floorMinute=stamp=>Math.floor(stamp/60000)*60000;
const bookingInterval=15*60000;
const floorQuarter=stamp=>Math.floor(stamp/bookingInterval)*bookingInterval;
const ceilQuarter=stamp=>Math.ceil(stamp/bookingInterval)*bookingInterval;
function upcomingRouteSlots(day,now=Date.now()) {
  const slots=routePlan?.days.get(day) ?? [];
  const first=floorMinute(now);
  return slots.filter(slot=>slot.recommended>=first);
}
function gap(before, after, times, duration, lowerBound, upperBound, startLimits) {
  if (!before?.timed || !after?.timed || before.end>=after.start) return null;
  const towardAssumed = !before.postal && !before.home;
  const onwardAssumed = !after.postal && !after.endOfDay;
  const toward = towardAssumed ? missingPostalTravelSeconds : times.get(before.postal)?.to;
  const onward = after.endOfDay ? 0 : onwardAssumed ? missingPostalTravelSeconds : times.get(after.postal)?.from;
  if (!Number.isFinite(toward) || !Number.isFinite(onward)) return null;
  const availableFrom = Math.max(lowerBound,before.end);
  const availableUntil = Math.min(upperBound,after.start);
  const towardPadded = paddedMinutes(toward);
  const onwardPadded = paddedMinutes(onward);
  const rawArrival = availableFrom+minutes(toward)*60000;
  const rawDeparture = availableUntil-(minutes(onward)+duration)*60000;
  const rawStart = ceilQuarter(Math.max(rawArrival,startLimits?.first ?? -Infinity));
  const rawLast = floorQuarter(Math.min(rawDeparture,startLimits?.last ?? Infinity));
  if (rawLast<rawStart) return null;
  const safeArrival = availableFrom+towardPadded*60000;
  const safeDeparture = availableUntil-(onwardPadded+duration)*60000;
  const safeStart = ceilQuarter(Math.max(safeArrival,startLimits?.first ?? -Infinity));
  const safeLast = floorQuarter(Math.min(safeDeparture,startLimits?.last ?? Infinity));
  const tight = safeLast<safeStart;
  return {earliest:tight ? rawStart : safeStart,latestStart:tight ? rawLast : safeLast,
    waitFrom:tight ? rawArrival : safeArrival,waitUntil:tight ? rawDeparture : safeDeparture,
    lastAllowedStart:startLimits?.last ?? Infinity,
    toward,onward,towardPadded,onwardPadded,towardAssumed,onwardAssumed,duration,tight,availableFrom,availableUntil,
    beforePostal:before.postal,afterPostal:after.postal,fromHome:Boolean(before.home),endOfDay:Boolean(after.endOfDay),
    rawSlack:Math.round((rawDeparture-rawArrival)/60000),paddedSlack:Math.round((safeLast-safeStart)/60000)};
}
function findRouteSlots(events, times, duration, lowerBound, upperBound, home, morningStart, startLimits) {
  let previous = home ? {timed:true,home:true,postal:home,end:morningStart} : undefined;
  const slots = [];
  for (const event of events) {
    const candidate = gap(previous,event,times,duration,lowerBound,upperBound,startLimits);
    if (candidate) slots.push(recommendStart(candidate));
    if (!previous || event.end>previous.end) previous = event;
  }
  if (startLimits) {
    const finalSlot = gap(previous,{timed:true,start:upperBound,endOfDay:true},times,duration,lowerBound,upperBound,startLimits);
    if (finalSlot) slots.push(recommendStart(finalSlot));
  }
  return slots;
}
function recommendStart(slot) {
  const preferred = slot.endOfDay ? slot.earliest : slot.fromHome ? slot.latestStart :
    ceilQuarter((slot.waitFrom+slot.waitUntil)/2);
  const recommended = Math.max(slot.earliest,Math.min(slot.latestStart,preferred));
  const waitBefore = slot.fromHome ? 0 : Math.round((recommended-slot.waitFrom)/60000);
  const waitAfter = slot.endOfDay ? 0 : Math.round((slot.waitUntil-recommended)/60000);
  return {...slot,recommended,waitBefore,waitAfter};
}
function bestWeeklySlot(days) {
  const candidates = Array.from(days.values()).flat();
  candidates.sort((a,b) => Number(a.tight)-Number(b.tight) ||
    Math.max(a.waitBefore,a.waitAfter)-Math.max(b.waitBefore,b.waitAfter) ||
    a.waitBefore+a.waitAfter-b.waitBefore-b.waitAfter ||
    a.toward+a.onward-b.toward-b.onward ||
    a.recommended-b.recommended);
  return candidates[0];
}
function recommendationRange(slot) {
  return clock.format(slot.recommended)+'–'+clock.format(slot.recommended+slot.duration*60000);
}
function travelSummary(seconds,padded,assumed) {
  return minutes(seconds)+" Min. "+(assumed ? "pauschal" : "geschätzt")+", "+padded+" Min. eingeplant";
}
function markerDetails(slot) {
  const start = clock.format(slot.earliest);
  const last = clock.format(slot.latestStart);
  return 'Möglicher Terminstart: '+(start===last ? start : start+'–'+last)+' Uhr · '+slot.duration+
    ' Min. Termin · Hin: '+travelSummary(slot.toward,slot.towardPadded,slot.towardAssumed)+' · '+
    (slot.endOfDay ? 'kein Folgetermin' : 'Weiter: '+travelSummary(slot.onward,slot.onwardPadded,slot.onwardAssumed));
}

function startGoogleConnection(fromPlanner = false) {
  if (!config.clientId) {
    status("Google-Kalender ist noch nicht eingerichtet. Eine Google-OAuth-Webclient-ID fehlt.");
    return;
  }
  if (!window.google?.accounts?.oauth2) {
    const message = "Google-Anmeldung konnte nicht geladen werden. Bitte lade die Seite neu.";
    if (fromPlanner) planStatus(message); else status(message);
    return;
  }
  const attempt = ++oauthAttempt;
  const hint = googleAccount;
  const client = google.accounts.oauth2.initTokenClient({
    client_id:config.clientId,scope:googleScope,error_callback:() => {
      if (attempt!==oauthAttempt) return;
      const message = "Google-Anmeldung wurde geschlossen oder blockiert. Versuche es erneut.";
      if (fromPlanner) planStatus(message); else status(message);
    },
    callback:reply => {
      if (attempt!==oauthAttempt) return;
      if (!reply.access_token || !google.accounts.oauth2.hasGrantedAllScopes(reply,...googleScope.split(" "))) {
        const message = "Google-Kalenderzugriff wurde nicht freigegeben.";
        if (fromPlanner) planStatus(message); else status(message);
        return;
      }
      connect(reply.access_token,Date.now()+Number(reply.expires_in || 3600)*1000).catch(() => { reset(); status("Google-Kalender konnten nicht geladen werden."); });
    }
  });
  client.requestAccessToken(hint ? {login_hint:hint,prompt:""} : {prompt:"select_account"});
}
byId("connect").onclick = () => startGoogleConnection();
byId("shared-reauth").onclick = () => startGoogleConnection();
byId("disconnect").onclick = () => {
  const accessToken = token;
  reset();
  if (accessToken) window.google?.accounts?.oauth2.revoke(accessToken);
  status("Google-Verbindung getrennt.");
};
if (!config.clientId) {
  byId("connect").disabled = true;
  status("Google-Kalender ist noch nicht eingerichtet. Eine Google-OAuth-Webclient-ID fehlt.");
}

function hideJourney() {
  journeyDay = "";
  journeyVersion++;
  byId("journey").hidden = true;
  bookingOffer = null;
  byId("book-proposal").hidden = true;
  if (journeyLayers) journeyLayers.clearLayers();
}
function adviserNameParts(value) {
  return String(value ?? "").split("@")[0].normalize("NFD").replace(/[\u0300-\u036f]/g,"")
    .toLowerCase().match(/[a-z0-9]+/g) ?? [];
}
function normalizeAdviser(value) {
  return adviserNameParts(value).join("");
}
async function loadAdviserLocations() {
  if (!adviserLocations) {
    adviserLocations = (async () => {
      if (!window.supabase || !window.SUPABASE_URL || !window.SUPABASE_PUBLISHABLE_KEY) return [];
      const db = window.supabase.createClient(window.SUPABASE_URL,window.SUPABASE_PUBLISHABLE_KEY);
      const {data,error} = await window.portalPeople("people");
      if (error) throw error;
      return data ?? [];
    })();
    adviserLocations.catch(() => { adviserLocations = undefined; });
  }
  return adviserLocations;
}
function findHome(calendar, advisers) {
  const values = [calendar.summaryOverride,calendar.summary,calendar.id].filter(Boolean);
  const identities = new Set([...values.map(normalizeAdviser).filter(Boolean),...(sharedRow(calendar)?.aliases ?? [])]);
  if (identities.has("adechant")) identities.add("arthurdechant");
  const valid = advisers.map(person => ({
    name:normalizeAdviser(person.name),parts:adviserNameParts(person.name),postal:String(person.plz ?? "").trim()
  })).filter(person => /^\d{5}$/.test(person.postal));
  const exact = new Set(valid.filter(person => identities.has(person.name)).map(person => person.postal));
  if (exact.size) return exact.size===1 ? exact.values().next().value : "";
  const abbreviations = new Set(values.map(adviserNameParts)
    .filter(parts => parts.length>=2 && parts[0].length===1).map(parts => parts.join("")));
  const matches = new Set(valid.filter(({parts}) => parts.length>=2 &&
    abbreviations.has(parts[0][0]+parts.slice(1).join(""))).map(person => person.postal));
  return matches.size===1 ? matches.values().next().value : "";
}
function journeyStops(day, home, proposal, postal) {
  const start = calendarMidnight(day), end = calendarMidnight(day,1);
  const meetings = weekEvents.filter(event => event.timed && !event.transparent && event.start<end && event.end>start)
    .map(event => ({...event,kind:"existing"}));
  if (proposal) meetings.push({
    title:"Vorgeschlagener Termin",postal,start:proposal.recommended,end:proposal.recommended+proposal.duration*60000,kind:"proposed"
  });
  meetings.sort((a,b) => a.start-b.start);
  return [{title:"Startgebiet",postal:home,kind:"home"},...meetings];
}
function streetView(coords) {
  return "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint="+encodeURIComponent(coords[1]+","+coords[0]);
}
function legLabel(index) { return index<26 ? String.fromCharCode(65+index) : String(index+1); }
const journeyCache = new Map();
function roadRoute(coords) {
  const key = coords.map(coord => coord.join(",")).join(";");
  if (journeyCache.has(key)) return journeyCache.get(key);
  const job = request((config.routing || "https://router.project-osrm.org")+
    "/route/v1/driving/"+key+"?overview=full&geometries=geojson&steps=false")
    .then(data => {
      const result = data.routes?.[0];
      if (data.code!=="Ok" || !result?.geometry || result.legs?.length!==coords.length-1) throw Error("Fahrstrecke nicht verfügbar.");
      return result;
    });
  if (journeyCache.size>=60) journeyCache.delete(journeyCache.keys().next().value);
  journeyCache.set(key,job);
  job.catch(() => journeyCache.delete(key));
  return job;
}
function routeGroups(stops) {
  const groups = [];
  let current = [];
  for (const [index,stop] of stops.entries()) {
    if (stop.coord) current.push({coord:stop.coord,index});
    else {
      if (current.length>1) groups.push(current);
      current = [];
    }
  }
  if (current.length>1) groups.push(current);
  return groups;
}
function updateJourneyMap(stops,routes) {
  if (!window.L) return false;
  if (!journeyMap) {
    journeyMap = L.map("journey-map",{scrollWheelZoom:false}).setView([51.1657,10.4515],6);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",{
      maxZoom:19,attribution:"&copy; OpenStreetMap-Mitwirkende"
    }).addTo(journeyMap);
    journeyLayers = L.featureGroup().addTo(journeyMap);
  }
  journeyLayers.clearLayers();
  for (const route of routes) L.geoJSON(route.geometry,{style:{color:"#326a58",weight:5}}).addTo(journeyLayers);
  const markerGroups = new Map();
  stops.forEach((stop,index) => {
    if (!stop.coord) return;
    const key = stop.coord.join(",");
    if (!markerGroups.has(key)) markerGroups.set(key,[]);
    markerGroups.get(key).push({stop,index});
  });
  for (const items of markerGroups.values()) {
    const coords = items[0].stop.coord;
    const name = items.map(({index})=>legLabel(index)).join("/");
    const icon = L.divIcon({className:"journey-pin"+(items.some(({stop})=>stop.kind==="proposed")?" proposed":""),html:"<span>"+name+"</span>",iconSize:[25,25],iconAnchor:[12,12]});
    const popup = items.map(({stop,index})=>'<strong>'+legLabel(index)+' · '+escapeHtml(stop.title)+'</strong><br>PLZ '+escapeHtml(stop.postal)).join("<hr>");
    L.marker([coords[1],coords[0]],{icon,alt:name}).bindPopup(popup+'<p><a target="_blank" rel="noopener noreferrer" href="'+streetView(coords)+'">Street View am PLZ-Mittelpunkt</a></p>').addTo(journeyLayers);
  }
  journeyMap.invalidateSize();
  const bounds = journeyLayers.getBounds();
  if (bounds.isValid()) journeyMap.fitBounds(bounds,{padding:[30,30],maxZoom:12});
  else journeyMap.setView([51.1657,10.4515],6);
  return true;
}
function renderFitSummary(slot,target) {
  const length = Math.floor((slot.availableUntil-slot.availableFrom)/60000);
  const remainder = slot.tight
    ? (slot.endOfDay ? 'Mit aufgerundeter Anfahrt fehlen '+(-slot.paddedSlack)+' Min. bis zum spätesten Start.'
      : 'Nach Schätzung bleiben '+slot.rawSlack+' Min. übrig. Mit Rundung fehlen '+(-slot.paddedSlack)+' Min.')
    : (slot.endOfDay ? 'Die aufgerundete Anfahrt passt vor dem letzten möglichen Start.'
      : 'Mit aufgerundeter Fahrt bleiben '+slot.paddedSlack+' Min. übrig.');
  return '<div class="fit-review'+(slot.tight ? ' tight' : '')+'"><strong>'+(slot.best ? '★ Bester Vorschlag: ' : 'Vorgeschlagener Termin: ')+
    recommendationRange(slot)+' Uhr'+(slot.tight ? ' · knapp' : '')+'</strong>'+
    '<p>'+escapeHtml(markerDetails(slot))+'</p>'+
    '<p>Wartezeit vor Ort vor dem Termin: '+slot.waitBefore+' Min. · danach: '+slot.waitAfter+' Min. '+(slot.tight ? '(nach geschätzter Fahrt)' : '(nach aufgerundeter Fahrt)')+'</p>'+
    (slot.endOfDay ? '<p>Letzter möglicher Start: '+clock.format(slot.latestStart)+' Uhr · Termin '+slot.duration+' Min.</p>'
      : '<p>Lücke '+clock.format(slot.availableFrom)+'–'+clock.format(slot.availableUntil)+' Uhr · '+length+' Min. · Termin '+slot.duration+' Min.</p>')+
    '<p>'+(slot.fromHome ? 'Start-PLZ '+escapeHtml(slot.beforePostal) : 'Vorheriger Termin'+(slot.beforePostal ? ': PLZ '+escapeHtml(slot.beforePostal) : ' ohne PLZ'))+
    ' → '+escapeHtml(target)+': '+travelSummary(slot.toward,slot.towardPadded,slot.towardAssumed)+'</p>'+
    (slot.endOfDay ? '<p>Danach ist kein weiterer Termin eingetragen.</p>'
      : '<p>'+escapeHtml(target)+' → nächster Termin'+(slot.afterPostal ? ': PLZ '+escapeHtml(slot.afterPostal) : ' ohne PLZ')+
        ': '+travelSummary(slot.onward,slot.onwardPadded,slot.onwardAssumed)+'</p>')+
    '<p>'+remainder+'</p></div>';
}
async function openJourney(day, selectedSlot, scroll = true) {
  if (!selectedCalendar || !loadedWeek) return;
  const version = ++journeyVersion;
  const calendar = selectedCalendar;
  const prior = journeyDay===day && !scroll ? Number(byId("journey-option").value) : NaN;
  journeyDay = day;
  const candidates = upcomingRouteSlots(day);
  const proposal = candidates.find(slot => slot.earliest===(selectedSlot ?? prior)) ?? bestWeeklySlot(new Map([[day,candidates]]));
  const options = byId("journey-option");
  options.replaceChildren(...candidates.map(slot => {
    const option = document.createElement("option");
    option.value = String(slot.earliest);
    option.textContent = (slot.best ? "★ " : "")+recommendationRange(slot)+" Uhr · "+slot.duration+" Min.";
    return option;
  }));
  options.value = proposal ? String(proposal.earliest) : "";
  byId("journey-option-label").hidden = !candidates.length;
  byId("journey-heading").textContent = "Tagesroute · "+weekday.format(calendarMidnight(day));
  byId("journey").hidden = false;
  byId("journey-home").value = "";
  if (journeyLayers) journeyLayers.clearLayers();
  byId("journey-review").replaceChildren();
  byId("journey-fit-summary").innerHTML = proposal ? renderFitSummary(proposal,routePlan.target) : "";
  bookingOffer = proposal && ["owner","writer"].includes(calendar.accessRole) ? {calendar,proposal,day,postal:routePlan.target} : null;
  byId("book-proposal").hidden = !bookingOffer;
  byId("journey-stops").replaceChildren();
  if (scroll) byId("journey").scrollIntoView({block:"start"});
  byId("journey-status").textContent = "Tagesroute wird berechnet …";
  const profilePostal = profileFor(calendar)?.postal;
  const home = journeyOverrides.get(calendar.id) ?? (profilePostal ||
    await loadAdviserLocations().then(people=>findHome(calendar,people)).catch(()=> ""));
  if (version!==journeyVersion) return;
  byId("journey-home").value = home;
  byId("journey-source").textContent = (home ? "Start: "+(journeyOverrides.has(calendar.id)?"manuell gewählte PLZ.":profilePostal ? "PLZ aus dem Beraterprofil." : "PLZ aus der Vertrieblerkarte.") :
    "Keine eindeutige Start-PLZ in der Vertrieblerkarte. Du kannst sie oben eingeben.")+" Die Karte nutzt PLZ-Mittelpunkte.";
  const stops = journeyStops(day,home,proposal,routePlan?.target);
  await Promise.all(stops.map(async stop => { if (stop.postal) stop.coord = await geocode(stop.postal).catch(()=>null); }));
  if (version!==journeyVersion) return;
  const legs = new Map();
  const groups = routeGroups(stops);
  const routes = await Promise.all(groups.map(async group => {
    try {
      const route = await roadRoute(group.map(item=>item.coord));
      route.legs.forEach((leg,index)=>legs.set(group[index+1].index,leg));
      return route;
    } catch { return null; }
  }));
  if (version!==journeyVersion) return;
  const mapShown = updateJourneyMap(stops,routes.filter(Boolean));
  byId("journey-stops").innerHTML = stops.map((stop,index) => {
    const leg = legs.get(index);
    const previous = stops[index-1];
    const assumed = !leg && previous && (previous.kind!=="home" || previous.postal) && (!previous.postal || !stop.postal);
    const departure = index===0 && legs.has(1) && stops[1]?.start
      ? ' · Abfahrt ca. '+clock.format(stops[1].start-minutes(legs.get(1).duration)*60000)+' Uhr' : '';
    const conflict = leg && previous?.end && stop.start && stop.start-previous.end<minutes(leg.duration)*60000
      ? ' · ⚠ Zu wenig Zeit für die Fahrt' : '';
    return '<li class="'+stop.kind+'"><strong>'+legLabel(index)+' · '+escapeHtml(stop.title)+'</strong> · '+
      (stop.postal ? 'PLZ '+escapeHtml(stop.postal) : 'PLZ fehlt')+
      (stop.start ? ' · '+clock.format(stop.start)+'–'+clock.format(stop.end) : departure)+
      (leg ? ' · '+legLabel(index-1)+' → '+legLabel(index)+': '+minutes(leg.duration)+' Min. Fahrt' : assumed ? ' · '+legLabel(index-1)+' → '+legLabel(index)+': '+minutes(missingPostalTravelSeconds)+' Min. pauschal' : '')+conflict+
      (stop.coord ? ' · <a target="_blank" rel="noopener noreferrer" href="'+streetView(stop.coord)+'">Street View</a>' : '')+'</li>';
  }).join("");
  const partial = legs.size<stops.length-1;
  const total = [...legs.values()].reduce((sum,leg)=>sum+leg.duration,0);
  byId("journey-status").textContent = !mapShown ? "Karte konnte nicht geladen werden." : stops.length===1 ? "An diesem Tag gibt es keine Termine." :
    partial ? "Teilroute. Für einzelne Abschnitte fehlt eine PLZ oder eine berechenbare Fahrstrecke." : "";
  const proposedIndex = stops.findIndex(stop=>stop.kind==="proposed");
  let extra = null;
  if (proposedIndex>0 && proposedIndex+1<stops.length && legs.has(proposedIndex) && legs.has(proposedIndex+1)) {
    const direct = await roadRoute([stops[proposedIndex-1].coord,stops[proposedIndex+1].coord]).catch(()=>null);
    if (direct) extra = Math.round((legs.get(proposedIndex).duration+legs.get(proposedIndex+1).duration-direct.duration)/60);
  }
  if (version!==journeyVersion) return;
  const returns = home ? stops.slice(2).some((stop,index)=>stop.postal===home && stops[index+1].postal && stops[index+1].postal!==home) : false;
  const assessment = !home ? "Sternfahrt-Hinweis: Start-PLZ fehlt." : returns ?
    "Sternfahrt-Hinweis: Ein späterer Stopp führt zurück zur Start-PLZ." :
    "Sternfahrt-Hinweis: Kein eingetragener Zwischenstopp führt zurück zur Start-PLZ.";
  byId("journey-review").innerHTML = '<div class="journey-review"><strong>Routencheck</strong>'+
    (legs.size ? '<p>'+(partial?"Berechnete Teilstrecken":"Geschätzte Gesamtfahrzeit")+': '+minutes(total)+' Min.</p>' : '')+
    (extra!==null ? '<p>Zusätzliche Fahrzeit mit vorgeschlagenem Termin: '+(extra>=0?"+":"")+extra+' Min.</p>' :
      proposal ? '<p>Zusätzliche Fahrzeit konnte nicht verglichen werden.</p>' : '')+'<p>'+assessment+'</p></div>';
}
byId("journey-refresh").onclick = () => {
  if (!journeyDay || !selectedCalendar) return;
  const home = byId("journey-home").value.trim();
  if (home && !/^\d{5}$/.test(home)) {
    byId("journey-status").textContent = "Bitte gib eine fünfstellige Start-PLZ ein.";
    return;
  }
  if (home) journeyOverrides.set(selectedCalendar.id,home);
  else journeyOverrides.delete(selectedCalendar.id);
  renderPlanningProfile();
  if (activeSearch) calculateWeek(false);
  else openJourney(journeyDay,Number(byId("journey-option").value),false);
};
byId("journey-option").onchange = event => openJourney(journeyDay,Number(event.target.value),false);

form.onsubmit = event => {
  event.preventDefault();
  calculateWeek(true);
};
async function calculateWeek(explicit) {
  const target = explicit ? byId("postal").value.trim() : activeSearch?.target;
  const durationInput = byId("duration");
  const requestedDuration = Number(durationInput.value);
  if (!/^\d{5}$/.test(target ?? "")) {
    if (explicit) planStatus("Bitte gib eine fünfstellige PLZ ein, zum Beispiel 44227.");
    return;
  }
  if (!Number.isInteger(requestedDuration) || requestedDuration<5 || requestedDuration>480) {
    if (explicit) planStatus("Bitte gib eine Termindauer zwischen 5 und 480 Minuten ein.");
    return;
  }
  const duration = Math.ceil(requestedDuration/15)*15;
  durationInput.value = String(duration);
  if (explicit) {
    activeSearch = {target};
    saveLocal(searchStorageKey,activeSearch);
  }
  const selected = selectedCalendar;
  if (!selected || !token) {
    if (explicit) planStatus("Verbinde Google und wähle einen Kalender aus.");
    return;
  }
  if (endIdleSession()) return;
  if (needsGoogleToken()) {
    googleTokenExpired();
    if (explicit) {
      planStatus("Google-Zugriff wird erneuert. Danach wird die Woche geprüft.");
      startGoogleConnection(true);
    }
    return;
  }
  if (!sharedAvailable && explicit && sharedNeedsAuth) {
    planStatus("Bestätige dein Google-Firmenkonto. Danach wird die Woche automatisch geprüft.");
    startGoogleConnection(true);
    return;
  }
  if (!sharedAvailable && explicit) {
    planStatus("Teamvorgaben werden erneut geladen …");
    await refreshShared(false);
    if (selected!==selectedCalendar) return;
    if (sharedAvailable) {
      drawAdvisers();
      renderPlanningProfile();
    }
  }
  if (!sharedAvailable) {
    planStatus(sharedFailure || "Die Teamvorgaben werden noch geladen. Versuche es gleich erneut.");
    return;
  }
  const current = ++revision;
  const accessToken = token;
  if (selected.accessRole==="freeBusyReader") {
    planStatus("Dieser Kalender gibt nur Belegtzeiten frei. Für Fahrzeiten werden Terminorte benötigt.");
    return;
  }
  if (explicit) setTimelineMode("week");
  const day = selectedDay;
  const from = monday(day);
  const weekDates = Array.from({length:7},(_,i) => shiftDay(from,i));
  byId("calculate").disabled = explicit;
  routePlan = null;
  if (loadedWeek === from) drawWeek();
  planStatus("Termine und Fahrzeiten für die Woche werden berechnet …");
  try {
    const profile = profileFor(selected);
    const knownHome = journeyOverrides.get(selected.id) ?? (profile?.postal || undefined);
    const [calendarWeek, home] = await Promise.all([
      loadedWeek===from ? weekEvents : fetchWeekEvents(selected,from,accessToken),
      knownHome ?? loadAdviserLocations().then(people=>findHome(selected,people)).catch(()=> "")
    ]);
    if (current !== revision) return;
    const events = calendarWeek.filter(event=>!event.transparent);
    const allPostals = Array.from(new Set([home,...events.map(event => event.postal)].filter(postal => postal && postal !== target)));
    const limited = allPostals.slice(0,12);
    const times = await getDrives(target,limited);
    if (current !== revision) return;
    const now = new Date();
    const today = dateFormatter.format(now);
    const days = new Map(weekDates.map(date => {
      if (date<today) return [date,[]];
      const start = calendarMidnight(date), end = calendarMidnight(date,1);
      const eventsForDay = events.filter(event => event.start<end && event.end>start);
      const work = workPeriod(date,selected);
      const customerAppointments = eventsForDay.filter(event=>event.timed && event.postal).length;
      if (work?.off || (profile?.maxDay && customerAppointments>=profile.maxDay)) return [date,[]];
      const at = minute => calendarMidnight(date,0,Math.floor(minute/60))+(minute%60)*60000;
      const limits = work ? {first:at(work.start),last:at(work.end)} : null;
      const lower = date===today ? Math.max(start,floorMinute(now.getTime())) : start;
      return [date,findRouteSlots(eventsForDay,times,duration,lower,end,home,work ? start : calendarMidnight(date,0,8),limits)];
    }));
    const best = bestWeeklySlot(days);
    if (best) best.best = true;
    routePlan = {week:from,days,times,target};
    if (loadedWeek === from) drawWeek();
    if (journeyDay && monday(journeyDay)===from) openJourney(journeyDay,undefined,false);
    const count = Array.from(days.values()).reduce((sum,slots) => sum+slots.length,0);
    planStatus((count ? count+" "+(count===1 ? "passendes Zeitfenster markiert." : "passende Zeitfenster markiert.")
      : "Keine passende Lücke mit den berechneten oder pauschalen Fahrzeiten gefunden.")+
      (best ? " Bester Vorschlag: "+weekday.format(best.recommended)+", "+recommendationRange(best)+" Uhr"+(best.tight ? " (knapp)." : ".") : "")+
      (!home ? " Für die Zeit vor dem ersten Termin fehlt die Start-PLZ. Du kannst sie in der Tagesroute ergänzen und die Woche erneut prüfen." : "")+
      (allPostals.length>limited.length ? " Berechnet wurden bis zu 12 verschiedene Termin-PLZ." : ""));
  } catch (error) {
    if (current !== revision) return;
    if (error.httpStatus === 401) {
      googleTokenExpired();
      planStatus("Google-Zugriff abgelaufen. Klicke erneut auf „Woche prüfen“, um ihn zu erneuern.");
    } else planStatus(error.httpStatus ? "Die Wochenprüfung wurde vom Dienst abgewiesen (HTTP "+error.httpStatus+"). Versuche es erneut." :
      error.message || "Die Kalenderabfrage konnte nicht abgeschlossen werden.");
  } finally {
    if (current === revision) byId("calculate").disabled = false;
  }
}


const bookingDialog = byId("booking-dialog");
const bookingForm = byId("booking-form");
const bookingScope = "https://www.googleapis.com/auth/calendar.events";
const googleIdentity = "https://www.googleapis.com/oauth2/v2/userinfo";
let bookingOffer = null;
let bookingDraft = null;
let bookingWrite = null;
let bookingSaving = false;
function measurementTitle(customer,postal) {
  const name=String(customer ?? "").trim().replace(/\s+/g," ");
  const zip=String(postal ?? "").trim();
  return name && /^\d{5}$/.test(zip) ? zip+" – Aufmaßtermin – "+name : "";
}
function syncBookingTitle() {
  const {customer,postal,title}=bookingForm.elements;
  title.value=measurementTitle(customer.value,postal.value);
}
bookingForm.elements.customer.addEventListener("input",syncBookingTitle);
bookingForm.elements.postal.addEventListener("input",syncBookingTitle);
const schedulerStorageKey="mse.booking.schedulerNames";
let savedSchedulers=[];
let schedulerOperation=Promise.resolve();
let legacySchedulers=[];
try {
  const stored=JSON.parse(localStorage.getItem(schedulerStorageKey) || "[]");
  if (Array.isArray(stored)) legacySchedulers=stored.filter(name=>typeof name==="string" && name.trim() && name.trim().length<=120).slice(0,100);
} catch {}
function schedulerNames() {
  const names=[commissionIdentity?.name,ownConfirmationSignature?.name,...confirmationSignatures.map(item=>item.name),...savedSchedulers].filter(Boolean);
  return [...new Map(names.map(name=>[name.toLocaleLowerCase("de"),name])).values()].sort((a,b)=>a.localeCompare(b,"de"));
}
function syncTeamSchedulers(names=[]) {
  const request=schedulerOperation.then(async()=>{
    const importing=legacySchedulers.length>0;
    const result=await window.portalPeople("team_scheduler_names",{names:[...new Set([...names,...legacySchedulers])].slice(0,100)});
    if (result.error || !Array.isArray(result.names)) throw Error(result.error?.message || "Die Teamnamen konnten nicht geladen werden.");
    const changed=JSON.stringify(savedSchedulers)!==JSON.stringify(result.names);
    savedSchedulers=result.names;
    if (importing) {
      // If the request was capped, keep any names that still need to be migrated.
      const keys=new Set(result.names.map(name=>name.toLocaleLowerCase("de")));
      legacySchedulers=legacySchedulers.filter(name=>!keys.has(name.trim().toLocaleLowerCase("de")));
      try {
        if (legacySchedulers.length) localStorage.setItem(schedulerStorageKey,JSON.stringify(legacySchedulers));
        else localStorage.removeItem(schedulerStorageKey);
      } catch {}
    }
    if (changed) {
      syncConfirmationSigners();
    }
  });
  schedulerOperation=request.catch(()=>{});
  return request;
}
function loadTeamSchedulers() {
  return syncTeamSchedulers().catch(()=>{});
}
function syncConfirmationSigners() {
  byId("confirmation-signers").replaceChildren(...schedulerNames().map(name=>new Option(name,name)));
}
const bookingConfirmationPrompt=byId("booking-confirmation-prompt");
let prepareSavedBooking=null;
bookingConfirmationPrompt.onclose=()=>{
  const prepare=prepareSavedBooking;
  prepareSavedBooking=null;
  if (bookingConfirmationPrompt.returnValue==="prepare") prepare?.();
  else byId("pending-confirmations").open=true;
};
const bookingCacheKey="mse.booking.customerDraft";
const bookingCacheFields=["customer","salutation","postal","location","city","customerEmail","customerPhone","leadSource","notes"];
const bookingCacheStatus=byId("booking-draft-status");
function setBookingDraftMenu(open) {
  byId("booking-draft-options").hidden=!open;
  byId("booking-draft-menu").setAttribute("aria-expanded",String(open));
}
async function bookingCacheOwner() {
  const credential=localStorage.getItem("employee_portal_session");
  if (!credential) return "";
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(credential));
  if (localStorage.getItem("employee_portal_session")!==credential) return "";
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
}
function readBookingCache(owner) {
  const draft=JSON.parse(sessionStorage.getItem(bookingCacheKey) || "null");
  return owner && draft?.owner===owner && draft.fields ? draft.fields : null;
}
byId("booking-draft-menu").onclick=()=>setBookingDraftMenu(byId("booking-draft-options").hidden);
byId("booking-draft-save").onclick=async()=>{
  const draft=bookingDraft;
  const fields=Object.fromEntries(bookingCacheFields.map(name=>[name,bookingForm.elements[name].value]));
  if (!fields.customer.trim() && !fields.location.trim() && !fields.customerEmail.trim() && !bookedCustomerPhone(fields.customerPhone) && !fields.notes.trim()) {
    bookingCacheStatus.textContent="Gib zuerst Kundendaten oder Notizen ein.";return;
  }
  try {
    const owner=await bookingCacheOwner();
    if (draft!==bookingDraft || !bookingDialog.open) return;
    if (!owner) {bookingCacheStatus.textContent="Melde dich erneut an, um den Entwurf zu speichern.";return;}
    sessionStorage.setItem(bookingCacheKey,JSON.stringify({owner,fields}));
    bookingCacheStatus.textContent="Kundendaten und Notizen sind in diesem Tab zwischengespeichert.";
  } catch {bookingCacheStatus.textContent="Der Browser konnte den Entwurf nicht speichern.";}
};
byId("booking-draft-restore").onclick=async()=>{
  const draft=bookingDraft;
  try {
    const fields=readBookingCache(await bookingCacheOwner());
    if (draft!==bookingDraft || !bookingDialog.open) return;
    if (!fields) {bookingCacheStatus.textContent="In diesem Tab ist kein Entwurf gespeichert.";return;}
    for (const name of bookingCacheFields) {
      if (typeof fields[name]!=="string") continue;
      const input=bookingForm.elements[name];
      input.value=fields[name];
    }
    resetAddressCheck();
    syncBookingTitle();
    showBookingPreview();
    setBookingDraftMenu(false);
    bookingCacheStatus.textContent="Kundendaten und Notizen eingefügt.";
    byId("booking-draft-menu").focus();
  } catch {bookingCacheStatus.textContent="Der Entwurf konnte nicht geöffnet werden.";}
};
byId("booking-draft-remove").onclick=async()=>{
  try {
    if (!readBookingCache(await bookingCacheOwner())) {
      bookingCacheStatus.textContent="In diesem Tab ist kein Entwurf gespeichert.";return;
    }
    sessionStorage.removeItem(bookingCacheKey);
    bookingCacheStatus.textContent="Zwischengespeicherte Kundendaten und Notizen gelöscht.";
  } catch {bookingCacheStatus.textContent="Der Entwurf konnte nicht gelöscht werden.";}
};
function showBookingPreview() {
  if (!bookingDraft) return;
  const values=bookingForm.elements;
  const {day,proposal}=bookingDraft;
  const {start,end}=roundedBookingTimes(day,values.start.value,values.end.value);
  const hour=Number.isFinite(start) && Number.isFinite(end) && end>start ? clock.format(start)+"–"+clock.format(end)+" Uhr" : "Beginn und Ende auswählen";
  byId("booking-preview-time").textContent=shortDate.format(calendarMidnight(day))+" · "+hour;
  byId("booking-preview-title").textContent=values.title.value || "Aufmaßtermin · Kundenname und PLZ ergänzen";
  const setLine=(id,value)=>{
    const line=byId(id);
    line.textContent=value;
    line.hidden=!value;
  };
  const fields=new FormData(bookingForm);
  setLine("booking-preview-location",bookingAddress(fields));
  setLine("booking-preview-notes",bookingNotes(fields));
  setLine("booking-preview-invite",values.inviteCustomer.checked ? "Google-Einladung: "+(values.customerEmail.value.trim() || "Kunden-E-Mail fehlt") : "");
  const color=eventColors[values.color.value]?.background || (values.color.value===bookingDefaultColor ? "#fbd75b" : "");
  const card=byId("booking-preview-card");
  card.style.setProperty("--preview-color",/^#[0-9a-f]{6}$/i.test(color ?? "") ? color : "#4ed8ae");
}
bookingForm.addEventListener("input",showBookingPreview);
bookingForm.addEventListener("change",event=>{
  if (bookingDraft && (event.target===bookingForm.elements.start || event.target===bookingForm.elements.end)) normalizeBookingTimeFields();
  showBookingPreview();
});
function usableAdviserEmail(value) {
  const email=String(value || "").trim();
  return /^[^\s<>,;@]+@[^\s<>,;@]+\.[^\s<>,;@]+$/.test(email) &&
    !/@(?:[^@]+\.)?calendar\.google\.com$/i.test(email) ? email : "";
}
function calendarEmail(calendar) {
  return calendar ? usableAdviserEmail(calendar.id) ||
    (calendar.primary ? usableAdviserEmail(googleAccount) : "") : "";
}
function bookingAdviserEmail(calendar) {
  return calendarEmail(calendar) || usableAdviserEmail(profileFor(calendar)?.email);
}
function bookingStatus(message) { byId("booking-status").textContent=message; }
function bookingToken() {
  return bookingWrite?.readToken===token && bookingWrite.expires>Date.now()+5000 ? bookingWrite.accessToken : "";
}
function syncBooking() {
  const valid = Boolean(bookingToken()),table = Boolean(bookingSheetToken());
  const commissionDone=Boolean(bookingDraft?.commissionRecorded);
  byId("booking-permission").hidden = valid || commissionDone;
  byId("booking-sheet-permission").hidden = table || Boolean(bookingDraft?.sheetRecorded);
  byId("booking-save").disabled = bookingSaving || (!valid && !commissionDone) || (!table && !bookingDraft?.sheetRecorded);
  byId("booking-save").textContent=bookingDraft?.sheetRecorded ?
    commissionDone ? "Offene Bestätigung speichern" : "Provision und Bestätigung erfassen" :
    bookingDraft?.saved ? "Tabelleneintrag erneut versuchen" : "Termin speichern";
  byId("booking-save").formNoValidate=Boolean(bookingDraft?.saved);
  byId("booking-cancel").disabled = bookingSaving;
}
function bookingStart(day,time) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN;
  const [hours,minutes] = time.split(":").map(Number);
  const stamp=calendarMidnight(day,0,hours)+minutes*60000;
  return clock.format(stamp)===time ? stamp : NaN;
}
function bookingDeadline(slot) {
  return floorQuarter(slot.waitUntil+slot.duration*60000);
}
function latestBookingStart(slot) {
  return Math.min(floorQuarter(slot.lastAllowedStart),bookingDeadline(slot)-bookingInterval);
}
function bookingEnd(day,time,start) {
  const end=bookingStart(day,time);
  return time==="00:00" && Number.isFinite(start) && end<start ? calendarMidnight(day,1) : end;
}
function roundedBookingTimes(day,startTime,endTime) {
  const rawStart=bookingStart(day,startTime);
  const start=ceilQuarter(rawStart);
  const end=ceilQuarter(bookingEnd(day,endTime,rawStart));
  return {start:start<calendarMidnight(day,1) ? start : NaN,end};
}
function normalizeBookingTimeFields() {
  const {start,end}=bookingForm.elements;
  const times=roundedBookingTimes(bookingDraft.day,start.value,end.value);
  if (Number.isFinite(times.start)) start.value=clock.format(times.start);
  if (Number.isFinite(times.end)) end.value=clock.format(times.end);
  return times;
}
function bookingTimeProblem(day,slot,start,end,now=Date.now()) {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "Bitte prüfe Beginn und Ende am "+shortDate.format(calendarMidnight(day))+".";
  if (end-start<bookingInterval) return "Der Termin muss mindestens 15 Minuten dauern. Prüfe Beginn und Ende nach dem Aufrunden.";
  if (start<floorMinute(now)) return "Der gewählte Beginn am "+shortDate.format(calendarMidnight(day))+" um "+clock.format(start)+" Uhr liegt bereits in der Vergangenheit. Wähle einen neuen Vorschlag über „Woche prüfen“.";
  if (start<slot.earliest) return "Der früheste Beginn mit eingeplanter Anfahrt ist "+clock.format(slot.earliest)+" Uhr.";
  if (start>latestBookingStart(slot)) return "Der späteste Beginn für diese Lücke ist "+clock.format(latestBookingStart(slot))+" Uhr.";
  if (end>bookingDeadline(slot)) return "Der Termin muss spätestens um "+clock.format(bookingDeadline(slot))+" Uhr enden.";
  return "";
}
const bookingDefaultColor="5";
byId("book-proposal").onclick=()=>{
  if (!bookingOffer) return;
  if (bookingOffer.proposal.recommended<floorMinute(Date.now())) {
    const day=bookingOffer.day;
    openJourney(day,undefined,false);
    drawWeek();
    byId("booking-success").textContent="Dieser Vorschlag ist abgelaufen. Wähle ein aktuelles Zeitfenster oder prüfe die Woche erneut.";
    return;
  }
  bookingDraft={...bookingOffer};
  const draft=bookingDraft;
  bookingForm.reset();
  resetAddressCheck();
  setBookingDraftMenu(false);
  bookingCacheStatus.textContent="";
  bookingForm.elements.sender.value=commissionIdentity?.name || ownConfirmationSignature?.name || "";
  loadCommissionIdentity().then(profile=>{
    if (draft===bookingDraft && bookingDialog.open && !draft.id) {
      bookingForm.elements.sender.value=profile.name;
      showBookingPreview();
    }
  }).catch(()=>{});
  loadConfirmationSignatures(true);
  bookingForm.elements.postal.value=bookingDraft.postal;
  syncBookingTitle();
  const colors=byId("booking-color");
  const names=["Lavendel","Salbei","Traube","Flamingo","Banane","Mandarine","Pfau","Graphit","Blaubeere","Basilikum","Tomate"];
  const colorIds=Object.keys({...eventColors,[bookingDefaultColor]:true}).sort((a,b)=>a-b);
  colors.replaceChildren(new Option("Kalenderstandard",""),...colorIds.map(id=>new Option(names[Number(id)-1] || "Farbe "+id,id)));
  colors.value=bookingDefaultColor;
  const input=byId("booking-time");
  input.min=clock.format(bookingDraft.proposal.earliest);
  input.max=clock.format(latestBookingStart(bookingDraft.proposal));
  const suggestedStart=bookingDraft.proposal.recommended;
  const suggestedEnd=suggestedStart+bookingDraft.proposal.duration*60000;
  input.value=clock.format(suggestedStart);
  byId("booking-end").value=clock.format(suggestedEnd);
  byId("booking-proposed").textContent=(bookingDraft.proposal.best ? "Bester Vorschlag: " : "Gewählter Vorschlag: ")+
    clock.format(suggestedStart)+"–"+clock.format(suggestedEnd)+" Uhr";
  const {calendar}=bookingDraft;
  const adviserEmail=bookingAdviserEmail(calendar);
  byId("booking-adviser-name").textContent=adviserName(calendar);
  byId("booking-adviser-email").textContent=adviserEmail || "Keine E-Mail verfügbar. Ergänze sie im Beraterprofil.";
  byId("booking-details").textContent=shortDate.format(calendarMidnight(bookingDraft.day));
  bookingStatus(!bookingToken() ? "Zum Speichern ist der Google-Kalender-Schreibzugriff nötig." :
    !bookingSheetToken() ? "Verbinde die Terminierungstabelle, damit der Termin automatisch eingetragen wird." : "");
  syncBooking();
  showBookingPreview();
  bookingDialog.showModal();
  byId("booking-content").scrollTop=0;
};
byId("booking-permission").onclick=()=>{
  const draft=bookingDraft;
  const readToken=token;
  if (!readToken || !window.google?.accounts?.oauth2) { bookingStatus("Bitte verbinde zuerst deinen Google-Kalender."); return; }
  const button=byId("booking-permission");
  button.disabled=true;
  const finish=message=>{ button.disabled=false; if (bookingDraft===draft && bookingDialog.open) { bookingStatus(message);syncBooking(); } };
  const client=google.accounts.oauth2.initTokenClient({
    client_id:config.clientId,scope:bookingScope+" https://www.googleapis.com/auth/userinfo.email",
    error_callback:()=>finish("Google-Freigabe wurde geschlossen oder blockiert."),
    callback:async response=>{
      if (!response.access_token || !google.accounts.oauth2.hasGrantedAllScopes(response,bookingScope)) {
        finish("Google hat den Schreibzugriff nicht freigegeben.");return;
      }
      try {
        const [reader,writer]=await Promise.all([readToken,response.access_token].map(accessToken=>
          request(googleIdentity,{headers:{Authorization:"Bearer "+accessToken}})));
        if (!reader.email || reader.email.toLowerCase()!==writer.email?.toLowerCase()) {
          finish("Bitte bestätige den Schreibzugriff mit dem bereits ausgewählten Google-Konto.");return;
        }
        if (token!==readToken || bookingDraft!==draft) { finish("Öffne den Termin erneut.");return; }
        bookingWrite={readToken,accessToken:response.access_token,expires:Date.now()+Number(response.expires_in||3600)*1000};
        finish("Schreibzugriff erteilt. Du kannst den Termin jetzt speichern.");
      } catch { finish("Das Google-Konto konnte nicht bestätigt werden. Verbinde es bei Bedarf erneut."); }
    }
  });
  client.requestAccessToken(googleAccount ? {login_hint:googleAccount,prompt:""} : {prompt:"select_account"});
};
byId("booking-cancel").onclick=()=>bookingDialog.close();
bookingDialog.addEventListener("cancel",event=>{if(bookingSaving)event.preventDefault();});
bookingDialog.addEventListener("cancel",event=>{ if (bookingSaving) event.preventDefault(); });
function bookedCustomerPhone(value) {
  const input=String(value || "").trim();
  const german=input.match(/^(?:\+49|0049)\s*(?:\(0\)|0)?\s*(.*)$/);
  if (!german) return input;
  return german[1] ? "+49 "+german[1] : "";
}
const addressFields=["location","postal","city"];
const addressSearch=byId("booking-address-search");
const addressStatus=byId("booking-address-status");
const addressResults=byId("booking-address-results");
const manualAddressLabel=byId("booking-address-manual-label");
const addressMissing=byId("booking-address-missing");
const manualAddressText=byId("booking-address-manual-text");
const addressNotFound="Adresse nicht gefunden. Manuelle Adresse verwenden.";
function showManualAddress(message) {
  addressMissing.hidden=true;
  manualAddressText.textContent=message;
  manualAddressLabel.hidden=false;
}
addressMissing.onclick=()=>showManualAddress(addressNotFound);
let addressRevision=0;
let verifiedAddress="";
function addressKey(fields) {
  return addressFields.map(key=>String(fields.get(key) || "").trim()).join("\n");
}
function resetAddressCheck() {
  addressRevision++;
  verifiedAddress="";
  addressSearch.disabled=false;
  addressResults.replaceChildren();
  bookingForm.elements.manualAddress.checked=false;
  manualAddressLabel.hidden=true;
  addressMissing.hidden=true;
  addressStatus.textContent="Suche nach Straße und Hausnummer. Die Suche verwendet Photon mit OpenStreetMap-Daten.";
}
for (const name of addressFields) bookingForm.elements[name].addEventListener("input",resetAddressCheck);
function photonAddressMatches(response,postal,enteredCity) {
  const found=new Map();
  for (const feature of response.features || []) {
    const data=feature.properties || {};
    const street=[data.street,data.housenumber].filter(Boolean).join(" ");
    const city=data.city || data.town || data.village || data.municipality || enteredCity || data.locality;
    if (!data.street || !data.housenumber || !city || String(data.postcode || "").trim()!==postal ||
        String(data.countrycode || "").toUpperCase()!=="DE") continue;
    const label=street+", "+postal+" "+city;
    found.set(label,{street,postal,city,label});
  }
  return [...found.values()];
}
addressSearch.onclick=async()=>{
  const fields=new FormData(bookingForm);
  const [street,postal,city]=addressFields.map(key=>String(fields.get(key) || "").trim());
  if (!street || !/[0-9]/.test(street) || !/^\d{5}$/.test(postal)) {
    addressStatus.textContent="Gib Straße, Hausnummer und eine fünfstellige PLZ ein. Die Stadt kannst du auch aus dem Ergebnis übernehmen.";
    return;
  }
  resetAddressCheck();
  const revision=addressRevision;
  addressSearch.disabled=true;
  addressStatus.textContent="Adresse wird gesucht …";
  try {
    const query=new URLSearchParams({q:[street,postal,city].filter(Boolean).join(" "),limit:"10",lang:"de"});
    const response=await fetch("https://photon.komoot.io/api/?"+query,{signal:AbortSignal.timeout(5000)});
    if (!response.ok) throw Error("Adressdienst: HTTP "+response.status);
    const data=await response.json();
    if (!Array.isArray(data.features)) throw Error("Ungültige Antwort des Adressdiensts.");
    if (revision!==addressRevision || !bookingDialog.open) return;
    const matches=photonAddressMatches(data,postal,city);
    addressStatus.textContent=matches.length ? "Wähle die passende Adresse aus." : "Keine passende Adresse mit Hausnummer gefunden.";
    for (const match of matches) {
      const row=document.createElement("li"),option=document.createElement("button");
      option.type="button";
      option.className="secondary";
      option.textContent=match.label;
      option.onclick=()=>{
        const values=bookingForm.elements;
        values.location.value=match.street;
        values.postal.value=match.postal;
        values.city.value=match.city;
        verifiedAddress=addressKey(new FormData(bookingForm));
        values.manualAddress.checked=false;
        manualAddressLabel.hidden=true;
        addressMissing.hidden=true;
        addressResults.replaceChildren();
        addressStatus.textContent="Adresse übernommen: "+match.label;
        syncBookingTitle();
        showBookingPreview();
        addressSearch.focus();
      };
      row.append(option);
      addressResults.append(row);
    }
    if (matches.length) addressMissing.hidden=false;
    else showManualAddress(addressNotFound);
  } catch {
    if (revision!==addressRevision || !bookingDialog.open) return;
    addressStatus.textContent="Der Adressdienst antwortet gerade nicht. Du kannst mit der eingegebenen Adresse fortfahren.";
    showManualAddress("Eingegebene Adresse manuell bestätigen.");
  } finally {
    if (revision===addressRevision) addressSearch.disabled=false;
  }
};
function bookingAddress(fields) {
  const values=["location","postal","city"].map(key=>String(fields.get(key) || "").trim());
  return [values[0],values.slice(1).filter(Boolean).join(" ")].filter(Boolean).join(", ");
}
function bookingNotes(fields) {
  const details=[["Kundenname","customer"],["Kunden-PLZ","postal"],["Kundenadresse","location"],["Kunden-E-Mail","customerEmail"],["Leadquelle","leadSource"],["Kundentelefon","customerPhone"],["Termin vereinbart von","sender"]];
  const lines=details.flatMap(([label,key])=>{
    const value=key==="location" ? bookingAddress(fields) : key==="customerPhone" ? bookedCustomerPhone(fields.get(key)) : String(fields.get(key) || "").trim();
    return value ? [label+": "+value] : [];
  });
  const notes=String(fields.get("notes") || "").trim();
  return [lines.join("\n"),notes].filter(Boolean).join("\n\n");
}
function eventPayload(draft,fields,start,end) {
  return {
    id:draft.id,summary:measurementTitle(fields.get("customer"),fields.get("postal")),location:bookingAddress(fields),
    description:escapeHtml(bookingNotes(fields)).replace(/\r?\n/g,"<br>"),
    start:{dateTime:new Date(start).toISOString(),timeZone:berlin},
    end:{dateTime:new Date(end).toISOString(),timeZone:berlin},
    transparency:fields.get("availability") || "opaque",visibility:"private",
    ...bookingContactProperties(fields),
    ...(fields.get("inviteCustomer") ? {attendees:[{email:String(fields.get("customerEmail")).trim()}]} : {}),
    ...(fields.get("color") ? {colorId:fields.get("color")} : {}),
    ...(["none","10","30","60","1440"].includes(fields.get("reminder")) ? {reminders:{
      useDefault:false,overrides:fields.get("reminder")==="none" ? [] : [{method:"popup",minutes:Number(fields.get("reminder"))}],
    }} : {}),
    ...(fields.get("meet") ? {conferenceData:{createRequest:{requestId:draft.id,conferenceSolutionKey:{type:"hangoutsMeet"}}}} : {}),
  };
}
const bookingSheetScope="https://www.googleapis.com/auth/spreadsheets";
const bookingSheetId=2041443173;
const bookingSheetBase="https://sheets.googleapis.com/v4/spreadsheets/1LPT0nyxTv8GC7clwi_Lcalu0FjL7rcTfmo-syvlRGjs";
const bookingSheetTitle="'Terminierungstabelle ab November'";
const bookingSheetLeadSources=["Website","DAA","Wattfox","Betterbusiness","Interlead","Leadnodes","Aroundhome","Sonstige"];
const bookingSheetMarker="mse_portal_booking_id";
let bookingSheetWrite=null;
function bookingSheetToken() {
  return bookingSheetWrite && bookingSheetWrite.readToken===token && bookingSheetWrite.expires>Date.now()+5000 ? bookingSheetWrite.accessToken : "";
}
function bookingSheetProblem(error) {
  const details=error.gmail;
  const reasons=[...(details?.errors || []),...(details?.details || [])].map(item=>item.reason);
  if (reasons.some(reason=>["SERVICE_DISABLED","accessNotConfigured"].includes(reason))) {
    return "Die Google Sheets API ist für das Portalprojekt noch deaktiviert.";
  }
  if (error.httpStatus===401) {
    bookingSheetWrite=null;
    return "Der Zugriff auf die Terminierungstabelle ist abgelaufen. Verbinde die Tabelle erneut.";
  }
  if (error.httpStatus===403) return "Google verweigert den Zugriff auf die Terminierungstabelle. Das Google-Konto braucht Bearbeitungsrechte.";
  return error.httpStatus ? "Google meldet beim Tabelleneintrag HTTP "+error.httpStatus+"." : error.message;
}
function sheetHeaderMatches(row) {
  const names=["Terminiert von","Terminiert für","Name des Kunden","PLZ","Telefonnummer","Leadquelle","Wurde gelegt am 📅","Soll stattfinden am 📅","Uhrzeit","Notiz","Status"];
  return names.every((name,index)=>row?.values?.[index]?.userEnteredValue?.stringValue===name);
}
function nextBookingSheetRow(sheet) {
  const grids=sheet?.data || [];
  const header=grids.find(grid=>grid.startRow===33)?.rowData?.[0];
  const lower=grids.find(grid=>grid.startRow===34);
  if (sheet?.properties?.sheetId!==bookingSheetId || !sheetHeaderMatches(header) || !lower) {
    throw Error("Die untere Terminierungstabelle ab Zeile 34 konnte nicht eindeutig erkannt werden.");
  }
  const rows=lower.rowData || [];
  const hasData=cell=>Boolean(cell.userEnteredValue || cell.effectiveValue || cell.chipRuns?.length || cell.note);
  let next=rows.length-1;
  while (next>=0 && !(rows[next]?.values || []).some(hasData)) next--;
  if (next<0) throw Error("Die untere Tabelle enthält keine Buchungszeile zur sicheren Zuordnung.");
  const target=rows[next+1]?.values || [];
  const row=lower.startRow+next+2;
  if (row>sheet.properties.gridProperties.rowCount ||
      target[5]?.dataValidation?.condition?.type!=="ONE_OF_LIST" ||
      target[10]?.dataValidation?.condition?.type!=="ONE_OF_LIST") {
    throw Error("Im unteren Tabellenbereich ist keine vollständig leere vorbereitete Zeile verfügbar.");
  }
  const notesOnlyBeyondData=rows.slice(0,next+1).reverse().find(item=>(item?.values || []).some(hasData));
  if (notesOnlyBeyondData && !(notesOnlyBeyondData.values || []).some(cell=>cell.userEnteredValue || cell.effectiveValue || cell.chipRuns?.length)) {
    throw Error("Die nächste Zeile enthält einen Zellhinweis. Die Terminierungstabelle wurde nicht beschrieben.");
  }
  return row;
}
async function inspectBookingSheet(accessToken) {
  const params=new URLSearchParams({fields:"sheets(properties(sheetId,gridProperties(rowCount,columnCount)),data(startRow,rowData(values(userEnteredValue,effectiveValue,chipRuns,note,dataValidation(condition(type))))))"});
  params.append("ranges",bookingSheetTitle+"!A34:K34");
  params.append("ranges",bookingSheetTitle+"!35:1003");
  const response=await request(bookingSheetBase+"?"+params,{headers:{Authorization:"Bearer "+accessToken}});
  return nextBookingSheetRow(response.sheets?.[0]);
}
function sheetDateSerial(day) {
  return Date.parse(day+"T00:00:00Z")/86400000+25569;
}
function sheetBookingValues(saved,body,fields,calendar) {
  const start=new Date(saved.start?.dateTime || body.start.dateTime);
  const created=new Date(saved.created || Date.now());
  const [hours,minutes]=clock.format(start).split(":").map(Number);
  const text=key=>String(fields.get(key) || "").trim();
  return [text("sender"),adviserName(calendar),text("customer"),text("postal"),bookedCustomerPhone(text("customerPhone")),
    text("leadSource"),sheetDateSerial(dateFormatter.format(created)),sheetDateSerial(dateFormatter.format(start)),
    (hours*60+minutes)/1440,null,"Offen"];
}
async function appendBookingSheetRow(accessToken,id,values) {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("mse-booking:"+id));
  const metadataId=(new DataView(digest).getUint32(0)%2147483646)+1;
  const headers={Authorization:"Bearer "+accessToken};
  async function alreadyWritten() {
    try {
      const entry=await request(bookingSheetBase+"/developerMetadata/"+metadataId,{headers});
      if (entry.metadataKey===bookingSheetMarker && entry.metadataValue===id && entry.location?.sheetId===bookingSheetId) return true;
      throw Error("Diese Termin-ID kollidiert mit einem anderen Tabelleneintrag.");
    } catch(error) {
      if (error.httpStatus===404) return false;
      throw error;
    }
  }
  if (await alreadyWritten()) return;
  await inspectBookingSheet(accessToken);
  const cells=values.map(value=>value===null ? {} : {userEnteredValue:typeof value==="number" ? {numberValue:value} : {stringValue:value}});
  try {
    await request(bookingSheetBase+":batchUpdate",{method:"POST",headers:{...headers,"Content-Type":"application/json"},
      body:JSON.stringify({requests:[
        {appendCells:{sheetId:bookingSheetId,rows:[{values:cells}],fields:"userEnteredValue"}},
        {createDeveloperMetadata:{developerMetadata:{metadataId,metadataKey:bookingSheetMarker,metadataValue:id,location:{sheetId:bookingSheetId},visibility:"DOCUMENT"}}},
      ]})});
  } catch(error) {
    if (!await alreadyWritten().catch(()=>false)) throw error;
  }
}
byId("booking-sheet-permission").onclick=()=>{
  const readToken=token,button=byId("booking-sheet-permission");
  if (!readToken || !window.google?.accounts?.oauth2) {bookingStatus("Verbinde zuerst deinen Google-Kalender.");return;}
  button.disabled=true;
  const done=message=>{button.disabled=false;bookingStatus(message);syncBooking();};
  const client=google.accounts.oauth2.initTokenClient({
    client_id:config.clientId,scope:bookingSheetScope+" https://www.googleapis.com/auth/userinfo.email",
    error_callback:()=>done("Die Freigabe der Terminierungstabelle wurde geschlossen oder blockiert."),
    callback:async response=>{
      if (!response.access_token || !google.accounts.oauth2.hasGrantedAllScopes(response,bookingSheetScope)) {
        done("Der Zugriff auf die Terminierungstabelle wurde nicht erlaubt.");return;
      }
      try {
        const identity=await request(googleIdentity,{headers:{Authorization:"Bearer "+response.access_token}});
        if (token!==readToken || !googleAccount || identity.email?.toLowerCase()!==googleAccount.toLowerCase()) {
          done("Verwende für die Tabelle dasselbe Google-Konto wie für den Kalender.");return;
        }
        await inspectBookingSheet(response.access_token);
        if (token!==readToken) {done("Die Google-Verbindung hat sich geändert. Verbinde die Tabelle erneut.");return;}
        bookingSheetWrite={readToken,accessToken:response.access_token,expires:Date.now()+Number(response.expires_in||3600)*1000};
        done("Terminierungstabelle verbunden. Du kannst den Termin speichern.");
      } catch(error) {done(bookingSheetProblem(error));}
    },
  });
  client.requestAccessToken(googleAccount ? {login_hint:googleAccount,prompt:""} : {prompt:"select_account"});
};
async function alreadyBooked(url,id,headers) {
  try { return await request(url+"/"+id,{headers}); }
  catch(error) { if (error.httpStatus===404) return null; throw error; }
}
bookingForm.onsubmit=async event=>{
  event.preventDefault();
  if (bookingSaving || !bookingDraft) return;
  const draft=bookingDraft;
  const tableToken=bookingSheetToken();
  if (!tableToken && !draft.sheetRecorded) {syncBooking();bookingStatus("Verbinde zuerst die Terminierungstabelle.");return;}
  const accessToken=bookingToken();
  if (!accessToken && !draft.commissionRecorded) {syncBooking();bookingStatus("Bitte erteile den Kalender-Schreibzugriff erneut.");return;}
  if (draft.saved) {await finishBookingSheet(draft,tableToken,accessToken);return;}
  const fields=new FormData(bookingForm);
  if (!bookingSheetLeadSources.includes(fields.get("leadSource"))) {bookingStatus("Wähle die Leadquelle aus.");return;}
  if (verifiedAddress!==addressKey(fields) && !(fields.get("manualAddress") && !manualAddressLabel.hidden)) {
    bookingStatus("Suche die Adresse und wähle das passende Ergebnis aus. Falls sie fehlt, bestätige die manuelle Adresse.");
    addressSearch.focus();return;
  }
  const {start,end}=normalizeBookingTimeFields();
  showBookingPreview();
  const timeProblem=bookingTimeProblem(draft.day,draft.proposal,start,end);
  if (timeProblem) {bookingStatus(timeProblem);return;}
  if (fields.get("inviteCustomer") && !/^[^\s<>,;@]+@[^\s<>,;@]+\.[^\s<>,;@]+$/.test(String(fields.get("customerEmail")).trim())) {
    bookingStatus("Gib für die Google-Einladung genau eine gültige Kunden-E-Mail ein.");return;
  }
  if (!measurementTitle(fields.get("customer"),fields.get("postal"))) {
    bookingStatus("Bitte prüfe den Kundennamen und die fünfstellige PLZ.");return;
  }
  const headers={Authorization:"Bearer "+accessToken};
  const url=calendarBase+"calendars/"+encodeURIComponent(draft.calendar.id)+"/events";
  bookingSaving=true;
  syncBooking();
  bookingStatus("Kalender wird geprüft …");
  try {
    try {await inspectBookingSheet(tableToken);}
    catch(error) {bookingStatus(bookingSheetProblem(error));return;}
    if (!draft.id) {
      try {
        const reservation=await commissionRequest("reserve",{calendarId:draft.calendar.id});
        draft.id=reservation.id;
        draft.schedulerName=reservation.name;
      } catch(error) {
        bookingStatus("Der Termin konnte deinem Provisionsprofil nicht zugeordnet werden. "+error.message);
        return;
      }
    }
    fields.set("sender",draft.schedulerName);
    bookingForm.elements.sender.value=draft.schedulerName;
    showBookingPreview();
    const body=eventPayload(draft,fields,start,end);
    let saved=draft.attempted ? await alreadyBooked(url,draft.id,headers) : null;
    if (!saved) {
      const events=normalizeEvents(await calendarEvents(draft.calendar,draft.day,shiftDay(draft.day,1),accessToken));
      const end=Date.parse(body.end.dateTime);
      if (events.some(entry=>entry.start<end && entry.end>start)) {
        bookingStatus("Dieses Zeitfenster ist inzwischen belegt. Bitte prüfe die Woche erneut.");return;
      }
      if (bookingToken()!==accessToken || !bookingDialog.open) { bookingStatus("Bitte öffne den Termin erneut.");return; }
      draft.attempted=true;
      try {
        saved=await request(url+"?sendUpdates="+(body.attendees?.length ? "all" : "none")+(body.conferenceData ? "&conferenceDataVersion=1" : ""),{method:"POST",
          headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify(body)});
      } catch(error) {
        if (error.httpStatus!==409) throw error;
        saved=await alreadyBooked(url,draft.id,headers);
        if (!saved) throw error;
      }
    }
    draft.saved={data:bookingConfirmationData(saved,body,fields,draft.calendar),values:sheetBookingValues(saved,body,fields,draft.calendar)};
    byId("booking-success").textContent="Termin im Beraterkalender gespeichert.";
    weekCache.clear();
    pendingWeeks.clear();
    if (selectedCalendar?.id===draft.calendar.id) loadWeek();
    await finishBookingSheet(draft,tableToken,accessToken);
  } catch(error) {
    if (error.httpStatus===401) {
      bookingWrite=null;
      bookingStatus("Google-Schreibzugriff ist abgelaufen. Bitte erneut erlauben.");
    } else if (error.httpStatus===403) bookingStatus("Google verweigert das Schreiben in diesem Kalender. Prüfe deine Kalenderfreigabe.");
    else bookingStatus("Google hat die Speicherung nicht bestätigt. Du kannst in diesem Fenster erneut auf Speichern klicken.");
  } finally { bookingSaving=false;syncBooking(); }
};


async function finishBookingSheet(draft,tableToken,accessToken) {
  bookingSaving=true;
  syncBooking();
  const {data,values}=draft.saved;
  try {
    if (!draft.sheetRecorded) {
      bookingStatus("Termin im Kalender gespeichert. Die Tabellenzeile wird eingetragen …");
      await appendBookingSheetRow(tableToken,draft.id,values);
      draft.sheetRecorded=true;
    }
  } catch(error) {
    bookingStatus("Der Kalendertermin ist gespeichert. "+bookingSheetProblem(error)+" Wiederhole hier nur den Tabelleneintrag.");
    return;
  } finally {bookingSaving=false;syncBooking();}
  bookingSaving=true;
  syncBooking();
  try {
    if (!draft.commissionRecorded) {
      bookingStatus("Der gespeicherte Termin wird für die Provision erfasst …");
      try {
        await commissionRequest("record",{eventId:draft.id,googleToken:accessToken});
        draft.commissionRecorded=true;
      } catch(error) {
        if (error.status===403) bookingWrite=null;
        bookingStatus("Kalender und Tabelle sind gespeichert. Die Erfassung für die Provision ist noch offen. "+error.message);
        return;
      }
    }
    byId("booking-success").textContent="Termin im Beraterkalender, in der Tabelle und für die Provision gespeichert.";
    try {await pendingRequest("save",draft.id,data);}
    catch {
      bookingStatus("Termin und Tabelle sind gespeichert. Die offene Bestätigung konnte nicht gespeichert werden. Versuche es hier erneut.");
      return;
    }
    prepareSavedBooking=()=>openConfirmationData(data,draft.id);
    bookingDialog.close();
    bookingConfirmationPrompt.returnValue="skip";
    bookingConfirmationPrompt.showModal();
  } finally {bookingSaving=false;syncBooking();}
}

const confirmationForm = byId("confirmation-form");
const gmailScope = "https://www.googleapis.com/auth/gmail.send";
let confirmationOpen = false;
let confirmationRevision = 0;
let confirmationEvents = [];
let gmailWrite = null;
let gmailBlock = "";
let confirmationSending = false;
let confirmationAppointment = null;
let activePendingConfirmation = null;
let pendingEntries=[];
let pendingOperation=Promise.resolve();
function renderPendingBoard() {
  byId("pending-count").textContent=pendingEntries.length ? "("+pendingEntries.length+")" : "";
  byId("pending-status").textContent=pendingEntries.length ? "" : "Keine offenen Bestätigungen.";
  byId("pending-list").replaceChildren(...pendingEntries.map(({id,data})=>{
    const row=document.createElement("li");
    const name=document.createElement("strong");
    name.textContent=data.customer || "Termin";
    const date=document.createElement("span");
    date.textContent=[String(data.date || "").split("-").reverse().join("."),data.time,data.adviser,data.sender].filter(Boolean).join(" · ");
    const open=Object.assign(document.createElement("button"),{type:"button",textContent:"Bestätigung vorbereiten"});
    open.onclick=()=>openConfirmationData(data,id);
    const remove=Object.assign(document.createElement("button"),{type:"button",textContent:"Aus Liste entfernen",className:"secondary"});
    remove.onclick=async()=>{
      if (!window.confirm("Diese Bestätigung aus der gemeinsamen Liste entfernen?")) return;
      remove.disabled=true;
      try {await pendingRequest("remove",id);}
      catch(error) {byId("pending-status").textContent=error.message;remove.disabled=false;}
    };
    row.append(name,date,open,remove);
    return row;
  }));
}
function pendingRequest(operation,id,entry,claimId) {
  const request=pendingOperation.then(async()=>{
    const result=await window.portalPeople("pending_confirmations",{operation,id,entry,claimId});
    if (result.error || !Array.isArray(result.entries)) throw Error(result.error?.message || "Offene Bestätigungen sind gerade nicht verfügbar.");
    if (operation!=="list" || JSON.stringify(pendingEntries)!==JSON.stringify(result.entries) || !byId("pending-status").textContent) {
      pendingEntries=result.entries;
      renderPendingBoard();
    }
    if (result.outcome==="unavailable") throw Error("Die Bestätigung ist bereits erledigt oder wird gerade von jemand anderem bearbeitet.");
    return result.outcome;
  });
  pendingOperation=request.catch(()=>{});
  return request;
}
let pendingReload;
function loadPendingBoard() {
  if (pendingReload) return pendingReload;
  pendingReload=pendingRequest("list").catch(error=>{byId("pending-status").textContent=error.message;})
    .finally(()=>{pendingReload=null;});
  return pendingReload;
}
document.addEventListener("DOMContentLoaded",()=>{loadPendingBoard();loadTeamSchedulers();});
byId("pending-confirmations").addEventListener("toggle",()=>{
  if (byId("pending-confirmations").open) loadPendingBoard();
});
function refreshTeamConfirmations() {
  if (document.hidden) return;
  if (confirmationOpen || !byId("workspace").hidden) loadPendingBoard();
  if (confirmationOpen || bookingDialog.open) loadTeamSchedulers();
}
window.addEventListener("focus",refreshTeamConfirmations);
document.addEventListener("visibilitychange",refreshTeamConfirmations);
setInterval(refreshTeamConfirmations,30000);
byId("confirmation-save-sender").onclick=async()=>{
  const sender=confirmationForm.elements.sender;
  const name=sender.value.trim();
  const button=byId("confirmation-save-sender");
  const status=byId("confirmation-sender-status");
  if (!name) {status.textContent="Gib zuerst einen Namen ein.";sender.focus();return;}
  button.disabled=true;
  try {
    await syncTeamSchedulers([name]);
    status.textContent="Der Name wurde für das Team gespeichert.";
  } catch(error) {status.textContent=error.message;}
  finally {button.disabled=false;}
};
let ownConfirmationSignature = null;
let confirmationSignatures = [];
let signaturesLoaded = false;
let lastConfirmationMessage = "";
function signatureFor(name) {
  const key=name.trim().toLocaleLowerCase("de");
  if (ownConfirmationSignature?.name.toLocaleLowerCase("de")===key && ownConfirmationSignature.signature) return ownConfirmationSignature.signature;
  const matches=confirmationSignatures.filter(item=>item.name.toLocaleLowerCase("de")===key);
  return matches.length===1 ? matches[0].signature : "";
}
async function requestSignatures(action,fields={}) {
  const result=await window.portalPeople(action,fields);
  if (result.error) throw new Error(result.error.message || "Signatur konnte nicht geladen werden.");
  return result;
}
const signatureForm=byId("signature-form");
const signatureInput=signatureForm.elements.signature;
const signatureSave=byId("signature-save");
const signatureExample=byId("signature-example");
const signatureStatus=byId("signature-status");
let signatureLoading=false;
let signatureSaving=false;
function defaultConfirmationSignature(name) {
  return ["Sonnige Grüße",name].filter(Boolean).join("\n");
}
function syncSignatureEditor() {
  const draft=signatureInput.value.trim();
  const saved=ownConfirmationSignature?.signature || "";
  const locked=signatureLoading || signatureSaving || !signaturesLoaded;
  signatureInput.disabled=locked;
  signatureExample.disabled=locked || Boolean(draft);
  signatureSave.disabled=locked || !draft || draft===saved;
  byId("signature-state").textContent=signatureLoading ? "Wird geladen" :
    signatureSaving ? "Wird gespeichert" : draft!==saved ? "Ungespeichert" :
    !signaturesLoaded ? "" : saved ? "Gespeichert" : "Noch keine Signatur";
  byId("signature-preview-text").textContent=draft || defaultConfirmationSignature(ownConfirmationSignature?.name);
}
function applySignatures(result,keepDraft=false) {
  ownConfirmationSignature=result.self;
  confirmationSignatures=result.signatures;
  signaturesLoaded=true;
  syncConfirmationSigners();
  if (!keepDraft) signatureInput.value=result.self.signature || "";
  const form=confirmationForm.elements;
  if (!form.sender.value) form.sender.value=result.self.name;
  if (!form.message.value || form.message.value===lastConfirmationMessage) refreshConfirmationTemplate();
  syncSignatureEditor();
}
async function loadConfirmationSignatures(refresh=false) {
  if (signatureLoading || signatureSaving || (!refresh && signaturesLoaded)) return;
  const keepDraft=signaturesLoaded && signatureInput.value.trim()!==(ownConfirmationSignature?.signature || "");
  signatureLoading=true;
  signatureStatus.textContent="";
  syncSignatureEditor();
  try {applySignatures(await requestSignatures("confirmation_signatures"),keepDraft);}
  catch(error) {signatureStatus.textContent=error.message+" Öffne den Bereich erneut, um es noch einmal zu versuchen.";}
  finally {signatureLoading=false;syncSignatureEditor();}
}
byId("signature-panel").ontoggle=()=>{
  if (byId("signature-panel").open && confirmationOpen) loadConfirmationSignatures();
};
signatureInput.oninput=()=>{
  signatureStatus.textContent="";
  syncSignatureEditor();
};
signatureExample.onclick=()=>{
  signatureInput.value=defaultConfirmationSignature(ownConfirmationSignature?.name);
  signatureInput.focus();
  syncSignatureEditor();
};
signatureForm.onsubmit=async event=>{
  event.preventDefault();
  if (signatureSave.disabled) return;
  const signature=signatureInput.value.trim();
  signatureSaving=true;
  signatureStatus.textContent="";
  syncSignatureEditor();
  try {
    applySignatures(await requestSignatures("save_confirmation_signature",{signature}));
    signatureStatus.textContent="Deine Signatur wurde gespeichert.";
  } catch(error) {signatureStatus.textContent=error.message;}
  finally {signatureSaving=false;syncSignatureEditor();}
};
function driveAttachmentLink(value) {
  if (!value) return "";
  try {
    const url=new URL(value);
    return url.protocol==="https:" && !url.username && !url.password &&
      ["drive.google.com","docs.google.com"].includes(url.hostname) ? url.href : "";
  } catch {return "";}
}
const confirmationStatus = message=>{ byId("confirmation-status").textContent=message; };
function gmailToken() {
  return gmailWrite && gmailWrite.readToken===token && gmailWrite.expires>Date.now()+5000 ? gmailWrite.accessToken : "";
}
function syncConfirmationButtons() {
  const enabled=Boolean(gmailToken());
  byId("confirmation-authorize").hidden = enabled;
  byId("confirmation-access").textContent=gmailBlock || (enabled ? "Gmail-Freigabe erteilt." :
    "Klicke auf „Gmail-Versand erlauben“, um den direkten Versand zu aktivieren.");
  byId("confirmation-send").disabled = confirmationSending;
  byId("confirmation-draft").disabled = confirmationSending;
}
function setConfirmationMode(open) {
  byId("commission-panel").hidden=true;
  byId("commission-mode").setAttribute("aria-pressed","false");
  document.querySelector("main").removeAttribute("data-commission-mode");
  confirmationOpen=open;
  document.querySelector("main").toggleAttribute("data-confirmation-mode",open);
  byId("calendar-mode").setAttribute("aria-pressed",String(!open));
  byId("confirm-mode").setAttribute("aria-pressed",String(open));
  byId("confirmation-panel").hidden=!open;
  if (open) { if (!confirmationForm.elements.message.value) refreshConfirmationTemplate(); syncConfirmationAdvisers(); syncConfirmationButtons(); loadConfirmationSignatures(true); refreshTeamConfirmations(); if (byId("confirmation-existing").open) showConfirmationCalendars(); }
}

let commissionIdentity = null;
let commissionIdentityRequest;
let commissionRevision = 0;
let commissionAdmin = "";
const commissionApiBase = new URL("./",sharedEndpoint).href;
const commissionMoney = new Intl.NumberFormat("de-DE",{style:"currency",currency:"EUR",maximumFractionDigits:0});
function commissionTier(count) {
  return count<100 ? {amount:0,next:100} : {
    amount:250+Math.floor((count-100)/20)*50,
    next:100+(Math.floor((count-100)/20)+1)*20,
  };
}
async function commissionPost(functionName,payload) {
  const response=await fetch(commissionApiBase+functionName,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),
    signal:AbortSignal.timeout(14000),
  });
  const result=await response.json();
  if (!response.ok || result.error) {
    const error=new Error(result.error || "Die Provision ist gerade nicht erreichbar.");
    error.status=response.status;
    throw error;
  }
  return result;
}
async function commissionRequest(operation,fields={},admin="") {
  if (admin) return commissionPost("portal-access",{action:"commission",operation,token:admin,...fields});
  const result=await window.portalPeople("commission",{operation,...fields});
  if (result.error) throw result.error;
  return result;
}
function applyCommissionIdentity(profile,replaceField=false) {
  commissionIdentity=profile;
  const input=byId("commission-name");
  if (replaceField || !input.value) input.value=profile.name;
  if (!confirmationForm.elements.sender.value) confirmationForm.elements.sender.value=profile.name;
  syncConfirmationSigners();
}
function loadCommissionIdentity() {
  if (commissionIdentityRequest) return commissionIdentityRequest;
  commissionIdentityRequest=commissionRequest("profile").then(profile=>{
    applyCommissionIdentity(profile);
    return profile;
  }).finally(()=>{commissionIdentityRequest=null;});
  return commissionIdentityRequest;
}
function renderCommissionRows(result,admin) {
  const own=result.rows[0];
  const metrics=byId("commission-metrics");
  const team=byId("commission-team");
  metrics.hidden=admin;
  team.hidden=!admin;
  if (admin) {
    byId("commission-rows").replaceChildren(...result.rows.map(({name,count})=>{
      const row=document.createElement("tr");
      const heading=document.createElement("th");
      heading.scope="row";
      heading.textContent=name;
      const total=document.createElement("td");
      total.textContent=String(count);
      const bonus=document.createElement("td");
      bonus.textContent=commissionMoney.format(commissionTier(count).amount);
      row.append(heading,total,bonus);
      return row;
    }));
    return;
  }
  const count=own?.count || 0;
  const {amount,next}=commissionTier(count);
  byId("commission-count").textContent=String(count);
  byId("commission-amount").textContent=commissionMoney.format(amount);
  byId("commission-next").textContent="Noch "+(next-count)+" bis "+commissionMoney.format(commissionTier(next).amount);
  const progress=byId("commission-progress");
  progress.max=next;
  progress.value=count;
}
async function loadCommissionDashboard() {
  const month=byId("commission-month").value;
  const revision=++commissionRevision;
  const admin=commissionAdmin;
  const status=byId("commission-status");
  byId("commission-metrics").hidden=true;
  byId("commission-team").hidden=true;
  if (!month) {status.textContent="Wähle einen Monat aus.";return;}
  status.textContent="Provision wird geladen …";
  try {
    const result=await commissionRequest("list",{month},admin);
    if (revision!==commissionRevision) return;
    if (!admin && result.name) applyCommissionIdentity({name:result.name});
    renderCommissionRows(result,Boolean(admin));
    status.textContent="";
  } catch(error) {
    if (revision!==commissionRevision) return;
    if (admin && error.status===401) {
      commissionAdmin="";
      syncCommissionAdmin();
    }
    status.textContent=error.message;
  }
}
function syncCommissionAdmin() {
  byId("commission-admin-login").hidden=Boolean(commissionAdmin);
  byId("commission-admin-logout").hidden=!commissionAdmin;
}
byId("commission-mode").onclick=()=>{
  setConfirmationMode(false);
  document.querySelector("main").setAttribute("data-commission-mode","");
  byId("calendar-mode").setAttribute("aria-pressed","false");
  byId("commission-mode").setAttribute("aria-pressed","true");
  byId("commission-panel").hidden=false;
  if (!byId("commission-month").value) byId("commission-month").value=dateFormatter.format(new Date()).slice(0,7);
  loadCommissionDashboard();
};
byId("commission-month").onchange=loadCommissionDashboard;
byId("commission-reload").onclick=loadCommissionDashboard;
byId("commission-profile").onsubmit=async event=>{
  event.preventDefault();
  const button=byId("commission-save-name");
  const status=byId("commission-name-status");
  button.disabled=true;
  status.textContent="Name wird gespeichert …";
  try {
    const profile=await commissionRequest("profile",{name:byId("commission-name").value.trim()});
    const oldName=commissionIdentity?.name;
    applyCommissionIdentity(profile,true);
    if (!activePendingConfirmation && !confirmationAppointment && confirmationForm.elements.sender.value===oldName) {
      confirmationForm.elements.sender.value=profile.name;
      refreshConfirmationTemplate();
    }
    status.textContent="Dein Terminierername ist gespeichert.";
    loadCommissionDashboard();
  } catch(error) {status.textContent=error.message;}
  finally {button.disabled=false;}
};
byId("commission-admin-login").onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const status=byId("commission-admin-status");
  const button=form.querySelector("button");
  button.disabled=true;
  status.textContent="Admin-Zugang wird geprüft …";
  try {
    const auth=await commissionPost("pausemanager",{action:"admin_login",password:form.elements.password.value});
    commissionAdmin=auth.token;
    form.reset();
    syncCommissionAdmin();
    status.textContent="Teamübersicht aktiv.";
    await loadCommissionDashboard();
  } catch(error) {status.textContent=error.message;}
  finally {button.disabled=false;}
};
byId("commission-admin-logout").onclick=()=>{
  const admin=commissionAdmin;
  commissionAdmin="";
  syncCommissionAdmin();
  byId("commission-admin-status").textContent="";
  loadCommissionDashboard();
  commissionPost("pausemanager",{action:"logout",token:admin}).catch(()=>{});
};
window.addEventListener("focus",()=>{if (!byId("commission-panel").hidden) loadCommissionDashboard();});
byId("calendar-mode").onclick=()=>setConfirmationMode(false);
byId("confirm-mode").onclick=()=>setConfirmationMode(true);
function showConfirmationCalendars() {
  const selector=byId("confirmation-calendar");
  const prior=selector.value || selectedCalendar?.id;
  const readable=calendars.filter(calendar=>["owner","writer","reader"].includes(calendar.accessRole));
  selector.replaceChildren(...readable.map(calendar=>new Option(adviserName(calendar),calendar.id)));
  if (readable.some(calendar=>calendar.id===prior)) selector.value=prior;
  if (!byId("confirmation-week").value) byId("confirmation-week").value=monday(selectedDay);
  loadConfirmationEvents();
}
async function loadConfirmationEvents() {
  const revision=++confirmationRevision;
  confirmationEvents=[];
  byId("confirmation-event").replaceChildren(new Option("Termin auswählen",""));
  const eventsStatus = byId("confirmation-events-status");
  const day=byId("confirmation-week").value;
  const calendar=calendars.find(item=>item.id===byId("confirmation-calendar").value);
  if (!calendar || needsGoogleToken() || !day) {
    eventsStatus.textContent = "Verbinde Google und wähle einen Kalender sowie eine Woche aus.";
    return;
  }
  eventsStatus.textContent = "Termine werden geladen …";
  try {
    const from=monday(day);
    byId("confirmation-week").value=from;
    const items=await calendarEvents(calendar,from,shiftDay(from,7),token);
    if (revision!==confirmationRevision) return;
    confirmationEvents=items.filter(item=>item.status!=="cancelled" && item.start?.dateTime && item.end?.dateTime &&
      Number.isFinite(Date.parse(item.start.dateTime)) && Number.isFinite(Date.parse(item.end.dateTime)));
    byId("confirmation-event").replaceChildren(new Option("Termin auswählen",""),...confirmationEvents.map((item,index)=>
      new Option(shortDate.format(new Date(item.start.dateTime))+" · "+clock.format(new Date(item.start.dateTime))+" · "+(item.summary || "Termin"),String(index))));
    eventsStatus.textContent = confirmationEvents.length ? "Wähle den Termin für die Bestätigung." : "In dieser Woche gibt es keine Termine mit Uhrzeit.";
    syncConfirmationButtons();
  } catch(error) {
    if (revision!==confirmationRevision) return;
    if (error.httpStatus===401) googleTokenExpired();
    eventsStatus.textContent = "Diese Termine konnten gerade nicht geladen werden.";
  }
}
const solarBrochureUrl="https://www.dropbox.com/scl/fi/8en9jitru8mhl26wrpfm7/Brosch-re-11-2026.pdf?rlkey=u84qnc2pglfg1bidpw3zcj1v9&st=hsdwa2pe&dl=0";
function confirmationTemplate({
  customer,date,time,sender,salutation="",adviser="",adviserSalutation="",adviserPhone="",
  appointmentType="Vor Ort",location="",meet="",signature="",driveLink="",
}) {
  const [year,month,day]=date.split("-");
  const formatted=date ? day+"."+month+"."+year : "[Datum]";
  const displayTime=time || "[Uhrzeit]";
  const nameParts=adviser.split(/\s+/);
  const adviserReference=adviserSalutation && adviser
    ? adviserSalutation+" "+(nameParts.length===2 ? nameParts[1] : adviser)
    : adviser;
  const details=[
    "📅 Termin am: "+formatted,
    "⏰ Uhrzeit: "+(time ? time+" Uhr" : displayTime),
    "👤 Ihr Berater: "+(adviser || "[Vor- und Nachname des Beraters]"),
    "📞 Erreichbar unter: "+(adviserPhone || "[Telefonnummer des Beraters]"),
    "📍 Art des Termins: "+(appointmentType==="Vor Ort" ? "Vor-Ort" : appointmentType),
  ];
  if (location) details.push("Ort: "+location);
  if (meet) details.push("Google Meet: "+meet);
  const followUp=adviserReference
    ? adviserReference+" wird sich pünktlich zum vereinbarten Zeitpunkt bei Ihnen melden und Sie persönlich rund um das Thema Photovoltaik beraten ⚡😎"
    : "[Herr/Frau] [Nachname des Beraters] wird sich pünktlich zum vereinbarten Zeitpunkt bei Ihnen melden und Sie persönlich rund um das Thema Photovoltaik beraten ⚡😎";
  return {
    subject:"Terminbestätigung · "+formatted+" um "+displayTime+(time ? " Uhr" : ""),
    message:[
      "Guten Tag "+[salutation || "[Herr/Frau]",customer || "[Name des Kunden]"].join(" ")+",",
      "vielen Dank für das angenehme Telefonat und Ihr Interesse an My Solar Express ☀️🌿",
      "Hiermit bestätigen wir Ihnen Ihren persönlichen Beratungstermin wie besprochen:",
      details.join("\n\n"),
      "📘 Vorab für Sie\n\nIm Anhang finden Sie unsere Solar-Broschüre.\n\nDiese gibt Ihnen einen kompakten Überblick über unsere Lösungen und Möglichkeiten – ganz entspannt zur Vorbereitung 🌞🌴\n\n"+solarBrochureUrl+(driveLink ? "\n\n"+driveLink : ""),
      "Bei Fragen vorab können Sie sich jederzeit gerne melden.",
      followUp,
      "--",
      signature || "Sonnige Grüße\n\n"+(sender || "[Name des Terminierers]"),
      "Terminkoordination i.A. | My Solar Express GmbH",
      "📧 E-Mail: termin-service@mysolarexpress.de\n\n🌐 Website: http://www.mysolarexpress.de/",
      "„Dein Dach. Dein Budget. Deine Anlage“",
      "___________________________________",
      "📹 Unsere Projekte:\n\nIn 28 Tagen bis zur eigenen PV-Anlage\n\nIn 14 Tagen bis zur eigenen PV-Anlage",
      "⭐ Kundenbewertungen:\n\nUnsere Google-Bewertungen ansehen!",
      "🔗 Folge uns auf Social Media:\n\nFacebook: https://www.facebook.com/people/My-Solar-Express/61564841930514/#\n\nInstagram: https://www.instagram.com/mysolarexpress?igsh=MWJsYXR2ZWNzNTVi\n\nYoutube: https://www.youtube.com/@mysolarexpress",
      "My Solar Express GmbH\n\nHandelsregister: Amtsgericht Hamm, HRB 222080\n\nIm Nahner Feld 1/ 49082 Osnabrück\n\nGeschäftsführer: Sandi Lihovic",
    ].join("\n\n"),
  };
}
function refreshConfirmationTemplate() {
  const values=confirmationForm.elements;
  const linked=confirmationAppointment?.date===values.date.value && confirmationAppointment.time===values.time.value ? confirmationAppointment : {};
  const template=confirmationTemplate({
    customer:values.customer.value.trim(),date:values.date.value,time:values.time.value,sender:values.sender.value.trim(),
    salutation:values.salutation.value,adviser:values.adviser.value.trim(),adviserPhone:values.adviserPhone.value.trim(),
    appointmentType:values.appointmentType.value,location:values.appointmentLocation.value.trim(),meet:linked.meet,
    adviserSalutation:values.adviserSalutation.value,
    signature:values.useCustomSignature.checked ? signatureFor(values.sender.value) : "",
    driveLink:driveAttachmentLink(values.driveLink.value.trim()),
  });
  values.subject.value=template.subject;
  lastConfirmationMessage=template.message;
  values.message.value=lastConfirmationMessage;
  renderConfirmationPreview();
}
function renderConfirmationPreview() {
  const values=confirmationForm.elements;
  byId("confirmation-validation").hidden=true;
  byId("confirmation-preview-recipient").textContent=values.recipients.value.trim() || "[E-Mail-Adresse des Kunden]";
  byId("confirmation-preview-copy").textContent=[values.adviser.value.trim(),values.adviserEmail.value.trim() || "[E-Mail-Adresse des Beraters]"].filter(Boolean).join(" · ");
  byId("confirmation-preview-subject").textContent=values.subject.value;
  const preview=byId("confirmation-preview-body");
  const parts=values.message.value.split(solarBrochureUrl);
  const content=[document.createTextNode(parts[0])];
  for (const part of parts.slice(1)) {
    const link=document.createElement("a");
    link.href=solarBrochureUrl;
    link.target="_blank";
    link.rel="noopener noreferrer";
    link.textContent="Solar-Broschüre auf Dropbox öffnen";
    content.push(link,document.createTextNode(part));
  }
  preview.replaceChildren(...content);
  byId("confirmation-preview-status").textContent=[...values].some(field=>field.required && !field.value.trim())
    ? "Fehlende Angaben sind in eckigen Klammern markiert."
    : "";
}
function syncConfirmationAdvisers() {
  const names=[...new Set(calendars.map(adviserName))].sort((a,b)=>a.localeCompare(b,"de"));
  byId("confirmation-advisers").replaceChildren(...names.map(name=>new Option(name,name)));
}
function validSalutation(value) {return value==="Herr" || value==="Frau" ? value : "";}
function fillConfirmationAdviser(calendar,meet) {
  const fields=confirmationForm.elements;
  fields.adviser.value=calendar ? adviserName(calendar) : "";
  fields.adviserPhone.value=calendar ? profileFor(calendar)?.phone || "" : "";
  setConfirmationAdviserEmail(calendar);
  fields.appointmentType.value=meet ? "Per Video" : "Vor Ort";
  fields.salutation.value="";
  fields.adviserSalutation.value=validSalutation(profileFor(calendar)?.salutation);
}
function bookingContactProperties(fields) {
  const values = {};
  for (const [field,key] of [
    ["salutation","mseCustomerSalutation"],["customer","mseCustomer"],["customerEmail","mseCustomerEmail"],["customerPhone","mseCustomerPhone"],["sender","mseBookedBy"],["leadSource","mseLeadSource"],
  ]) {
    const value=String(fields.get(field) || "").trim();
    if (value) values[key]=value;
  }
  return Object.keys(values).length ? {extendedProperties:{private:values}} : {};
}
function eventContact(item) {
  const props=item.extendedProperties?.private ?? {};
  const description=String(item.description ?? "")
    .replace(/<\/(?:p|div|li)>|<br\s*\/?>/gi,"\n").replace(/<[^>]+>/g," ")
    .replace(/&nbsp;|&#160;/gi," ").replace(/&amp;/gi,"&");
  const source=(item.summary || "")+"\n"+description;
  const labeled=pattern=>source.match(pattern)?.[1]?.trim() || "";
  const emailPattern=/[A-Z0-9.!#$%&'*+/=?^_\u0060{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
  const unique=list=>[...new Set(list.map(value=>value.toLowerCase()))];
  const guests=(item.attendees ?? []).filter(person=>person.email && !person.self && !person.organizer && !person.resource);
  const guestAddresses=unique(guests.map(person=>person.email));
  const explicit=unique(labeled(/(?:^|\n)\s*(?:kunden[ -]?)?(?:e[ -]?mail(?:[ -]?adresse)?|mail)\s*[:=–-]\s*([^\n]+)/i).match(emailPattern) ?? []);
  const anyAddress=unique(description.match(emailPattern) ?? []);
  const storedAddresses=unique(String(props.mseCustomerEmail||"").match(emailPattern) ?? []);
  const likely=explicit.length ? explicit : guestAddresses.length ? guestAddresses : anyAddress;
  const recipients=storedAddresses.length===1 ? storedAddresses[0] :
    storedAddresses.length>1 ? "" : likely.length===1 ? likely[0] : "";
  const phone=labeled(/(?:^|\n)\s*(?:kunden[ -]?)?(?:telefon(?:nummer)?|tel\.?|mobil(?:nummer)?|handy(?:nummer)?)\s*[:=–-]\s*([^\n;]+)/i);
  const rawPhone=phone.match(/\+?\d[\d ()/.-]{5,35}/)?.[0].trim() || "";
  const customer=String(props.mseCustomer || labeled(/(?:^|\n)\s*(?:kundenname|kunde(?:\/in)?|name des kunden|ansprechpartner(?:in)?)\s*[:=–-]\s*([^\n;]+)/i) ||
    (recipients ? guests.find(person=>person.email.toLowerCase()===recipients)?.displayName : "") || "").trim().slice(0,120);
  return {salutation:validSalutation(props.mseCustomerSalutation),customer,sender:String(props.mseBookedBy || "").trim().slice(0,120),
    customerPhone:String(props.mseCustomerPhone || (rawPhone.replace(/\D/g,"").length>=7 ? rawPhone : "")).trim().slice(0,60),
    recipients};
}
function bookingConfirmationData(saved,body,fields,calendar) {
  const start=new Date(saved.start?.dateTime || body.start.dateTime);
  const contact=eventContact({...body,...saved});
  return {
    customer:String(fields.get("customer") || contact.customer).trim(),
    sender:String(fields.get("sender") || contact.sender).trim(),
    customerPhone:bookedCustomerPhone(fields.get("customerPhone")) || contact.customerPhone,
    recipients:String(fields.get("customerEmail") || contact.recipients).trim(),
    date:dateFormatter.format(start),time:clock.format(start),
    location:saved.location ?? body.location,meet:saved.hangoutLink || "",
    salutation:validSalutation(fields.get("salutation")) || contact.salutation,
    adviser:adviserName(calendar),adviserPhone:profileFor(calendar)?.phone || "",adviserEmail:bookingAdviserEmail(calendar),calendarId:calendar.id,
    adviserSalutation:validSalutation(profileFor(calendar)?.salutation),
  };
}
function openConfirmationData(data,pendingId) {
  activePendingConfirmation=pendingId ? {id:pendingId,required:true} : null;
  const values=confirmationForm.elements;
  confirmationAppointment=data;
  fillConfirmationAdviser(null,data.meet);
  values.salutation.value=validSalutation(data.salutation);
  values.adviser.value=data.adviser || "";
  values.adviserSalutation.value=validSalutation(data.adviserSalutation);
  values.adviserPhone.value=data.adviserPhone || "";
  const adviserCalendar=linkedConfirmationCalendar() || uniqueAdviserCalendar(data.adviser);
  setConfirmationAdviserEmail(adviserCalendar,data.adviserEmail);
  values.appointmentLocation.value=data.location || "";
  for (const name of ["customer","sender","recipients","customerPhone","date","time"]) values[name].value=data[name] || (name==="sender" ? ownConfirmationSignature?.name || "" : values[name].defaultValue);
  byId("confirmation-event").value="";
  byId("confirmation-existing").open=false;
  setConfirmationMode(true);
  refreshConfirmationTemplate();
  const missing=["customer","sender","recipients"].find(name=>!values[name].value);
  confirmationStatus(missing ? "Termin gespeichert. Ergänze die fehlenden Angaben für die Bestätigung." :
    "Termin gespeichert. Prüfe die vorbereitete Bestätigung vor dem Versand.");
  if (missing) values[missing].focus();
  else byId("confirmation-title").scrollIntoView({block:"start"});
}
function fillConfirmation() {
  activePendingConfirmation=null;
  const index=byId("confirmation-event").value;
  const item=index==="" ? null : confirmationEvents[Number(index)];
  if (!item) { confirmationAppointment=null; confirmationForm.elements.adviserEmail.readOnly=false; refreshConfirmationTemplate(); return; }
  if (/^[a-f0-9]{32}$/.test(item.id || "")) activePendingConfirmation={id:item.id,required:false};
  const start=new Date(item.start.dateTime);
  confirmationAppointment={
    date:dateFormatter.format(start),time:clock.format(start),location:item.location || "",meet:item.hangoutLink || "",
    calendarId:byId("confirmation-calendar").value,
  };
  const values=confirmationForm.elements;
  fillConfirmationAdviser(linkedConfirmationCalendar(),confirmationAppointment.meet);
  values.appointmentLocation.value=confirmationAppointment.location;
  values.date.value=confirmationAppointment.date;
  values.time.value=confirmationAppointment.time;
  const contact=eventContact(item);
  for (const field of ["customer","recipients","customerPhone"]) values[field].value=contact[field] || values[field].defaultValue;
  values.salutation.value=contact.salutation;
  if (contact.sender) values.sender.value=contact.sender;
  refreshConfirmationTemplate();
  byId("confirmation-events-status").textContent=contact.recipients ?
    "Termin- und Kundendaten übernommen. Bitte prüfe die Empfängeradresse." :
    "Keine eindeutige Kunden-E-Mail gefunden. Bitte gib die passende Adresse ein.";
}
for (const name of ["customer","date","time","sender","driveLink","salutation","adviser","adviserPhone","appointmentType","adviserSalutation","useCustomSignature","appointmentLocation"]) confirmationForm.elements[name].oninput=refreshConfirmationTemplate;
for (const name of ["recipients","subject","message","adviserEmail"]) confirmationForm.elements[name].oninput=renderConfirmationPreview;
function linkedConfirmationCalendar() {
  const id=confirmationAppointment?.calendarId;
  return id ? calendars.find(calendar=>calendar.id===id) || {id} : null;
}
function setConfirmationAdviserEmail(calendar,fallback="") {
  const field=confirmationForm.elements.adviserEmail;
  const email=bookingAdviserEmail(calendar);
  field.value=email || usableAdviserEmail(fallback);
  field.readOnly=Boolean(confirmationAppointment?.calendarId && email);
}
function uniqueAdviserCalendar(name) {
  const matches=calendars.filter(calendar=>adviserName(calendar)===String(name || "").trim());
  return matches.length===1 ? matches[0] : undefined;
}
confirmationForm.elements.adviser.onchange=()=>{
  const fields=confirmationForm.elements;
  const linked=linkedConfirmationCalendar();
  const calendar=linked || uniqueAdviserCalendar(fields.adviser.value);
  setConfirmationAdviserEmail(calendar,linked ? fields.adviserEmail.value : "");
  if (calendar) {
    const profile=profileFor(calendar);
    fields.adviserPhone.value=profile?.phone || "";
    fields.adviserSalutation.value=validSalutation(profile?.salutation);
  }
  refreshConfirmationTemplate();
};
byId("confirmation-existing").ontoggle=()=>{
  if (confirmationOpen && byId("confirmation-existing").open) showConfirmationCalendars();
};
byId("confirmation-calendar").onchange=loadConfirmationEvents;
byId("confirmation-week").onchange=loadConfirmationEvents;
byId("confirmation-event").onchange=fillConfirmation;
byId("confirmation-authorize").onclick=()=>{
  const readToken=token,button=byId("confirmation-authorize");
  if (!readToken || tokenExpires<=Date.now()) {confirmationStatus("Verbinde oder erneuere zuerst oben den Google-Kalender.");byId("connect").focus();return;}
  if (!window.google?.accounts?.oauth2) {confirmationStatus("Die Google-Anmeldung konnte nicht geladen werden. Lade den Kalender neu.");return;}
  button.disabled=true;
  const done=message=>{button.disabled=false;confirmationStatus(message);syncConfirmationButtons();};
  const client=google.accounts.oauth2.initTokenClient({
    client_id:config.clientId,scope:gmailScope+" https://www.googleapis.com/auth/userinfo.email",
    error_callback:()=>done("Gmail-Freigabe wurde geschlossen oder blockiert."),
    callback:async response=>{
      if (!response.access_token || !google.accounts.oauth2.hasGrantedAllScopes(response,gmailScope)) {
        done("Gmail-Versand wurde nicht freigegeben. Du kannst einen Entwurf öffnen.");return;
      }
      try {
        const [reader,sender]=await Promise.all([readToken,response.access_token].map(accessToken=>
          request(googleIdentity,{headers:{Authorization:"Bearer "+accessToken}})));
        if (token!==readToken || !reader.email || reader.email.toLowerCase()!==sender.email?.toLowerCase()) {
          done("Bitte verwende dasselbe Google-Konto wie im Kalender.");return;
        }
        gmailWrite={readToken,accessToken:response.access_token,expires:Date.now()+Number(response.expires_in||3600)*1000};
        gmailBlock="";
        done("Gmail-Versand ist freigegeben. Klicke auf „Bestätigung senden“, wenn alles stimmt.");
      } catch {done("Das Gmail-Konto konnte nicht bestätigt werden.");}
    }
  });
  client.requestAccessToken(googleAccount ? {login_hint:googleAccount,prompt:""} : {prompt:"select_account"});
};
function base64Bytes(bytes) {
  let binary="";
  for (let offset=0;offset<bytes.length;offset+=24576) {
    binary+=String.fromCharCode(...bytes.subarray(offset,offset+24576));
  }
  return btoa(binary);
}
const base64Text=text=>base64Bytes(new TextEncoder().encode(text));
const foldBase64=encoded=>encoded.match(/.{1,76}/g).join("\r\n");
const confirmationPdfLimit=10000000;
async function confirmationPdf(file) {
  if (!/\.pdf$/i.test(file.name) || file.size>confirmationPdfLimit) throw new Error("Wähle eine PDF-Datei mit höchstens 10 MB.");
  if (await file.slice(0,5).text()!=="%PDF-") throw new Error("Die Datei ist keine gültige PDF.");
  return {name:file.name,base64:foldBase64(base64Bytes(new Uint8Array(await file.arrayBuffer())))};
}
function confirmationRaw(to,bcc,subject,message,attachment) {
  const subjectParts=[];
  let part="";
  for (const char of subject.replace(/[\r\n]/g," ")) {
    if (new TextEncoder().encode(part+char).length>42) {subjectParts.push(part);part="";}
    part+=char;
  }
  if (part) subjectParts.push(part);
  const subjectLine=subjectParts.map(piece=>"=?UTF-8?B?"+base64Text(piece)+"?=").join("\r\n ");
  const headers=["To: "+(to || "undisclosed-recipients:;"),...(bcc.length ? ["Bcc: "+bcc.join(",\r\n ")] : []),"Subject: "+subjectLine,"MIME-Version: 1.0"];
  const body=["Content-Type: text/plain; charset=UTF-8","Content-Transfer-Encoding: base64","",
    foldBase64(base64Text(message.replace(/\r?\n/g,"\r\n")))];
  if (attachment) {
    const boundary="portal-"+crypto.randomUUID();
    const filename=attachment.name.replace(/[^A-Za-z0-9._ -]/g,"_").slice(-120);
    headers.push('Content-Type: multipart/mixed; boundary="'+boundary+'"',"","--"+boundary);
    body.push("--"+boundary,"Content-Type: application/pdf","Content-Transfer-Encoding: base64",
      'Content-Disposition: attachment; filename="'+filename+'"',"",attachment.base64,"--"+boundary+"--","");
  }
  return base64Text([...headers,...body].join("\r\n")).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
}
const confirmationFieldNames={
  salutation:"Anrede des Kunden",customer:"Kundenname",recipients:"E-Mail-Adresse des Kunden",date:"Datum",
  time:"Uhrzeit",sender:"Termin vereinbart von",adviser:"Berater",adviserSalutation:"Anrede des Beraters",
  adviserPhone:"Telefonnummer des Beraters",adviserEmail:"E-Mail-Adresse des Beraters",subject:"Betreff",message:"Nachricht",driveLink:"Google-Drive-Link",
};
function confirmationFieldProblem(field,message) {
  const panel=field.closest("details");
  if (panel) panel.open=true;
  confirmationStatus(message);
  const summary=byId("confirmation-validation");
  summary.textContent=message;
  summary.hidden=false;
  field.focus();
  return null;
}
function readConfirmation() {
  const fields=confirmationForm.elements;
  const missing=[...fields].filter(field=>field.required && !field.value.trim());
  if (missing.length) {
    return confirmationFieldProblem(missing[0],"Es fehlen noch: "+missing.map(field=>confirmationFieldNames[field.name]).join(", ")+".");
  }
  const invalid=[...fields].find(field=>field.validity && !field.validity.valid);
  if (invalid) {
    return confirmationFieldProblem(invalid,"Prüfe das Feld „"+(confirmationFieldNames[invalid.name] || invalid.name)+"“. "+invalid.validationMessage);
  }
  const recipients=[...new Set(fields.recipients.value.split(",").map(value=>value.trim().toLowerCase()).filter(Boolean))];
  if (!recipients.length || recipients.some(email=>! /^[^\s<>,;@]+@[^\s<>,;@]+\.[^\s<>,;@]+$/.test(email))) {
    return confirmationFieldProblem(fields.recipients,"Trage eine gültige Kunden-E-Mail-Adresse ein.");
  }
  const adviser=usableAdviserEmail(fields.adviserEmail.value).toLowerCase();
  if (!adviser) return confirmationFieldProblem(fields.adviserEmail,"Trage die persönliche E-Mail-Adresse des Beraters ein. Eine Google-Kalender-ID kann keine E-Mail empfangen.");
  const to=recipients.length===1 ? recipients[0] : "";
  const bcc=[...new Set([...(to ? [] : recipients),adviser])].filter(email=>email!==to);
  const subject=fields.subject.value.trim(),message=fields.message.value.trim();
  const rawLink=fields.driveLink.value.trim(),link=driveAttachmentLink(rawLink);
  if (rawLink && !link) return confirmationFieldProblem(fields.driveLink,"Gib einen gültigen Google-Drive-Link ein.");
  const file=fields.attachment.files[0];
  const body=link && !message.includes(link) ? message+"\n\nUnterlagen: "+link : message;
  return {to,bcc,subject,message:body,file};
}
function gmailSendProblem(error) {
  const status=error.httpStatus;
  const details=error.gmail;
  const reasons=new Set([
    ...(details?.errors || []).map(item=>item.reason),
    ...(details?.details || []).map(item=>item.reason),
    details?.status,
  ].filter(Boolean));
  const has=(...wanted)=>wanted.some(reason=>reasons.has(reason));
  if (status===401) return "Die Gmail-Sitzung ist abgelaufen oder ungültig. Erlaube den Gmail-Versand erneut.";
  if (has("SERVICE_DISABLED","accessNotConfigured")) return "Google meldet, dass die Gmail-API für das Portalprojekt nicht verfügbar ist (SERVICE_DISABLED). Eine erneute Freigabe behebt das nicht.";
  if (has("domainPolicy","ORG_RESTRICTION_VIOLATION","ADMIN_POLICY_ENFORCED")) return "Die Google-Workspace-Richtlinie blockiert den Gmail-Zugriff dieses Portals. Eine erneute Freigabe behebt das nicht.";
  if (has("ACCESS_TOKEN_SCOPE_INSUFFICIENT","insufficientPermissions")) return "Google lehnt das erteilte Token wegen fehlender Versandberechtigung ab (insufficientPermissions).";
  if (has("mailServiceNotEnabled","failedPrecondition","FAILED_PRECONDITION")) return "Gmail meldet, dass dieses Postfach für den direkten Versand nicht verfügbar ist ("+(details?.status || "failedPrecondition")+").";
  if (status===429 || has("dailyLimitExceeded","rateLimitExceeded","userRateLimitExceeded","RATE_LIMIT_EXCEEDED","QUOTA_EXCEEDED")) return "Google meldet ein Gmail-Limit. Versuche es später erneut.";
  if (status===403 || status===400) {
    const code=[...reasons].filter(reason=>typeof reason==="string" && /^[A-Za-z0-9_]{1,60}$/.test(reason)).join(", ");
    const explanation=typeof details?.message==="string" ? details.message.trim().slice(0,350) : "";
    return "Gmail hat den Versand abgelehnt (HTTP "+status+(code ? ", "+code : "")+")."+(explanation ? " Google meldet: "+explanation : "");
  }
  return status ? "Gmail meldet einen Fehler (HTTP "+status+"). Prüfe „Gesendet“, bevor du es erneut versuchst." :
    "Der Versand konnte nicht bestätigt werden. Prüfe deinen Gmail-Ordner „Gesendet“, bevor du es erneut versuchst.";
}
byId("confirmation-draft").onclick=()=>{
  const draft=readConfirmation();
  if (!draft) return;
  const query=new URLSearchParams({view:"cm",fs:"1",to:draft.to,bcc:draft.bcc.join(","),su:draft.subject,body:draft.message});
  if (googleAccount) query.set("authuser",googleAccount);
  window.open("https://mail.google.com/mail/?"+query,"_blank","noopener,noreferrer");
  if (draft.file) confirmationStatus("Bitte hänge die PDF im geöffneten Gmail-Entwurf manuell an.");
};
byId("confirmation-edit").addEventListener("invalid",()=>{byId("confirmation-edit").open=true;},true);
confirmationForm.onsubmit=async event=>{
  event.preventDefault();
  if (confirmationSending) return;
  const draft=readConfirmation(),accessToken=gmailToken();
  if (!draft) return;
  if (!accessToken) {
    syncConfirmationButtons();
    if (!token || tokenExpires<=Date.now()) {
      confirmationStatus("Verbinde oder erneuere zuerst oben den Google-Kalender. Danach kannst du den Gmail-Versand erlauben.");
      byId("connect").focus();
    } else {
      confirmationStatus("Die Gmail-Freigabe fehlt oder ist abgelaufen. Klicke auf „Gmail-Versand erlauben“ und versuche es erneut.");
      byId("confirmation-authorize").focus();
    }
    return;
  }
  const pending=activePendingConfirmation;
  let claimId;
  gmailBlock="";
  confirmationSending=true;
  syncConfirmationButtons();
  try {
    let attachment;
    if (draft.file) {
      confirmationStatus("PDF wird vorbereitet …");
      try {attachment=await confirmationPdf(draft.file);}
      catch(error) {confirmationStatus(error.message || "Die PDF konnte nicht gelesen werden.");return;}
    }
    if (pending) {
      const proposed=crypto.randomUUID();
      try {
        const outcome=await pendingRequest("claim",pending.id,undefined,proposed);
        if (outcome==="ok") claimId=proposed;
        else if (pending.required) {confirmationStatus("Diese Bestätigung ist nicht mehr in der offenen Liste.");return;}
      } catch(error) {confirmationStatus(error.message);return;}
    }
    confirmationStatus("Bestätigung für den Kunden und den Berater wird gesendet …");
    await request("https://gmail.googleapis.com/gmail/v1/users/me/messages/send",{
      method:"POST",headers:{Authorization:"Bearer "+accessToken,"Content-Type":"application/json"},
      body:JSON.stringify({raw:confirmationRaw(draft.to,draft.bcc,draft.subject,draft.message,attachment)}),
    });
    let queueProblem="";
    if (claimId) {
      try {await pendingRequest("complete",pending.id,undefined,claimId);activePendingConfirmation=null;}
      catch {queueProblem=" Der Teamstatus konnte nicht aktualisiert werden. Bitte vor einem erneuten Versand den Gmail-Ordner „Gesendet“ prüfen.";}
    }
    confirmationForm.elements.recipients.value="";
    confirmationStatus("Terminbestätigung an Kunde und Berater gesendet."+queueProblem);
  } catch(error) {
    if (error.httpStatus===401) gmailWrite=null;
    const problem=gmailSendProblem(error);
    if (error.httpStatus===403) gmailBlock=problem;
    if (claimId && error.httpStatus>=400 && error.httpStatus<500) {
      await pendingRequest("release",pending.id,undefined,claimId).catch(()=>{});
    }
    confirmationStatus(claimId && (!error.httpStatus || error.httpStatus>=500) ?
      problem+" Prüfe vor einem erneuten Versuch den Gmail-Ordner „Gesendet“." : problem);
  } finally {confirmationSending=false;syncConfirmationButtons();}
};

if (config.clientId) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(googleSessionKey) || "null");
    if (saved?.token) {
      token = saved.token;
      tokenExpires = saved.expiresAt;
      lastActivity = saved.lastActivity ?? Date.now();
      googleAccount = saved.googleAccount ?? "";
      if (!endIdleSession()) {
        if (needsGoogleToken()) googleTokenExpired();
        else connect(token,tokenExpires,lastActivity).catch(error => {
          if (error.httpStatus===401) googleTokenExpired();
          else status("Google-Kalender konnten nicht geladen werden. Klicke auf „Google-Kalender verbinden“, um es erneut zu versuchen.");
        });
      }
    }
  } catch {}
}
