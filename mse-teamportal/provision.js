"use strict";
(() => {
const byId=id=>document.getElementById(id);
const dateFormatter=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Berlin"});
let commissionRevision = 0;
let commissionAdmin = window.portalAdmin.token();
const employeeSignedIn=()=>Boolean(localStorage.getItem("employee_portal_session"));
const personalView=()=>location.hash==="#persoenlich";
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
function renderCommissionRows(result,admin) {
  const own=result.rows[0];
  const metrics=byId("commission-metrics");
  const team=byId("commission-team");
  metrics.hidden=admin;
  team.hidden=!admin;
  if (admin) {
    byId("commission-rows").replaceChildren(...result.rows.map(({name,count,workedMinutes=0,missingActual=0})=>{
      const row=document.createElement("tr");
      const heading=document.createElement("th");
      heading.scope="row";
      heading.textContent=name;
      const total=document.createElement("td");
      total.textContent=String(count);
      const bonus=document.createElement("td");
      bonus.textContent=commissionMoney.format(commissionTier(count).amount);
      const hours=document.createElement("td");
      hours.textContent=decimal.format(workedMinutes/60)+(missingActual ? " · "+missingHours(missingActual) : "");
      const quota=document.createElement("td");
      quota.textContent=rate(count,workedMinutes)+(workedMinutes>0&&missingActual ? " (vorläufig)" : "");
      row.append(heading,total,bonus,hours,quota);
      return row;
    }));
    return;
  }
  const count=own?.count || 0;
  const minutes=own?.workedMinutes || 0;
  const incomplete=own?.missingActual || 0;
  byId("commission-hours").textContent=decimal.format(minutes/60);
  byId("commission-rate").textContent=rate(count,minutes);
  byId("commission-hours-status").textContent=incomplete ? missingHours(incomplete)+(minutes ? " Die Quote ist vorläufig." : "") :
    minutes ? "" : "Eine Quote erscheint, sobald Ist-Stunden im Arbeitsplan erfasst sind.";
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
  const admin=personalView() ? "" : commissionAdmin;
  const status=byId("commission-status");
  byId("commission-metrics").hidden=true;
  byId("commission-team").hidden=true;
  byId("commission-profile").hidden=true;
  if (personalView() && !employeeSignedIn()) {
    status.textContent="Melde dich mit deinem persönlichen Portal-Konto an, um deine Provision zu sehen.";
    return;
  }
  if (!month) {status.textContent="Wähle einen Monat aus.";return;}
  status.textContent="Provision wird geladen …";
  try {
    const result=await window.portalCommission.request("list",{month},admin);
    if (revision!==commissionRevision) return;
    if (!admin && result.name) {
      byId("commission-name").textContent=result.name;
      byId("commission-profile").hidden=false;
    }
    renderCommissionRows(result,Boolean(admin));
    status.textContent="";
  } catch(error) {
    if (revision!==commissionRevision) return;
    if (admin && error.status===401) {
      window.portalAdmin.clear(admin);
      commissionAdmin="";
      syncCommissionAdmin();
      if (localStorage.getItem("employee_portal_session")) return loadCommissionDashboard();
    }
    status.textContent=error.message;
  }
}
function syncCommissionAdmin() {
  byId("commission-admin-login").hidden=Boolean(commissionAdmin);
  byId("commission-admin-logout").hidden=!commissionAdmin;
  const personal=byId("commission-personal");
  const signIn=!employeeSignedIn();
  personal.href=signIn ? "anmelden.html?next=provision.html&view=personal" : "#persoenlich";
  personal.textContent=signIn ? "Als Terminierer anmelden" : "Meine Provision";
  personal.hidden=!commissionAdmin && !signIn || personalView() && !signIn;
  byId("commission-team-view").hidden=!commissionAdmin || !personalView();
  byId("commission-view").hidden=personal.hidden && byId("commission-team-view").hidden;
}
byId("commission-month").onchange=loadCommissionDashboard;
byId("commission-reload").onclick=loadCommissionDashboard;
byId("commission-admin-login").onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const status=byId("commission-admin-status");
  const button=form.querySelector("button");
  button.disabled=true;
  status.textContent="Admin-Zugang wird geprüft …";
  try {
    const auth=await window.portalCommission.adminLogin(form.elements.password.value);
    commissionAdmin=auth.token;
    if (personalView()) history.replaceState(null,"",location.pathname+location.search);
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
  window.portalCommission.adminLogout(admin).catch(()=>{});
};

byId("commission-month").value=dateFormatter.format(new Date()).slice(0,7);
syncCommissionAdmin();
window.portalReady.then(ready=>{if(ready)refreshCommissionView();});
function refreshCommissionView(){
  commissionAdmin=window.portalAdmin.token();
  syncCommissionAdmin();
  loadCommissionDashboard();
}
window.addEventListener("focus",refreshCommissionView);
window.addEventListener("hashchange",refreshCommissionView);
})();
