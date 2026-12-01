
"use strict";
const byId = id => document.getElementById(id);
const form = byId("planner");
const planStatus = message => { byId("plan-status").textContent = message; };
let routePlan = null;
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
  routePlan = null;
  planStatus("");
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
  routePlan = null;
  planStatus("");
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
    if (background && (routePlan || byId("calculate").disabled)) {
      clearCalculation();
      planStatus("Kalender geändert. Prüfe die PLZ erneut, um passende Zeiten zu markieren.");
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
    const events = weekEvents.filter(event => event.start<end && event.end>start);
    const fits = routePlan?.day === day ? routePlan.slots.map(slot => ({...slot,fit:true,start:slot.earliest})) : [];
    const entries = [...events,...fits].sort((a,b) => a.start-b.start).map(event => {
      if (event.fit) return '<button type="button" class="fit-marker week-fit" title="'+escapeHtml(markerDetails(event))+
        '">✓ Passt ab '+clock.format(event.earliest)+'</button>';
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
  week.querySelectorAll(".week-fit").forEach(button => { button.onclick = () => byId("day-agenda").scrollIntoView({block:"start"}); });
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
  const plan = routePlan?.day === day ? routePlan : null;
  const entries = [...events,...gaps].sort((a,b) => a.start-b.start);
  const lines = entries.map(event => {
    const time = event.free || event.timed ? (event.start<start ? "…" : clock.format(event.start))+"–"+
      (event.end>=end ? "…" : clock.format(event.end)) : "Ganztägig";
    if (event.free) {
      const fits = (plan?.slots ?? []).filter(slot => slot.earliest>=event.start && slot.earliest<event.end);
      const markers = fits.map(slot => '<span class="fit-marker">✓ '+escapeHtml(markerDetails(slot))+'</span>').join("");
      return '<div class="day-line free"><time>'+time+'</time><div><strong>Frei · '+
        Math.floor((event.end-event.start)/60000)+' Min.</strong>'+markers+'</div></div>';
    }
    const route = plan?.times.get(event.postal);
    const travel = Number.isFinite(route?.to) && Number.isFinite(route?.from)
      ? 'Zur neuen PLZ: '+minutes(route.to)+' Min. · Von dort hierher: '+minutes(route.from)+' Min.'
      : plan && event.timed && !event.transparent ? 'Fahrzeit unbekannt' : '';
    return '<div class="day-line'+(event.transparent ? ' transparent' : '')+'" style="--event-color:'+eventColor(event)+'"><time>'+
      time+'</time><div><strong>'+escapeHtml(event.title)+(event.transparent ? ' · blockiert keine Zeit' : '')+'</strong>'+
      (travel ? '<span class="event-travel">'+travel+'</span>' : '')+'</div></div>';
  }).join("");
  byId("day-agenda").innerHTML = '<h3>Tagesübersicht · '+shortDate.format(start)+'</h3>'+
    '<p class="muted">Freie Kalenderzeit von 08:00 bis 18:00 Uhr. Passende Zeiten erscheinen nach der PLZ-Prüfung.</p>'+lines;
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
function findRouteSlots(events, times, duration, lowerBound, upperBound) {
  let previous;
  const slots = [];
  for (const event of events) {
    const candidate = gap(previous,event,times,duration,lowerBound);
    if (candidate) {
      const latest = Math.min(candidate.latest,upperBound);
      if (latest-candidate.earliest>=duration*60000) slots.push({...candidate,latestStart:latest-duration*60000,duration});
    }
    if (!previous || event.end>previous.end) previous = event;
  }
  return slots;
}
function markerDetails(slot) {
  const start = clock.format(slot.earliest);
  const last = clock.format(slot.latestStart);
  return 'Passt '+(start===last ? 'um '+start : 'ab '+start+' bis '+last)+' Uhr · '+slot.duration+
    ' Min. Termin · '+minutes(slot.toward)+' Min. Anfahrt · '+minutes(slot.onward)+' Min. Weiterfahrt';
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
  routePlan = null;
  planStatus("");
  if (loadedWeek === monday(day)) drawWeek();
  planStatus("Termine und Fahrzeiten werden geladen …");
  try {
    const items = await googleItems("calendars/"+encodeURIComponent(selected.id)+"/events",eventQuery(day,shiftDay(day,1)),accessToken);
    const events = normalizeEvents(items);
    if (current !== revision) return;
    const allPostals = Array.from(new Set(events.map(event => event.postal)
      .filter(postal => postal && postal !== target))).sort();
    const limited = allPostals.slice(0,12);
    let times = new Map();
    let routeProblem = "";
    try { times = await getDrives(target,limited); } catch (error) { routeProblem = error.message; }
    if (current !== revision) return;
    const now = new Date();
    const lowerBound = Math.max(calendarMidnight(day,0,8),
      dateFormatter.format(now) === day ? Math.ceil(now.getTime()/60000)*60000 : start);
    const slots = findRouteSlots(events,times,duration,lowerBound,calendarMidnight(day,0,18));
    routePlan = {day,slots,times};
    if (loadedWeek === monday(day)) drawWeek();
    planStatus(routeProblem || (slots.length
      ? slots.length+" passende "+(slots.length===1 ? "Zeit im Kalender markiert." : "Zeiten im Kalender markiert.")
      : "Keine passende Lücke zwischen zwei Terminen mit bekannten Fahrzeiten gefunden.")+
      (allPostals.length>limited.length ? " Für bis zu 12 verschiedene Termin-PLZ wurden Fahrzeiten berechnet." : ""));

  } catch (error) {
    if (current !== revision) return;
    if (error.httpStatus === 401) {
      reset();
      status("Deine Google-Freigabe ist abgelaufen. Bitte verbinde den Kalender erneut.");
    } else planStatus("Die Kalenderabfrage konnte nicht abgeschlossen werden.");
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
