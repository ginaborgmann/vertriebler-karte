
"use strict";
const byId = id => document.getElementById(id);
const form = byId("planner");
const planStatus = message => { byId("plan-status").textContent = message; };
let routePlan = null;
let timelineMode = "week";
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
  if (loadedWeek === monday(day)) drawWeek();
  else { clearCalculation(); loadWeek(); }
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
  const slots = (routePlan?.week===loadedWeek ? routePlan.days.get(day) ?? [] : []).map(slot => ({
    ...slot,fit:true,top:wallMinute(slot.earliest),bottom:slot.latestStart+slot.duration*60000>=end ? 1440 : wallMinute(slot.latestStart+slot.duration*60000)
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
  if (block.fit) return '<div class="timeline-block fit" tabindex="0" style="'+style+'" title="'+escapeHtml(markerDetails(block))+'">'+
    '<time>'+clock.format(block.earliest)+'–'+clock.format(block.latestStart+block.duration*60000)+'</time><strong>✓ Passt</strong>'+
    '<span> · '+block.duration+' Min.</span><br><span>'+minutes(block.toward)+' Min. hin · '+minutes(block.onward)+' Min. weiter</span></div>';
  const range = clock.format(block.start)+'–'+clock.format(block.end);
  const travel = plan?.times.get(block.postal);
  const travelLabel = Number.isFinite(travel?.to) && Number.isFinite(travel?.from)
    ? ' · '+minutes(travel.to)+' Min. zur neuen PLZ, '+minutes(travel.from)+' Min. von dort hierher' : '';
  return '<div class="timeline-block'+(block.transparent ? ' transparent' : '')+'" tabindex="0" style="'+style+
    '" title="'+escapeHtml(range+' · '+block.title+travelLabel)+'"><time>'+range+'</time><strong>'+
    escapeHtml(block.title)+'</strong>'+(travelLabel ? '<br><span>'+escapeHtml(travelLabel.slice(3))+'</span>' : '')+'</div>';
}
function drawWeek() {
  const currentDay = byId("day").value;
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
      positionBlocks(day.blocks).map(block => timelineBlock(block,firstHour,routePlan)).join("")+'</div>').join("");
  const week = byId("week");
  const x = week.scrollLeft, y = week.scrollTop;
  week.innerHTML = '<div class="timeline" style="--columns:'+days.length+';--hours:'+hours+'">'+
    '<div class="timeline-head timeline-clock">Uhr</div>'+header+allDay+'<div class="timeline-ruler">'+ruler+'</div>'+columns+'</div>';
  week.scrollLeft = x;
  week.scrollTop = y;
  week.querySelectorAll("[data-day]").forEach(button => { button.onclick = () => setDay(button.dataset.day); });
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
  const from = monday(day);
  const weekDates = Array.from({length:7},(_,i) => shiftDay(from,i));
  const duration = Number(byId("duration").value);
  byId("calculate").disabled = true;
  routePlan = null;
  if (loadedWeek === from) drawWeek();
  planStatus("Termine und Fahrzeiten für die Woche werden berechnet …");
  try {
    const items = await googleItems("calendars/"+encodeURIComponent(selected.id)+"/events",eventQuery(from,shiftDay(from,7)),accessToken);
    const events = normalizeEvents(items);
    if (current !== revision) return;
    const allPostals = Array.from(new Set(events.map(event => event.postal).filter(postal => postal && postal !== target)));
    const limited = allPostals.slice(0,12);
    const times = await getDrives(target,limited);
    if (current !== revision) return;
    const now = new Date();
    const today = dateFormatter.format(now);
    const days = new Map(weekDates.map(date => {
      const start = calendarMidnight(date), end = calendarMidnight(date,1);
      const eventsForDay = events.filter(event => event.start<end && event.end>start);
      const lower = date===today ? Math.max(start,Math.ceil(now.getTime()/60000)*60000) : start;
      return [date,findRouteSlots(eventsForDay,times,duration,lower,end)];
    }));
    routePlan = {week:from,days,times};
    if (loadedWeek === from) drawWeek();
    const count = Array.from(days.values()).reduce((sum,slots) => sum+slots.length,0);
    planStatus((count ? count+" "+(count===1 ? "passendes Zeitfenster markiert." : "passende Zeitfenster markiert.")
      : "Keine passende Lücke zwischen zwei Terminen mit bekannten Fahrzeiten gefunden.")+
      (allPostals.length>limited.length ? " Berechnet wurden bis zu 12 verschiedene Termin-PLZ." : ""));
  } catch (error) {
    if (current !== revision) return;
    if (error.httpStatus === 401) {
      reset();
      status("Deine Google-Freigabe ist abgelaufen. Bitte verbinde den Kalender erneut.");
    } else planStatus(error.message || "Die Kalenderabfrage konnte nicht abgeschlossen werden.");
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
