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
  const {amount,next}=commissionTier(completed);
  byId("commission-count").textContent=String(confirmed);
  byId("commission-booked").textContent=String(booked);
  byId("commission-possible-amount").textContent=commissionMoney.format(commissionTier(booked).amount);
  byId("commission-amount").textContent=commissionMoney.format(amount);
  byId("commission-next").textContent="Noch "+(next-completed)+" stattgefundene Termine bis "+commissionMoney.format(commissionTier(next).amount);
  const progress=byId("commission-progress");
  progress.max=next;
  progress.value=completed;
}
const privateFields=[
  "commission-name","commission-count","commission-booked","commission-possible-amount","commission-amount","commission-hours",
  "commission-rate","commission-next","commission-hours-status","commission-completed","commission-completion-rate",
];
function hideCommission() {
  byId("commission-metrics").hidden=true;
  byId("commission-profile").hidden=true;
  privateFields.forEach(id=>{byId(id).textContent="";});
  byId("commission-progress").value=0;
}
async function loadCommissionDashboard() {
  const month=byId("commission-month").value;
  const revision=++commissionRevision;
  const status=byId("commission-status");
  hideCommission();
  if (!await window.portalReady || revision!==commissionRevision) return;
  const session=localStorage.getItem(sessionKey);
  const login=byId("inline-account");
  const signIn=()=>{
    login.hidden=false;
    status.textContent="Melde dich an, um deine Provision zu sehen.";
  };
  if (!session) {signIn();return;}
  login.hidden=true;
  if (!month) {status.textContent="Wähle einen Monat aus.";return;}
  status.textContent="Provision wird geladen …";
  try {
    const result=await window.portalCommission.request("list",{month});
    if (revision!==commissionRevision || localStorage.getItem(sessionKey)!==session) return;
    if (result.rows?.length!==1 || !result.name || result.rows[0].name!==result.name) {
      status.textContent="Deine Provision konnte nicht geladen werden.";
      return;
    }
    byId("commission-name").textContent=result.name;
    renderCommission(result.rows[0]);
    byId("commission-profile").hidden=false;
    byId("commission-metrics").hidden=false;
    status.textContent="";
  } catch(error) {
    if (revision!==commissionRevision || localStorage.getItem(sessionKey)!==session) return;
    if (error.status===401) signIn();
    else status.textContent=error.message;
  }
}
byId("commission-month").value=dateFormatter.format(new Date()).slice(0,7);
byId("commission-month").onchange=loadCommissionDashboard;
byId("commission-reload").onclick=loadCommissionDashboard;
window.addEventListener("focus",loadCommissionDashboard);
window.addEventListener("portal-signin",loadCommissionDashboard);
window.addEventListener("storage",event=>{if(event.key===sessionKey)loadCommissionDashboard();});
window.addEventListener("pageshow",event=>{if(event.persisted)loadCommissionDashboard();});
loadCommissionDashboard();
})();
