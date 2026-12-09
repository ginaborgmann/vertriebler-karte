"use strict";
(() => {
  const byId=id=>document.getElementById(id);
  const inline=byId("inline-account");
  const adminForm=byId("appointments-admin");
  const adminToggle=byId("appointments-admin-toggle");
  const workspace=byId("appointments-workspace");
  const month=byId("appointments-month");
  const status=byId("appointments-status");
  const dialog=byId("appointments-dialog");
  const form=byId("appointments-form");
  const staffLogin=()=>window.portalSession.token();
  const api=(operation,entry,admin=asAdmin)=>window.portalAppointments(operation,entry,admin);
  const stages=["Offen","Bestätigt","Stattgefunden","Abgesagt","Verschoben","Nicht erschienen"];
  let asAdmin=Boolean(window.portalAdmin.token() && !staffLogin());
  let revision=0;
  let offset=0;
  let draftId="";
  let result;
  const monthNow=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Berlin"}).format(new Date()).slice(0,7);
  const percent=new Intl.NumberFormat("de-DE",{style:"percent",maximumFractionDigits:1});
  const date=value=>value?.split("-").reverse().join(".") || "—";
  const setStatus=message=>{status.textContent=message;};
  const sheets=window.portalAppointmentSheet;
  month.value=monthNow;
  function showScope() {
    const active=Boolean(asAdmin ? window.portalAdmin.token() : staffLogin());
    byId("appointments-add").hidden=!active;
    byId("appointments-add").disabled=!result;
    byId("appointments-scope").textContent=asAdmin ? "Teamansicht · Ergebnisse prüfen" : "Meine vereinbarten Termine";
    adminToggle.textContent=asAdmin ? "Meine Termine" : window.portalAdmin.token() ? "Teamansicht" : "Admin-Ansicht";
    inline.hidden=active;
    workspace.hidden=!active;
    return active;
  }
  async function load() {
    const current=++revision;
    const owner=asAdmin ? window.portalAdmin.token() : staffLogin();
    const scope=asAdmin;
    byId("appointments-rows").replaceChildren();
    byId("appointments-pages").hidden=true;
    workspace.hidden=true;
    result=null;
    if(!await window.portalReady || current!==revision)return;
    if(!showScope()){setStatus("");return;}
    if(!month.value){setStatus("Wähle einen Buchungsmonat.");return;}
    setStatus("Termine werden geladen …");
    try {
      const data=await api("list",{month:month.value+"-01",offset},scope);
      if(current!==revision || (scope ? window.portalAdmin.token() : staffLogin())!==owner)return;
      if(data.admin!==scope)throw Error("Die Ansicht konnte nicht eindeutig geladen werden.");
      result=data;
      byId("appointments-add").disabled=false;
      const count=Number(data.total);
      byId("appointments-total").textContent=String(count);
      byId("appointments-completed").textContent=String(data.completed);
      byId("appointments-open").textContent=String(data.open);
      byId("appointments-rate").textContent=count ? percent.format(data.completed/count) : "—";
      byId("appointments-rows").replaceChildren(...data.rows.map(buildRow));
      byId("appointments-pages").hidden=count<=100;
      byId("appointments-page").textContent=(offset+1)+"–"+Math.min(offset+100,count)+" von "+count;
      byId("appointments-previous").disabled=offset===0;
      byId("appointments-next").disabled=offset+100>=count;
      setStatus(count ? "" : "In diesem Buchungsmonat sind noch keine Termine eingetragen.");
    } catch(error) {
      if(current!==revision)return;
      if(error.status===401){
        if(scope)window.portalAdmin.clear(owner);
        else if(staffLogin()===owner)localStorage.removeItem("employee_portal_session");
        asAdmin=false;
        showScope();
      }
      setStatus(error.message);
    }
  }
  function buildRow(entry) {
    const row=document.createElement("tr");
    for(const text of [entry.scheduler,entry.adviser,entry.customer,entry.postal,entry.email,entry.phone,entry.lead_source,
      date(entry.booked_day),date(entry.appointment_day),entry.appointment_time.slice(0,5),entry.note]){
      const cell=document.createElement("td");
      cell.textContent=text || "—";
      row.append(cell);
    }
    const state=document.createElement("td");
    if(asAdmin){
      const select=document.createElement("select");
      select.setAttribute("aria-label","Status für "+entry.customer);
      select.replaceChildren(...stages.map(stage=>new Option(stage,stage)));
      select.value=entry.status;
      select.onchange=()=>changeStatus(entry,select);
      state.append(select);
    }else{
      const badge=Object.assign(document.createElement("span"),{className:"appointment-status",textContent:entry.status});
      badge.dataset.status=entry.status;
      state.append(badge);
    }
    if(entry.confirmed_at)state.append(Object.assign(document.createElement("small"),{textContent:"E-Mail versendet"}));
    const sync=document.createElement("td");
    if(entry.sheet_revision>=entry.revision)sync.textContent="Synchronisiert";
    else {
      const button=Object.assign(document.createElement("button"),{type:"button",className:"secondary",textContent:"Übertragen"});
      button.onclick=()=>syncRow(entry,button);
      sync.append(button);
    }
    row.append(state,sync);
    return row;
  }

  async function syncRow(entry,button) {
    const scope=asAdmin;
    button.disabled=true;
    try {
      if(!sheets.accessFor(scope))await sheets.authorize(scope);
      await sheets.sync(await api("get",{id:entry.id},scope),scope);
      await load();
      setStatus("Termin in der November-Tabelle aktualisiert.");
    } catch(error) {setStatus(error.message);}
    finally {button.disabled=false;}
  }
  async function changeStatus(entry,select) {
    const next=select.value;
    select.disabled=true;
    setStatus("Status wird gespeichert …");
    let updated;
    try {
      updated=await api("status",{id:entry.id,status:next,revision:entry.revision},true);
    } catch(error) {
      select.value=entry.status;
      setStatus(error.message);
      select.disabled=false;
      return;
    }
    let message="Status gespeichert.";
    if(sheets.accessFor(true)){
      try {await sheets.sync(updated,true);}
      catch(error){message+=" Google-Tabelle noch offen. "+error.message;}
    } else message+=" Der Tabellenabgleich ist noch offen.";
    await load();
    setStatus(message);
  }

  byId("appointments-add").onclick=()=>{
    if(!result)return;
    form.reset();
    draftId=crypto.randomUUID().replaceAll("-","");
    byId("appointments-owner").hidden=!asAdmin;
    form.elements.employeeId.disabled=!asAdmin;
    form.elements.employeeId.required=asAdmin;
    form.elements.employeeId.replaceChildren(new Option("Mitarbeiter auswählen",""),
      ...result.staff.map(person=>new Option(person.name,person.id)));
    byId("appointments-form-status").textContent="";
    dialog.showModal();
  };
  byId("appointments-cancel").onclick=()=>dialog.close();
  form.onsubmit=async event=>{
    event.preventDefault();
    const scope=asAdmin;
    const feedback=byId("appointments-form-status");
    const values=Object.fromEntries(new FormData(form));
    const controls=[...form.elements].filter(element=>!element.disabled);
    controls.forEach(element=>{element.disabled=true;});
    feedback.textContent="Termin wird gespeichert …";
    try {
      await api("save",{...values,id:draftId,source:"manual"},scope);
      dialog.close();
      let message="Termin gespeichert.";
      if(sheets.accessFor(scope)){
        try {await sheets.sync(await api("get",{id:draftId},scope),scope);}
        catch(error){message+=" Google-Tabelle noch offen. "+error.message;}
      }else message+=" Der Tabellenabgleich ist noch offen.";
      month.value=monthNow;
      offset=0;
      await load();
      setStatus(message);
    } catch(error) {feedback.textContent=error.message;}
    finally {controls.forEach(element=>{element.disabled=false;});}
  };
  dialog.addEventListener("cancel",event=>{
    if(form.querySelector("[type=submit]").disabled)event.preventDefault();
  });
  const switchScope=admin=>{
    asAdmin=admin;
    offset=0;
    adminForm.hidden=true;
    load();
  };
  adminToggle.onclick=()=>{
    if(asAdmin){switchScope(false);return;}
    if(window.portalAdmin.token()){switchScope(true);return;}
    adminForm.hidden=!adminForm.hidden;
    if(!adminForm.hidden)adminForm.elements.password.focus();
  };
  adminForm.onsubmit=async event=>{
    event.preventDefault();
    const button=adminForm.querySelector("button");
    button.disabled=true;
    const feedback=byId("appointments-admin-status");
    feedback.textContent="Admin-Zugang wird geprüft …";
    try {
      await window.portalAdmin.login(adminForm.elements.password.value);
      adminForm.reset();
      feedback.textContent="";
      switchScope(true);
    } catch(error){feedback.textContent=error.message;}
    finally{button.disabled=false;}
  };
  byId("appointments-sheet").onclick=async event=>{
    const button=event.currentTarget;
    button.disabled=true;
    try {
      await sheets.authorize(asAdmin);
      setStatus("Google-Tabelle verbunden. Offene Zeilen können über „Übertragen“ abgeglichen werden.");
    } catch(error){setStatus(error.message);}
    finally{button.disabled=false;}
  };
  byId("appointments-reload").onclick=load;
  month.onchange=()=>{offset=0;load();};
  byId("appointments-previous").onclick=()=>{offset=Math.max(0,offset-100);load();};
  byId("appointments-next").onclick=()=>{offset+=100;load();};
  window.addEventListener("portal-signin",()=>switchScope(false));
  window.addEventListener("storage",event=>{if(event.key==="employee_portal_session")load();});
  window.addEventListener("pageshow",event=>{if(event.persisted)load();});
  load();
})();
