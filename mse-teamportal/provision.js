"use strict";
(() => {
const byId=id=>document.getElementById(id);
const dateFormatter=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Berlin"});
let commissionRevision = 0;
let commissionAdmin = "";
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
    const result=await window.portalCommission.request("list",{month},admin);
    if (revision!==commissionRevision) return;
    if (!admin && result.name && !byId("commission-name").value) byId("commission-name").value=result.name;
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
byId("commission-month").onchange=loadCommissionDashboard;
byId("commission-reload").onclick=loadCommissionDashboard;
byId("commission-profile").onsubmit=async event=>{
  event.preventDefault();
  const button=byId("commission-save-name");
  const status=byId("commission-name-status");
  button.disabled=true;
  status.textContent="Name wird gespeichert …";
  try {
    const profile=await window.portalCommission.request("profile",{name:byId("commission-name").value.trim()});
    byId("commission-name").value=profile.name;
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
    const auth=await window.portalCommission.adminLogin(form.elements.password.value);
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
  window.portalCommission.adminLogout(admin).catch(()=>{});
};

byId("commission-month").value=dateFormatter.format(new Date()).slice(0,7);
loadCommissionDashboard();
window.addEventListener("focus",loadCommissionDashboard);
})();
