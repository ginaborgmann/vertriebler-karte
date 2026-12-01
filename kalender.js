
"use strict";
const byId = id => document.getElementById(id);
const form = byId("planner");
const results = byId("results");
const googleScope = "https://www.googleapis.com/auth/calendar.readonly";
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
let eventColors = {};
let refreshingWeek = false;
const googleSessionKey = "mse-calendar-google-session-v1";
let calendars = [];
let selectedCalendar = null;
let weekEvents = [];
let weekVersion = 0;
let loadedWeek = "";
let revision = 0;
const geocodes = new Map();
const drives = new Map();
let geocodeQueue = Promise.resolve();
let geocodeLast = 0;
byId("day").value = dateFormatter.format(new Date());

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
  revision++;
  token = "";
  tokenExpires = 0;
  eventColors = {};
  try { sessionStorage.removeItem(googleSessionKey); } catch {}
  calendars = [];
  selectedCalendar = null;
  weekVersion++;
  loadedWeek = "";
  weekEvents = [];
  byId("workspace").hidden = true;
  byId("calculate").disabled = false;
  byId("week").replaceChildren();
  byId("day-agenda").replaceChildren();
  byId("connect").hidden = false;
  byId("disconnect").hidden = true;
  byId("calendars").replaceChildren();
  results.replaceChildren();
}
async function connect(accessToken, expiresAt) {
  token = accessToken;
  tokenExpires = expiresAt;
  try { sessionStorage.setItem(googleSessionKey,JSON.stringify({token,expiresAt})); } catch {}
  const current = ++revision;
  status("Google-Kalender werden geladen …");
  const [items, colors] = await Promise.all([
    googleItems("users/me/calendarList",{minAccessRole:"reader",maxResults:"250"},accessToken),
    request(calendarBase+"colors",{headers:{Authorization:"Bearer "+accessToken}}).catch(() => null)
  ]);
  if (current !== revision) return;
  eventColors = colors?.event ?? {};
  calendars = items.filter(item => !item.deleted && !/holiday@group\.v\.calendar\.google\.com$/i.test(item.id))
    .sort((a,b) => adviserName(a).localeCompare(adviserName(b),"de",{sensitivity:"base"}));
  byId("workspace").hidden = !calendars.length;
  byId("disconnect").hidden = false;
  byId("connect").hidden = true;
  byId("filter").value = "";
  drawAdvisers();
  const first = calendars.find(calendar => !calendar.primary) ?? calendars[0];
  if (first) selectAdviser(first);
  status(first ? "Google-Kalender verbunden." : "Für dieses Google-Konto sind keine Kalender mit Leseberechtigung verfügbar.");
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
function adviserName(calendar) {
  return calendar.summaryOverride || calendar.summary || "Google-Kalender";
}
function drawAdvisers() {
  const container = byId("calendars");
  const search = byId("filter").value.trim().toLocaleLowerCase("de");
  const visible = calendars.filter(calendar => adviserName(calendar).toLocaleLowerCase("de").includes(search));
  container.replaceChildren(...visible.map(calendar => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary";
    const dot = document.createElement("span");
    dot.className = "calendar-color";
    dot.setAttribute("aria-hidden","true");
    dot.style.setProperty("--event-color",validColor(calendar.backgroundColor));
    button.append(dot,adviserName(calendar));
    button.setAttribute("aria-pressed",String(calendar === selectedCalendar));
    button.onclick = () => selectAdviser(calendar);
    return button;
  }));
  if (!visible.length) container.textContent = "Keine passenden Berater gefunden.";
}
function clearCalculation() {
  revision++;
  byId("calculate").disabled = false;
  results.replaceChildren();
}
function selectAdviser(calendar) {
  selectedCalendar = calendar;
  drawAdvisers();
  clearCalculation();
  loadWeek();
}
function setDay(day) {
  if (!day) return;
  byId("day").value = day;
  clearCalculation();
  if (loadedWeek === monday(day)) drawWeek();
  else loadWeek();
}
function eventQuery(from,to) {
  return {singleEvents:"true",orderBy:"startTime",timeZone:berlin,timeMin:new Date(calendarMidnight(from)).toISOString(),
    timeMax:new Date(calendarMidnight(to)).toISOString(),fields:"nextPageToken,items(status,transparency,start,end,summary,location,colorId)"};
}
async function loadWeek(background = false) {
  if (!selectedCalendar || !token) return;
  const current = ++weekVersion;
  const from = monday(byId("day").value);
  const to = shiftDay(from,7);
  const calendar = selectedCalendar;
  if (!background) {
    loadedWeek = "";
    byId("calendar-title").textContent = adviserName(calendar);
    byId("week-status").textContent = "Kalender wird geladen …";
    byId("week").replaceChildren();
    byId("day-agenda").replaceChildren();
  }
  try {
    const items = await googleItems("calendars/"+encodeURIComponent(calendar.id)+"/events",eventQuery(from,to),token);
    if (current !== weekVersion) return;
    const nextEvents = normalizeEvents(items,true);
    if (background && JSON.stringify(weekEvents) === JSON.stringify(nextEvents)) return;
    if (background && (results.childElementCount || byId("calculate").disabled)) {
      clearCalculation();
      status("Kalender aktualisiert. Prüfe die Fahrzeiten erneut, um die Änderungen einzubeziehen.");
    }
    weekEvents = nextEvents;
    loadedWeek = from;
    byId("week-status").textContent = shortDate.format(calendarMidnight(from))+" – "+shortDate.format(calendarMidnight(shiftDay(from,6)));
    drawWeek();
  } catch (error) {
    if (current !== weekVersion) return;
    if (error.httpStatus === 401) {
      reset();
      status("Deine Google-Freigabe ist abgelaufen. Bitte verbinde den Kalender erneut.");
    } else if (!background) byId("week-status").textContent = "Dieser Kalender konnte nicht geladen werden.";
  }
}
function drawWeek() {
  const currentDay = byId("day").value;
  const days = Array.from({length:7},(_,index) => {
    const day = shiftDay(loadedWeek,index);
    const start = calendarMidnight(day);
    const end = calendarMidnight(day,1);
    const entries = weekEvents.filter(event => event.start<end && event.end>start).map(event => {
      const time = event.timed ? (event.start<start ? "…" : clock.format(event.start))+"–"+
        (event.end>end ? "…" : clock.format(event.end)) : "Ganztägig";
      return '<div class="week-event" style="--event-color:'+eventColor(event)+'"><time>'+time+'</time><strong>'+escapeHtml(event.title)+'</strong></div>';
    }).join("");
    return '<section class="week-day"><h3><button type="button" class="day-pick" data-day="'+day+
      '" aria-pressed="'+(day===currentDay)+'">'+weekday.format(start)+'</button></h3>'+
      (entries || '<div class="muted">Keine Termine</div>')+'</section>';
  });
  const week = byId("week");
  week.innerHTML = days.join("");
  week.querySelectorAll("[data-day]").forEach(button => { button.onclick = () => setDay(button.dataset.day); });
  drawDayAgenda();
}
function validColor(value) {
  return /^#[0-9a-f]{6}$/i.test(value ?? "") ? value : "#86b69b";
}
function eventColor(event) {
  return validColor(eventColors[event.colorId]?.background || selectedCalendar?.backgroundColor);
}
function availableGaps(events,start,end) {
  let cursor = start;
  const gaps = [];
  for (const event of events) {
    if (event.transparent || event.end<=cursor || event.start>=end) continue;
    if (event.start>cursor) gaps.push({start:cursor,end:event.start,free:true});
    cursor = Math.max(cursor,event.end);
  }
  if (cursor<end) gaps.push({start:cursor,end,free:true});
  return gaps;
}
function drawDayAgenda() {
  const day = byId("day").value;
  const start = calendarMidnight(day);
  const end = calendarMidnight(day,1);
  const events = weekEvents.filter(event => event.start<end && event.end>start);
  const gaps = availableGaps(events,calendarMidnight(day,0,8),calendarMidnight(day,0,18));
  const entries = [...events,...gaps].sort((a,b) => a.start-b.start);
  const lines = entries.map(event => {
    const time = event.free || event.timed ? (event.start<start ? "…" : clock.format(event.start))+"–"+
      (event.end>=end ? "…" : clock.format(event.end)) : "Ganztägig";
    if (event.free) return '<div class="day-line free"><time>'+time+'</time><strong>Frei · '+
      Math.floor((event.end-event.start)/60000)+' Min.</strong></div>';
    return '<div class="day-line'+(event.transparent ? ' transparent' : '')+'" style="--event-color:'+eventColor(event)+'"><time>'+
      time+'</time><strong>'+escapeHtml(event.title)+(event.transparent ? ' · blockiert keine Zeit' : '')+'</strong></div>';
  }).join("");
  byId("day-agenda").innerHTML = '<h3>Tagesübersicht · '+shortDate.format(start)+'</h3>'+
    '<p class="muted">Freie Kalenderzeit von 08:00 bis 18:00 Uhr. Fahrtzeiten prüfst du unten per PLZ.</p>'+lines;
}
async function refreshCalendar() {
  if (document.hidden || !selectedCalendar || !token || !loadedWeek || refreshingWeek) return;
  if (Date.now()>=tokenExpires) {
    reset();
    status("Deine Google-Freigabe ist abgelaufen. Bitte verbinde den Kalender erneut.");
    return;
  }
  refreshingWeek = true;
  try { await loadWeek(true); } finally { refreshingWeek = false; }
}
setInterval(refreshCalendar,45000);
document.addEventListener("visibilitychange",refreshCalendar);
byId("filter").oninput = drawAdvisers;
byId("day").onchange = event => setDay(event.target.value || dateFormatter.format(new Date()));
byId("today").onclick = () => setDay(dateFormatter.format(new Date()));
byId("prev").onclick = () => setDay(shiftDay(byId("day").value || dateFormatter.format(new Date()),-7));
byId("next").onclick = () => setDay(shiftDay(byId("day").value || dateFormatter.format(new Date()),7));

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
function getDrives(target, postals) {
  const key = target+"|"+postals.join(",");
  if (!drives.has(key)) {
    const job = (async () => {
      const coords = await Promise.all([target,...postals].map(postal => geocode(postal).catch(() => null)));
      if (!coords[0]) throw new Error("Die neue PLZ konnte nicht aufgelöst werden.");
      const resolved = postals.map((postal,index) => ({postal,coord:coords[index+1]})).filter(item => item.coord);
      const result = new Map([[target,{to:0,from:0}]]);
      if (!resolved.length) return result;
      const positions = [coords[0],...resolved.map(item => item.coord)].map(coord => coord.join(",")).join(";");
      const data = await request((config.routing || "https://router.project-osrm.org")+"/table/v1/driving/"+positions+"?annotations=duration");
      if (data.code !== "Ok" || !data.durations) throw new Error("Fahrzeiten konnten nicht berechnet werden.");
      resolved.forEach((item,index) => result.set(item.postal,{to:data.durations[index+1]?.[0],from:data.durations[0]?.[index+1]}));
      return result;
    })();
    drives.set(key,job);
    job.catch(() => drives.delete(key));
  }
  return drives.get(key);
}
function normalizeEvents(items, includeFree = false) {
  return items.filter(event => event.status !== "cancelled" && (includeFree || event.transparency !== "transparent")).map(event => {
    const timed = Boolean(event.start?.dateTime && event.end?.dateTime);
    const start = timed ? Date.parse(event.start.dateTime) : event.start?.date ? calendarMidnight(event.start.date) : NaN;
    const end = timed ? Date.parse(event.end.dateTime) : event.end?.date ? calendarMidnight(event.end.date) : NaN;
    const postal = timed ? String(event.location ?? "").match(/(?:^|[^\d])(\d{5})(?:\s+[^\d]|\s*$)/)?.[1] : undefined;
    return {start,end,timed,postal,transparent:event.transparency === "transparent",colorId:event.colorId,title:event.summary || "Termin ohne Titel"};
  }).filter(event => Number.isFinite(event.start) && event.end>event.start)
    .sort((a,b) => a.start-b.start || b.end-a.end);
}
function gap(before, after, times, duration, lowerBound) {
  if (!before?.timed || !after?.timed || before.end>=after.start) return null;
  const toward = times.get(before.postal)?.to;
  const onward = times.get(after.postal)?.from;
  if (!Number.isFinite(toward) || !Number.isFinite(onward)) return null;
  const earliest = Math.max(lowerBound,before.end+minutes(toward)*60000);
  const latest = after.start-minutes(onward)*60000;
  return {earliest,latest,toward,onward,fits:latest-earliest>=duration*60000};
}
function renderCalendar(sheet, times, duration, lowerBound) {
  const name = escapeHtml(sheet.calendar.summaryOverride || sheet.calendar.summary || "Google-Kalender");
  if (sheet.error) return '<section class="panel"><h2>'+name+'</h2><p>Dieser Kalender konnte nicht geladen werden.</p></section>';
  let previous;
  let suggested = false;
  const entries = sheet.events.map(event => {
    const slot = gap(previous,event,times,duration,lowerBound);
    if (!previous || event.end>previous.end) previous = event;
    const timing = times.get(event.postal);
    const trip = Number.isFinite(timing?.to) && Number.isFinite(timing?.from)
      ? 'Vom Termin zur neuen PLZ: ca. '+minutes(timing.to)+' Min. · Von der neuen PLZ zum Termin: ca. '+minutes(timing.from)+' Min.'
      : event.timed ? 'Fahrzeit '+(event.postal ? 'nicht verfügbar.' : 'unbekannt, es fehlt eine PLZ im Terminort.') : '';
    if (slot?.fits) suggested = true;
    const suggestion = slot?.fits
      ? '<div class="slot"><strong>Termin passt ab '+clock.format(slot.earliest)+' Uhr</strong><p>'+duration+' Min. Termin · '+minutes(slot.toward)+' Min. Anfahrt · '+minutes(slot.onward)+' Min. Weiterfahrt</p><p>Maximal '+Math.floor((slot.latest-slot.earliest)/60000)+' Min. vor dem nächsten Termin.</p></div>'
      : '';
    return suggestion+'<div class="event"><strong>'+(event.timed ? clock.format(event.start)+'–'+clock.format(event.end) : 'Ganztägig')+
      ' · '+escapeHtml(event.title)+'</strong>'+(trip ? '<p class="muted">'+escapeHtml(trip)+'</p>' : '')+'</div>';
  }).join("");
  return '<section class="panel"><h2>'+name+'</h2>'+
    (!suggested ? '<p class="muted">Keine passende Lücke zwischen zwei Terminen mit berechenbarer Fahrzeit gefunden.</p>' : '')+
    (entries || '<p>Keine belegten Termine an diesem Tag.</p>')+'</section>';
}

byId("connect").onclick = () => {
  if (!config.clientId) {
    status("Google-Kalender ist noch nicht eingerichtet. Eine Google-OAuth-Webclient-ID fehlt.");
    return;
  }
  if (!window.google?.accounts?.oauth2) {
    status("Google-Anmeldung konnte nicht geladen werden. Bitte lade die Seite neu.");
    return;
  }
  const client = google.accounts.oauth2.initTokenClient({
    client_id:config.clientId,scope:googleScope,error_callback:() => status("Google-Anmeldung wurde geschlossen oder blockiert."),
    callback:reply => {
      if (!reply.access_token || !google.accounts.oauth2.hasGrantedAllScopes(reply,googleScope)) {
        status("Google-Kalenderzugriff wurde nicht freigegeben.");
        return;
      }
      connect(reply.access_token,Date.now()+Number(reply.expires_in || 3600)*1000).catch(() => { reset(); status("Google-Kalender konnten nicht geladen werden."); });
    }
  });
  client.requestAccessToken({prompt:""});
};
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
form.onsubmit = async event => {
  event.preventDefault();
  const current = ++revision;
  const accessToken = token;
  const selected = selectedCalendar;
  if (!selected) return;
  const target = byId("postal").value.trim();
  const day = byId("day").value;
  const duration = Number(byId("duration").value);
  const start = calendarMidnight(day);
  byId("calculate").disabled = true;
  results.replaceChildren();
  status("Termine und Fahrzeiten werden geladen …");
  try {
    const items = await googleItems("calendars/"+encodeURIComponent(selected.id)+"/events",eventQuery(day,shiftDay(day,1)),accessToken);
    const sheets = [{calendar:selected,events:normalizeEvents(items)}];
    if (current !== revision) return;
    const allPostals = Array.from(new Set(sheets.flatMap(sheet => (sheet.events ?? []).map(event => event.postal))
      .filter(postal => postal && postal !== target))).sort();
    const limited = allPostals.slice(0,12);
    let times = new Map();
    let routeProblem = "";
    try { times = await getDrives(target,limited); } catch (error) { routeProblem = error.message; }
    if (current !== revision) return;
    const now = new Date();
    const lowerBound = dateFormatter.format(now) === day ? Math.ceil(now.getTime()/60000)*60000 : start;
    results.innerHTML = sheets.map(sheet => renderCalendar(sheet,times,duration,lowerBound)).join("")+
      '<p class="muted">Kartendaten © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap-Mitwirkende</a></p>';
    status(routeProblem || (allPostals.length>limited.length
      ? "Fahrzeiten für bis zu 12 verschiedene Termin-PLZ berechnet. Weitere PLZ haben keine berechnete Fahrzeit."
      : "Terminlücken für PLZ "+target+" geprüft."));
  } catch (error) {
    if (current !== revision) return;
    if (error.httpStatus === 401) {
      reset();
      status("Deine Google-Freigabe ist abgelaufen. Bitte verbinde den Kalender erneut.");
    } else status("Die Kalenderabfrage konnte nicht abgeschlossen werden.");
  } finally {
    if (current === revision) byId("calculate").disabled = false;
  }
};
if (config.clientId) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(googleSessionKey) || "null");
    if (saved?.token && saved.expiresAt>Date.now()) {
      connect(saved.token,saved.expiresAt).catch(() => { reset(); status("Bitte verbinde deinen Google-Kalender erneut."); });
    } else if (saved) reset();
  } catch {}
}
