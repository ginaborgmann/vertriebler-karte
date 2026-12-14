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
  byId("commission-credit").textContent="Genehmigte Ausfallzeiten · +"+fmt(credited)+" Termine auf beide Provisionsstufen. Für die tatsächliche Provision zählen "+fmt(effective)+" Termine.";
  const {amount,next}=commissionTier(effective);
  byId("commission-count").textContent=String(confirmed);
  byId("commission-booked").textContent=String(booked);
  byId("commission-possible-amount").textContent=commissionMoney.format(commissionTier((booked*6000+units)/6000).amount);
  byId("commission-amount").textContent=commissionMoney.format(amount);
  byId("commission-next").textContent="Noch "+fmt(next-effective)+" Termine bis "+commissionMoney.format(commissionTier(next).amount);
  const progress=byId("commission-progress");
  progress.max=next;
  progress.value=effective;
}
const privateFields=["commission-credit",
  "commission-name","commission-count","commission-booked","commission-possible-amount","commission-amount","commission-hours",
  "commission-rate","commission-next","commission-hours-status","commission-completed","commission-completion-rate",
];
function hideCommission() {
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

function showCommission(result,admin) {
  byId("commission-name").textContent=result.name;
  byId("commission-personal-hint").hidden=admin;
  renderCommission(result.rows[0]);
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
  status.textContent="";
  login.hidden=admin || Boolean(credential);
  if (!await window.portalReady || revision!==commissionRevision) return;
  const current=()=>revision===commissionRevision && (admin ? adminOnly() : personalSession())===credential;
  if(!credential) {
    if(!admin)status.textContent="Melde dich an, um deine Provision zu sehen.";
    return;
  }
  if(admin && !personId) return;
  if(!month) {status.textContent="Wähle einen Monat aus.";return;}
  status.textContent="Provision wird geladen …";
  try {
    const result=admin
      ? await window.portalCommission.adminRequest("preview",{month,personId},credential)
      : await window.portalCommission.request("list",{month});
    if(!current())return;
    if(result.rows?.length!==1 || !result.name || result.rows[0].name!==result.name) {
      status.textContent="Die Provision konnte nicht geladen werden.";
      return;
    }
    showCommission(result,admin);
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
  loadCommissionDashboard();
  if(open)loadAdminStaff();
}

adminToggle.onclick=()=>showAdminPanel(adminPanel.hidden);
adminPerson.onchange=loadCommissionDashboard;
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
byId("commission-month").onchange=loadCommissionDashboard;
byId("commission-reload").onclick=loadCommissionDashboard;
window.addEventListener("focus",loadCommissionDashboard);
window.addEventListener("portal-signin",loadCommissionDashboard);
window.addEventListener("storage",event=>{if(event.key===sessionKey)loadCommissionDashboard();});
window.addEventListener("pageshow",event=>{if(event.persisted)loadCommissionDashboard();});
loadCommissionDashboard();
})();
