"use strict";
(() => {
const byId=id=>document.getElementById(id);
const dateFormatter=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Berlin"});
let commissionRevision = 0;
const sessionKey="employee_portal_session";
const decimal=new Intl.NumberFormat("de-DE",{maximumFractionDigits:2});
function rate(count,minutes) {return minutes>0 ? decimal.format(count*60/minutes) : "—";}
function missingHours(count) {return count===1 ? "Bei einer Schicht fehlt eine Ist-Zeit." : "Bei "+count+" Schichten fehlen Ist-Zeiten.";}
const commissionMoney = new Intl.NumberFormat("de-DE",{style:"currency",currency:"EUR",maximumFractionDigits:0});
function commissionTier(count) {
  return count<100 ? {amount:0,next:100} : {
    amount:250+Math.floor((count-100)/20)*50,
    next:100+(Math.floor((count-100)/20)+1)*20,
  };
}
function pointLabel(units){
  const n=units/6000;
  return n.toLocaleString("de-DE",{maximumFractionDigits:4})+(n===1?" Terminpunkt":" Terminpunkte");
}
function renderPoints(own,admin){
  const list=byId("point-entries");
  list.replaceChildren();
  byId("point-total").textContent=pointLabel(own.downtimeUnits||0);
  const entries=own.pointEntries||[];
  if(!entries.length)list.textContent="Für diesen Zeitraum gibt es keine Gutschriften aus Ausfallzeiten.";
  for(const entry of entries){
    const row=document.createElement("article");
    const info=document.createElement("div");
    const period=entry.day.split("-").reverse().join(".")+" · "+entry.starts+" – "+entry.ends+" Uhr";
    const title=document.createElement("strong");
    title.textContent=period;
    const activity=document.createElement("div");
    activity.textContent=entry.activity;
    const rateInfo=document.createElement("small");
    rateInfo.textContent=pointLabel(entry.rate*6000)+" pro Stunde";
    info.append(title,activity,rateInfo);
    const points=document.createElement("strong");
    points.textContent="+"+pointLabel(entry.units);
    row.append(info,points);
    if(admin){
      const employee=adminPerson.value,month=byId("commission-month").value;
      const button=document.createElement("button");
      button.type="button";
      button.className="secondary";
      button.textContent="Punkte löschen";
      button.setAttribute("aria-label",points.textContent+" vom "+period+" löschen");
      button.onclick=async()=>{
        const token=adminOnly();
        if(!token || adminPanel.hidden || employee!==adminPerson.value || month!==byId("commission-month").value)return;
        if(!confirm(own.name+" · "+period+"\n"+pointLabel(entry.units)+" aus der Provision löschen?\nDie Ausfallzeit wird wieder zur Prüfung geöffnet."))return;
        button.disabled=true;
        const feedback=byId("point-feedback");
        feedback.textContent="Gutschrift wird entfernt …";
        try{
          const response=await fetch(window.SUPABASE_URL+"/rest/v1/rpc/portal_downtime_v1",{
            method:"POST",headers:{apikey:window.SUPABASE_PUBLISHABLE_KEY,"Content-Type":"application/json"},
            body:JSON.stringify({portal_token:token,month_start:entry.day.slice(0,7)+"-01",entry:{action:"remove_credit",employee,id:entry.id,approvedAt:entry.approvedAt,version:entry.version}})
          });
          const data=await response.json();
          if(!response.ok || !data.saved)throw Error(data.code==="P0001"?data.message:"Löschen fehlgeschlagen. Bitte neu laden.");
          if(adminPanel.hidden || token!==adminOnly() || employee!==adminPerson.value || month!==byId("commission-month").value)return;
          await loadCommissionDashboard();
          if(!adminPanel.hidden && employee===adminPerson.value && month===byId("commission-month").value && token===adminOnly())
            feedback.textContent="Gutschrift gelöscht. Die Ausfallzeit ist wieder offen.";
        }catch(error){
          if(button.isConnected)feedback.textContent=error instanceof TypeError?"Verbindung unterbrochen. Bitte neu laden und Punktestand prüfen.":error.message;
          button.disabled=false;
        }
      };
      row.append(button);
    }
    list.append(row);
  }
}
function renderCommission(own) {
  const confirmed=own.count || 0;
  const booked=own.bookedCount ?? confirmed;
  const completed=own.completedCount ?? own.completed ?? 0;
  byId("commission-completed").textContent=String(completed);
  byId("commission-completion-rate").textContent=booked ? new Intl.NumberFormat("de-DE",{style:"percent",maximumFractionDigits:1}).format(completed/booked) : "—";
  const minutes=own.workedMinutes || 0;
  const incomplete=own.missingActual || 0;
  byId("commission-hours").textContent=decimal.format(minutes/60);
  byId("commission-rate").textContent=rate(confirmed,minutes);
  byId("commission-hours-status").textContent=incomplete ? missingHours(incomplete)+(minutes ? " Die Quote ist vorläufig." : "") :
    minutes ? "" : "Eine Quote erscheint, sobald Ist-Stunden im Arbeitsplan erfasst sind.";
  // 60 minutes × 100 hundredths per appointment. Round only for display.
  const units=Number(own.downtimeUnits || 0);
  const credited=units/6000;
  const effective=(completed*6000+units)/6000;
  const fmt=n=>n.toLocaleString("de-DE",{maximumFractionDigits:4});
  byId("commission-credit").textContent=completed+" gewertete Termine + "+fmt(credited)+" aus Ausfallzeiten = "+pointLabel(completed*6000+units)+" für die tatsächliche Provision.";
  const {amount,next}=commissionTier(effective);
  byId("commission-count").textContent=String(confirmed);
  byId("commission-booked").textContent=String(booked);
  byId("commission-possible-amount").textContent=commissionMoney.format(commissionTier((booked*6000+units)/6000).amount);
  byId("commission-amount").textContent=commissionMoney.format(amount);
  byId("commission-next").textContent="Noch "+pointLabel(next*6000-completed*6000-units)+" bis "+commissionMoney.format(commissionTier(next).amount);
  const progress=byId("commission-progress");
  progress.max=next;
  progress.value=effective;
}
const privateFields=["commission-credit",
  "commission-name","commission-count","commission-booked","commission-possible-amount","commission-amount","commission-hours",
  "commission-rate","commission-next","commission-hours-status","commission-completed","commission-completion-rate",
];
function hideCommission() {
  byId("point-entries").replaceChildren();
  byId("point-total").textContent=byId("point-feedback").textContent="";
  byId("commission-metrics").hidden=true;
  byId("commission-profile").hidden=true;
  privateFields.forEach(id=>{byId(id).textContent="";});
  byId("commission-progress").value=0;
}
const adminPanel=byId("commission-admin");
const adminToggle=byId("commission-admin-toggle");
const adminForm=byId("commission-admin-form");
const adminStaff=byId("commission-admin-staff");
const adminPerson=byId("commission-admin-person");
const adminStatus=byId("commission-admin-status");
const adminOnly=()=>window.portalAdmin.token();
const personalSession=()=>localStorage.getItem(sessionKey);

const custom=byId("period-custom"),a=byId("period-a"),b=byId("period-b"),monthField=byId("commission-month");
let autoCycle=true;
function resetPeriod(){
  autoCycle=true;custom.checked=false;a.value=b.value="";
  loadCommissionDashboard();
}
function showCommission(result,admin,manual) {
  const row=result.rows[0];
  const fmt=value=>value.split("-").reverse().join(".");
  byId("commission-period").textContent=(manual?"Freie Vorschau":"Abrechnungszeitraum")+" · "+fmt(row.periodStart)+" – "+fmt(row.periodEnd);
  if(!manual){a.value=row.periodStart;b.value=row.periodEnd;}
  byId("commission-name").textContent=result.name;
  byId("commission-personal-hint").hidden=admin;
  renderCommission(result.rows[0]);
  renderPoints(result.rows[0],admin && !manual);
  byId("commission-profile").hidden=false;
  byId("commission-metrics").hidden=false;
}

async function loadCommissionDashboard() {
  const month=byId("commission-month").value;
  const revision=++commissionRevision;
  const status=byId("commission-status");
  const login=byId("inline-account");
  const admin=!adminPanel.hidden;
  const credential=admin ? adminOnly() : personalSession();
  const personId=adminPerson.value;
  hideCommission();
  const manual=admin && custom.checked;
  byId("period-options").hidden=!(admin && personId && credential);
  byId("period-link").href="mitarbeiter.html?provision="+encodeURIComponent(personId);
  byId("period-dates").hidden=!manual;
  monthField.disabled=manual;
  status.textContent="";
  login.hidden=admin || Boolean(credential);
  if (!await window.portalReady || revision!==commissionRevision) return;
  const current=()=>revision===commissionRevision && (admin ? adminOnly() : personalSession())===credential;
  if(!credential) {
    if(!admin)status.textContent="Melde dich an, um deine Provision zu sehen.";
    return;
  }
  if(admin && !personId) return;
  if(manual && (!a.value || !b.value || a.value>b.value)){status.textContent="Bitte gültigen Beginn und Endtag auswählen.";return;}
  if(!manual && !month) {status.textContent="Wähle einen Monat aus.";return;}
  status.textContent="Provision wird geladen …";
  try {
    const result=manual ? await window.commissionSettings(credential,personId,{action:"preview",begins:a.value,ends:b.value}) : admin
      ? await window.portalCommission.adminRequest("preview",{month,personId},credential)
      : await window.portalCommission.request("list",{month});
    if(!current())return;
    if(result.rows?.length!==1 || !result.name || result.rows[0].name!==result.name) {
      status.textContent="Die Provision konnte nicht geladen werden.";
      return;
    }
    const row=result.rows[0];
    if(!manual && autoCycle && row.currentMonth && month!==row.currentMonth){
      monthField.value=row.currentMonth;
      return loadCommissionDashboard();
    }
    if(row.outsidePeriod){status.textContent="Dieser Monat liegt außerhalb des eingestellten Provisionszeitraums.";return;}
    showCommission(result,admin,manual);
    status.textContent="";
  } catch(error) {
    if(!current())return;
    if(!admin && error.status===401) {
      login.hidden=false;
      status.textContent="Melde dich an, um deine Provision zu sehen.";
    } else status.textContent=error.message;
  }
}

async function loadAdminStaff() {
  const token=adminOnly();
  if(adminPanel.hidden || !token)return;
  adminForm.hidden=true;
  adminStatus.textContent="Mitarbeiter werden geladen …";
  try {
    const {staff}=await window.portalCommission.adminRequest("staff",{},token);
    if(adminPanel.hidden || token!==adminOnly())return;
    const person=adminPerson.value;
    adminPerson.replaceChildren(new Option("Mitarbeiter auswählen",""),
      ...[...staff].sort((a,b)=>a.name.localeCompare(b.name,"de")).map(item=>new Option(item.name,item.id)));
    if(staff.some(item=>item.id===person))adminPerson.value=person;
    adminStaff.hidden=!staff.length;
    adminStatus.textContent=staff.length ? "" : "Es sind keine aktiven Mitarbeiterkonten vorhanden.";
  } catch(error) {
    if(!adminPanel.hidden && token===adminOnly())adminStatus.textContent=error.message;
  }
}

function showAdminPanel(open) {
  adminPanel.hidden=!open;
  adminToggle.setAttribute("aria-expanded",String(open));
  adminToggle.textContent=open ? "Admin-Ansicht verlassen" : "Admin-Ansicht";
  adminForm.reset();
  adminForm.hidden=Boolean(adminOnly());
  adminStaff.hidden=true;
  adminPerson.replaceChildren(new Option("Mitarbeiter auswählen",""));
  adminStatus.textContent="";
  resetPeriod();
  if(open)loadAdminStaff();
}

adminToggle.onclick=()=>showAdminPanel(adminPanel.hidden);
adminPerson.onchange=resetPeriod;
custom.onchange=a.onchange=b.onchange=loadCommissionDashboard;
adminForm.onsubmit=async event=>{
  event.preventDefault();
  const submit=adminForm.querySelector("button");
  const password=adminForm.elements.password.value;
  adminForm.reset();
  submit.disabled=true;
  adminStatus.textContent="Admin-Anmeldung wird geprüft …";
  try {
    await window.portalAdmin.login(password);
    await loadAdminStaff();
  } catch(error) {
    if(!adminPanel.hidden)adminStatus.textContent=error.message;
  } finally {submit.disabled=false;}
};
window.addEventListener("portal-admin-session-ended",()=>{
  if(adminPanel.hidden)return;
  showAdminPanel(true);
  adminStatus.textContent="Die Admin-Anmeldung ist abgelaufen. Melde dich erneut an.";
});
byId("commission-month").value=dateFormatter.format(new Date()).slice(0,7);
monthField.onchange=()=>{autoCycle=false;loadCommissionDashboard();};
byId("commission-reload").onclick=loadCommissionDashboard;
window.addEventListener("focus",loadCommissionDashboard);
window.addEventListener("portal-signin",resetPeriod);
window.addEventListener("storage",event=>{if(event.key===sessionKey)loadCommissionDashboard();});
window.addEventListener("pageshow",event=>{if(event.persisted)loadCommissionDashboard();});
loadCommissionDashboard();
})();
