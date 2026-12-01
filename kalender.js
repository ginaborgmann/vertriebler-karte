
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
let calendars = [];
let revision = 0;
const geocodes = new Map();
const drives = new Map();
let geocodeQueue = Promise.resolve();
let geocodeLast = 0;
byId("day").value = dateFormatter.format(new Date());

function calendarMidnight(day, addDays = 0) {
  const local = new Date(day+"T00:00:00Z");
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
  calendars = [];
  form.hidden = true;
  byId("connect").hidden = false;
  byId("disconnect").hidden = true;
  byId("calendars").replaceChildren();
  results.replaceChildren();
}
async function connect(accessToken) {
  token = accessToken;
  const current = ++revision;
  status("Google-Kalender werden geladen …");
  const items = await googleItems("users/me/calendarList",{minAccessRole:"reader",maxResults:"250"},accessToken);
  if (current !== revision) return;
  calendars = items.filter(item => !item.deleted && !/holiday@group\.v\.calendar\.google\.com$/i.test(item.id));
  const calendarList = byId("calendars");
  calendarList.replaceChildren();
  for (const [index,calendar] of calendars.entries()) {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = String(index);
    box.checked = calendar.primary === true;
    label.append(box,calendar.summaryOverride || calendar.summary || "Google-Kalender");
    calendarList.append(label);
  }
  if (calendars.length && !calendarList.querySelector(":checked")) calendarList.querySelector("input").checked = true;
  form.hidden = !calendars.length;
  byId("disconnect").hidden = false;
  byId("connect").hidden = true;
  status(calendars.length ? "Wähle die Kalender und gib die PLZ des neuen Termins ein." : "Für dieses Google-Konto sind keine Kalender mit Leseberechtigung verfügbar.");
}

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
function normalizeEvents(items) {
  return items.filter(event => event.status !== "cancelled" && event.transparency !== "transparent").map(event => {
    const timed = Boolean(event.start?.dateTime && event.end?.dateTime);
    const start = timed ? Date.parse(event.start.dateTime) : event.start?.date ? calendarMidnight(event.start.date) : NaN;
    const end = timed ? Date.parse(event.end.dateTime) : event.end?.date ? calendarMidnight(event.end.date) : NaN;
    const postal = timed ? String(event.location ?? "").match(/(?:^|[^\d])(\d{5})(?:\s+[^\d]|\s*$)/)?.[1] : undefined;
    return {start,end,timed,postal,title:event.summary || "Termin ohne Titel"};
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
      connect(reply.access_token).catch(() => { reset(); status("Google-Kalender konnten nicht geladen werden."); });
    }
  });
  client.requestAccessToken({prompt:"select_account"});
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
  const selected = Array.from(byId("calendars").querySelectorAll(":checked"), box => calendars[Number(box.value)]);
  if (!selected.length) { status("Wähle mindestens einen Kalender aus."); return; }
  const target = byId("postal").value.trim();
  const day = byId("day").value;
  const duration = Number(byId("duration").value);
  const start = calendarMidnight(day);
  byId("calculate").disabled = true;
  results.replaceChildren();
  status("Termine und Fahrzeiten werden geladen …");
  try {
    const query = {singleEvents:"true",orderBy:"startTime",timeZone:berlin,timeMin:new Date(start).toISOString(),
      timeMax:new Date(calendarMidnight(day,1)).toISOString(),fields:"nextPageToken,items(status,transparency,start,end,summary,location)"};
    const sheets = await Promise.all(selected.map(async calendar => {
      try {
        const events = await googleItems("calendars/"+encodeURIComponent(calendar.id)+"/events",query,accessToken);
        return {calendar,events:normalizeEvents(events)};
      } catch (error) {
        if (error.httpStatus === 401) throw error;
        return {calendar,error:true};
      }
    }));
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
      ? "Fahrzeiten für bis zu 12 verschiedene Termin-PLZ berechnet. Wähle bei Bedarf weniger Kalender."
      : "Terminlücken für PLZ "+target+" geprüft."));
  } catch (error) {
    if (current !== revision) return;
    if (error.httpStatus === 401) {
      reset();
      status("Deine Google-Freigabe ist abgelaufen. Bitte verbinde den Kalender erneut.");
    } else status("Die Kalenderabfrage konnte nicht abgeschlossen werden.");
  } finally {
    byId("calculate").disabled = false;
  }
};