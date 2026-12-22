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
  const staffLogin=()=>window.portalSession.token() || window.portalSession.team();
  const search=byId("appointments-search");
  const allMonths=byId("appointments-all-months");
  const statusFilter=byId("appointments-filter-status");
  const leadFilter=byId("appointments-filter-lead");
  let searchTimer;
  const api=(operation,entry,admin=asAdmin)=>window.portalAppointments(operation,entry,admin,appointmentAdminToken);
  const stages=["Offen","Bestätigt","Stattgefunden","Abgesagt","Verschoben","Nicht erschienen","Technisch nicht möglich"];
  let appointmentAdminToken="";
  let asAdmin=false;
  let revision=0;
  let offset=0;
  let draftId="";
  let result;
  let trackerRevision=0;
  let trackerData=null;
  let settingsVersion="";
  let savingVisibility=false;
  const periods=["day","week","month","year"];
  const berlinDate=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Berlin"});
  const monthNow=berlinDate.format(new Date()).slice(0,7);
  const percent=new Intl.NumberFormat("de-DE",{style:"percent",maximumFractionDigits:1});
  const date=value=>value?.split("-").reverse().join(".") || "—";
  const setStatus=message=>{status.textContent=message;};
  const sheets=window.portalAppointmentSheet;
  month.value=monthNow;
  function showScope() {
    const active=Boolean(asAdmin ? appointmentAdminToken : staffLogin());
    byId("appointments-add").hidden=!active;
    byId("appointments-add").disabled=!result;
    const teamView=staffLogin() && staffLogin()===window.portalSession.team();
    byId("appointments-scope").textContent=asAdmin ? "Admin-Ansicht · Termine verwalten" :
      teamView ? "Teamansicht" : "Meine vereinbarten Termine";
    adminToggle.textContent=asAdmin ? "Admin-Ansicht verlassen" : "Admin-Ansicht";
    inline.hidden=asAdmin || Boolean(active && !teamView);
    workspace.hidden=!active;
    return active;
  }
  async function load() {
    const current=++revision;
    clearEditors();
    resetTimes();
    const owner=asAdmin ? appointmentAdminToken : staffLogin();
    const scope=asAdmin;
    byId("appointments-rows").replaceChildren();
    byId("appointments-tracker").hidden=true;
    for(const key of ["staff","adviser","source"])byId("tracker-"+key+"-rows").replaceChildren();
    byId("tracker-settings-people").replaceChildren();
    byId("tracker-settings").hidden=true;
    trackerData=null;
    settingsVersion="";
    trackerRevision++;
    byId("appointments-pages").hidden=true;
    workspace.hidden=true;
    result=null;
    if(!await window.portalReady || current!==revision)return;
    if(!showScope()){setStatus("");return;}
    refreshTracker();
    sheets.flush(scope,appointmentAdminToken);
    month.disabled=allMonths.checked;
    if(!allMonths.checked && !month.value){setStatus("Wähle einen Buchungsmonat.");return;}
    setStatus("Termine werden geladen …");
    try {
      const data=await api("list",{month:allMonths.checked ? "" : month.value+"-01",offset,
        search:search.value.trim(),status:statusFilter.value,lead:leadFilter.value},scope);
      if(current!==revision || (scope ? appointmentAdminToken : staffLogin())!==owner)return;
      if(data.admin!==scope)throw Error("Die Ansicht konnte nicht eindeutig geladen werden.");
      if(offset>0 && data.total>0 && data.rows.length===0){
        offset=Math.max(0,offset-100);
        return load();
      }
      result=data;
      prepareTimes();
      byId("audit-open").hidden=!asAdmin;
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
      setStatus(count ? "" : "Keine Termine für diese Auswahl gefunden.");
    } catch(error) {
      if(current!==revision)return;
      if(error.status===401){
        if(scope && appointmentAdminToken===owner)appointmentAdminToken="";
        else if(staffLogin()===owner){
          localStorage.removeItem(window.portalSession.team()===owner ? window.portalSession.sessionKey : "employee_portal_session");
          if(staffLogin())return load();
          location.replace("anmelden.html?next=terminliste.html");
          return;
        }
        asAdmin=false;
        showScope();
      }
      setStatus(error.message);
    }
  }
  function schedulerBadge(name) {
    if(!name)return document.createTextNode("—");
    const key=name.trim().toLocaleLowerCase("de");
    const accents=["mint","rose","blue","violet","copper"];
    const index=[...key].reduce((sum,letter)=>sum+letter.codePointAt(0),0)%accents.length;
    const accent=/^fares\b/.test(key) ? "mint" : /^fatma\b/.test(key) ? "rose" : accents[index];
    const label=Object.assign(document.createElement("span"),{className:"appointment-person",textContent:name});
    label.dataset.accent=accent;
    return label;
  }
  function adviserBadge(name) {
    const key=name?.trim().toLocaleLowerCase("de").normalize("NFC").replace(/\s+/g," ");
    if(!key)return document.createTextNode("—");
    let hash=2166136261;
    for(const letter of key)hash=Math.imul(hash ^ letter.codePointAt(0),16777619);
    const hue=(hash>>>0)/4294967296*360;
    const label=Object.assign(document.createElement("span"),{
      className:"appointment-person appointment-adviser",textContent:name.trim(),
    });
    label.style.setProperty("--adviser-hue",String(hue));
    return label;
  }
  function buildRow(entry) {
    const row=document.createElement("tr");
    const today=berlinDate.format(new Date());
    row.classList.toggle("appointment-today-row",entry.appointment_day===today);
    const values=[entry.scheduler,entry.adviser,entry.customer,entry.postal,entry.email,entry.phone,entry.lead_source,
      date(entry.booked_day),date(entry.appointment_day),entry.appointment_time.slice(0,5)];
    values.forEach((value,index)=>{
      const cell=document.createElement("td");
      if(index===0)cell.append(schedulerBadge(value));
      else if(index===1)cell.append(adviserBadge(value));
      else if(index===5 && window.matchMedia("(max-width: 54rem)").matches && /^\+?[\d\s().\/-]+$/.test(value||"") && value.replace(/\D/g,"").length>=7){
        const phone=document.createElement("a");
        phone.className="mobile-call";
        phone.href="tel:"+value.replace(/[^\d+]/g,"");
        phone.textContent=value;
        cell.append(phone);
      }else cell.textContent=value || "—";
      if(index===7 && entry.booked_day===today || index===8 && entry.appointment_day===today){
        const todayBadge=Object.assign(document.createElement("span"),{className:"appointment-today",textContent:"Heute"});
        cell.append(todayBadge);
      }
      row.append(cell);
    });
    const noteCell=document.createElement("td");
    if(entry.note){
      const details=Object.assign(document.createElement("details"),{className:"appointment-note"});
      const summary=Object.assign(document.createElement("summary"),{textContent:"Notiz anzeigen"});
      const content=Object.assign(document.createElement("p"),{textContent:entry.note});
      details.append(summary,content);
      noteCell.append(details);
    }else if(result.shared)noteCell.textContent="—";
    if(asAdmin || !result.shared){
      const edit=Object.assign(document.createElement("button"),{type:"button",className:"secondary entry-action",textContent:entry.note?"Notiz ändern":"+ Notiz"});
      edit.onclick=()=>editEntry(entry,entry.status);
      noteCell.append(edit);
    }
    row.append(noteCell);
    const state=document.createElement("td");
    const canEdit=asAdmin;
    if(entry.duplicate && asAdmin){
      row.classList.add("appointment-duplicate-row");
      state.append(Object.assign(document.createElement("span"),{className:"appointment-duplicate",textContent:"Dublette"}));
    }
    if(canEdit){
      const select=Object.assign(document.createElement("select"),{className:"appointment-status"});
      select.setAttribute("aria-label","Status für "+entry.customer);
      select.replaceChildren(...stages.map(stage=>{
        const option=new Option(stage,stage);
        option.dataset.status=stage;
        return option;
      }));
      select.value=entry.status;
      select.dataset.status=entry.status;
      select.onchange=()=>changeStatus(entry,select);
      state.append(select);
    }else{
      const badge=Object.assign(document.createElement("span"),{className:"appointment-status",textContent:entry.status});
      badge.dataset.status=entry.status;
      state.append(badge);
      if(!result.shared){
        const cancelled=entry.status==="Abgesagt";
        const change=Object.assign(document.createElement("button"),{type:"button",className:"secondary entry-action",textContent:cancelled?"Wieder öffnen":"Absagen"});
        change.onclick=()=>editEntry(entry,cancelled?"Offen":"Abgesagt");
        state.append(change);
      }
    }
    if(asAdmin){
      const what=entry.duplicate ? "Dublette" : "Termin";
      const remove=Object.assign(document.createElement("button"),{
        type:"button",className:"secondary appointment-delete",textContent:what+" löschen",
      });
      remove.setAttribute("aria-label",what+" für "+entry.customer+" löschen");
      remove.onclick=()=>archiveAppointment(entry,remove);
      state.append(remove);
    }
    if(entry.confirmed_at)state.append(Object.assign(document.createElement("small"),{textContent:"E-Mail versendet"}));
    row.append(state);
    return row;
  }

  function renderGroup(key,items) {
    const outcome=byId("tracker-"+key+"-outcome").value;
    byId("tracker-"+key+"-hint").hidden=outcome!=="missed";
    const count=(item,period)=>Number(item.stats[period]?.[outcome] ?? 0);
    const sorted=[...items].sort((a,b)=>count(b,"day")-count(a,"day") || a.name.localeCompare(b.name,"de"));
    byId("tracker-"+key+"-rows").replaceChildren(...sorted.map(item=>{
      const row=document.createElement("tr");
      const name=document.createElement("th");
      name.scope="row";
      name.append(key==="source" ? item.name : key==="staff" ? schedulerBadge(item.name) : adviserBadge(item.name));
      row.append(name);
      for(const period of periods)row.append(Object.assign(document.createElement("td"),{textContent:String(count(item,period))}));
      return row;
    }));
    byId("tracker-"+key+"-empty").hidden=sorted.length>0;
  }
  function renderVisibility(people,scope) {
    const settings=byId("tracker-settings");
    const options=byId("tracker-settings-people");
    settings.hidden=!scope || !people.length;
    const version=JSON.stringify(people);
    if(version===settingsVersion || savingVisibility)return;
    settingsVersion=version;
    options.replaceChildren(...people.map(person=>{
      const label=document.createElement("label");
      const input=Object.assign(document.createElement("input"),{type:"checkbox",checked:person.visible});
      input.onchange=async()=>{
        const visible=input.checked;
        const feedback=byId("tracker-settings-status");
        const controls=[...options.querySelectorAll("input")];
        controls.forEach(control=>{control.disabled=true;});
        savingVisibility=true;
        try {
          await api("tracker_visibility",{id:person.id,visible},true);
          feedback.textContent=person.name+" wird im Tracker "+(visible ? "angezeigt." : "ausgeblendet.");
        } catch(error) {
          input.checked=!visible;
          feedback.textContent=error.message;
        } finally {
          savingVisibility=false;
          controls.forEach(control=>{control.disabled=false;});
          refreshTracker();
        }
      };
      label.append(input,person.name);
      return label;
    }));
  }
  async function refreshTracker() {
    const scope=asAdmin;
    const owner=scope ? appointmentAdminToken : staffLogin();
    if(!owner)return;
    const current=++trackerRevision;
    try {
      const data=await api("tracker_report",{},scope);
      if(current!==trackerRevision || scope!==asAdmin || owner!==(scope ? appointmentAdminToken : staffLogin()))return;
      const sources=new Map((data.sources||[]).map(item=>[item.name,item]));
      for(const option of byId("appointments-filter-lead").options){
        if(option.value && !sources.has(option.value))sources.set(option.value,{name:option.value,stats:{}});
      }
      data.sources=[...sources.values()];
      trackerData=data;
      const dateLabel=byId("tracker-date");
      dateLabel.dateTime=data.day;
      dateLabel.textContent=date(data.day);
      for(const field of periods)byId("tracker-"+field).textContent=data.totals[field]?.all ?? 0;
      byId("tracker-year-card").hidden=!data.showYear;
      renderGroup("staff",data.staff);
      renderGroup("adviser",data.advisers);
      renderGroup("source",data.sources);
      renderVisibility(data.settings,scope);
      byId("appointments-tracker").hidden=false;
    } catch(error) {
      if(current===trackerRevision && [401,403].includes(error.status))byId("appointments-tracker").hidden=true;
    }
  }
  for(const [key,property] of [["staff","staff"],["adviser","advisers"],["source","sources"]]){
    byId("tracker-"+key+"-outcome").onchange=()=>{
      if(trackerData)renderGroup(key,trackerData[property]);
    };
  }

  async function archiveAppointment(entry,button) {
    const what=entry.duplicate ? "Dublette" : "Termin";
    const when=date(entry.appointment_day)+" um "+entry.appointment_time.slice(0,5)+" Uhr";
    if(!window.confirm(what+" für "+entry.customer+" am "+when+" aus der Terminliste entfernen?"))return;
    button.disabled=true;
    try{
      await api(entry.duplicate ? "archive_duplicate" : "archive",{id:entry.id,revision:entry.revision},true);
      await load();
      setStatus(what+" aus der Terminliste entfernt.");
    } catch(error){
      setStatus(error.message);
    } finally {
      button.disabled=false;
    }
  }

  async function changeStatus(entry,select) {
    const next=select.value;
    const scope=asAdmin;
    select.dataset.status=next;
    select.disabled=true;
    setStatus("Status wird gespeichert …");
    try {
      await api("status",{id:entry.id,status:next,revision:entry.revision},scope);
    } catch(error) {
      select.value=entry.status;
      select.dataset.status=entry.status;
      setStatus(error.message);
      select.disabled=false;
      return;
    }
    sheets.flush(scope,appointmentAdminToken);
    await load();
    setStatus("Status gespeichert.");
  }

  byId("appointments-add").onclick=()=>{
    if(!result)return;
    form.reset();
    draftId=crypto.randomUUID().replaceAll("-","");
    const chooseOwner=asAdmin || result.shared;
    byId("appointments-owner").hidden=!chooseOwner;
    form.elements.employeeId.disabled=!chooseOwner;
    form.elements.employeeId.required=chooseOwner;
    form.elements.employeeId.replaceChildren(new Option("Mitarbeiter auswählen",""),
      ...result.staff.map(person=>new Option(person.name,person.id)));
    if(result.shared)form.elements.employeeId.value=window.portalSession.scheduler();
    byId("appointments-form-status").textContent="";
    dialog.showModal();
  };
  byId("appointments-cancel").onclick=()=>dialog.close();
  form.onsubmit=async event=>{
    event.preventDefault();
    const scope=asAdmin;
    const feedback=byId("appointments-form-status");
    if (!form.elements.phone.reportValidity()) return;
    const values=Object.fromEntries(new FormData(form));
    const controls=[...form.elements].filter(element=>!element.disabled);
    controls.forEach(element=>{element.disabled=true;});
    feedback.textContent="Termin wird gespeichert …";
    try {
      await api("save",{...values,id:draftId,source:"manual"},scope);
      dialog.close();
      sheets.flush(scope,appointmentAdminToken);
      month.value=monthNow;
      offset=0;
      await load();
      setStatus("Termin gespeichert.");
    } catch(error) {feedback.textContent=error.message;}
    finally {controls.forEach(element=>{element.disabled=false;});}
  };
  dialog.addEventListener("cancel",event=>{
    if(form.querySelector("[type=submit]").disabled)event.preventDefault();
  });
  const switchScope=admin=>{
    if(!admin && appointmentAdminToken){
      const ended=appointmentAdminToken;
      appointmentAdminToken="";
      window.portalAdmin.logout(ended).catch(()=>{});
    }
    asAdmin=admin;
    if(!admin && dialog.open)dialog.close();
    byId("tracker-staff").open=false;
    byId("tracker-adviser").open=false;
    byId("tracker-source").open=false;
    byId("tracker-settings").open=false;
    byId("tracker-settings-status").textContent="";
    offset=0;
    adminForm.hidden=true;
    load();
  };
  adminToggle.onclick=()=>{
    if(asAdmin){switchScope(false);return;}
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
      appointmentAdminToken=await window.portalAdmin.appointmentLogin(adminForm.elements.password.value);
      adminForm.reset();
      feedback.textContent="";
      switchScope(true);
    } catch(error){feedback.textContent=error.message;}
    finally{button.disabled=false;}
  };
  byId("appointments-reload").onclick=load;
  const changeFilter=()=>{clearTimeout(searchTimer);offset=0;load();};
  for(const field of [month,allMonths,statusFilter,leadFilter])field.onchange=changeFilter;
  search.oninput=()=>{
    clearTimeout(searchTimer);
    searchTimer=setTimeout(changeFilter,320);
  };
  byId("appointments-previous").onclick=()=>{offset=Math.max(0,offset-100);load();};
  byId("appointments-next").onclick=()=>{offset+=100;load();};
  window.addEventListener("portal-signin",()=>switchScope(false));
  window.addEventListener("portal-admin-session-ended",()=>{if(asAdmin)switchScope(false);});
  window.addEventListener("storage",event=>{if(["employee_portal_session",window.portalSession.sessionKey].includes(event.key))load();});
  window.addEventListener("pagehide",()=>{
    clearEditors();
    if(!asAdmin)return;
    const ended=appointmentAdminToken;
    appointmentAdminToken="";
    asAdmin=false;
    workspace.hidden=true;
    if(dialog.open)dialog.close();
    window.portalAdmin.logout(ended).catch(()=>{});
  });
  window.addEventListener("pageshow",event=>{if(event.persisted)load();});
  const refreshVisible=()=>{
    if(document.hidden)return;
    refreshTracker();
    sheets.flush(asAdmin,appointmentAdminToken);
  };
  window.addEventListener("focus",refreshVisible);
  setInterval(refreshVisible,45000);
  const dt=byId("dt-form"), fields=dt.elements, dtMonth=byId("dt-month");
  const feedback=byId("dt-feedback"), list=byId("dt-list"), summary=byId("dt-load");
  let dtRead=0;
  function selectTime(active){
    byId("dt-panel").hidden=!active;
    byId("appointment-content").hidden=active;
    byId("appointments-add").hidden=status.hidden=active;
    byId("dt-back").setAttribute("aria-pressed",String(!active));
    byId("dt-open").setAttribute("aria-pressed",String(active));
    if(active)readTimes();
  }
  function resetTimes(){
    dtRead++;
    selectTime(false);
    byId('appointments-add').hidden=true;
    byId("dt-open").disabled=true;
    dt.reset();
    fields.employee.replaceChildren();
    fields.day.value=berlinDate.format(new Date());
    dtMonth.value=fields.day.value.slice(0,7);
    list.replaceChildren();
    byId("dt-totals").replaceChildren();
    feedback.textContent=summary.textContent=byId("dt-duration").textContent="";
    dt.querySelector("button").disabled=false;
  }
  function prepareTimes(){
    const choose=asAdmin||result.shared;
    byId("dt-person").hidden=fields.employee.disabled=!choose;
    if(choose)fields.employee.replaceChildren(new Option("Name auswählen",""),
      ...result.staff.map(p=>new Option(p.name,p.id)));
    byId("dt-history").hidden=Boolean(result.shared);
    byId("dt-hint").hidden=!result.shared;
    byId("dt-title").textContent=asAdmin?"Ausfallzeiten im Team":"Meine Ausfallzeiten";
    byId("dt-open").disabled=false;
  }
  const minutes=value=>Number(value.slice(0,2))*60+Number(value.slice(3,5));
  const duration=n=>Math.floor(n/60)+" Std. "+String(n%60).padStart(2,"0")+" Min.";
  dt.oninput=()=>{
    const diff=minutes(fields.ends.value)-minutes(fields.starts.value);
    byId("dt-duration").textContent=fields.starts.value && fields.ends.value ?
      diff>0 ? duration(diff) : "Das Ende muss nach dem Beginn liegen." : "";
    feedback.textContent="";
  };
  async function timeRequest(period,entry=null){
    const res=await fetch(window.SUPABASE_URL+"/rest/v1/rpc/portal_downtime_v1",{
      method:"POST",headers:{apikey:window.SUPABASE_PUBLISHABLE_KEY,"Content-Type":"application/json"},
      body:JSON.stringify({portal_token:asAdmin?appointmentAdminToken:staffLogin(),month_start:period+"-01",entry})
    });
    const data=await res.json();
    if(!res.ok)throw Error(data.code==="P0001"?data.message:"Ausfallzeiten sind gerade nicht erreichbar.");
    return data;
  }
  const dtError=err=>err instanceof TypeError || err instanceof SyntaxError ?
    "Verbindung fehlgeschlagen. Bitte erneut versuchen." : err.message;
  // One unit is 1/100 of a minute at one appointment per hour.
  const creditText=units=>(units/6000).toLocaleString("de-DE",{maximumFractionDigits:4});
  function reviewTime(row,line,span,key){
    const block=document.createElement("div");
    block.className="dt-review";
    line.append(block);
    if(row.rate!=null){
      block.textContent="✓ Genehmigt · "+row.rate.toLocaleString("de-DE")+" Termine/Stunde · +"+creditText(row.units)+" Terminpunkte";
      return;
    }
    block.textContent=row.removedAt?"Wieder offen · Terminpunkte vom Admin gelöscht am "+new Date(row.removedAt).toLocaleString("de-DE",{timeZone:"Europe/Berlin"}):"Offen";
    if(!asAdmin)return;
    const label=document.createElement("label"), input=document.createElement("input");
    label.textContent="Termine pro Stunde ";
    input.inputMode="decimal";
    input.placeholder="z. B. 1,5";
    input.maxLength=9;
    label.append(input);
    const preview=document.createElement("output"), button=document.createElement("button");
    button.type="button";
    button.disabled=true;
    button.textContent="Genehmigen";
    block.append(label,preview,button);
    const rate=()=>input.value.trim().replace(",",".");
    input.oninput=()=>{
      button.disabled=!/^\d{1,6}(\.\d{1,2})?$/.test(rate());
      preview.textContent=button.disabled?"Satz mit bis zu zwei Nachkommastellen eingeben":"Gutschrift +"+creditText(span*Math.round(Number(rate())*100));
    };
    button.onclick=async()=>{
      if(key!==dtRead || !asAdmin || button.disabled)return;
      if(!confirm(row.name+" · "+date(row.day)+" · "+row.starts+" – "+row.ends+" Uhr\n"+preview.textContent+" für die Provision verbindlich genehmigen?"))return;
      input.disabled=button.disabled=true;
      try{
        const answer=await timeRequest(dtMonth.value,{action:"approve",id:row.id,rate:rate(),version:row.version});
        if(key!==dtRead)return;
        if(!answer.saved)throw Error("Bitte aktualisieren und die Genehmigung prüfen.");
        feedback.textContent="Ausfallzeit genehmigt. Die Gutschrift ist in der Provision berücksichtigt.";
        readTimes();
      }catch(error){
        if(key!==dtRead)return;
        preview.textContent=dtError(error);
        input.disabled=button.disabled=false;
      }
    };
  }
  function showTotals(rows){
    const people=new Map();
    for(const row of rows){
      const person=people.get(row.employee) || {name:row.name,count:0,open:0,time:0,approved:0,units:0};
      const span=minutes(row.ends)-minutes(row.starts);
      person.count++;
      person.time+=span;
      if(row.rate==null)person.open++;
      else {person.approved+=span;person.units+=row.units;}
      people.set(row.employee,person);
    }
    const grid=byId("dt-totals");
    for(const p of [...people.values()].sort((a,b)=>a.name.localeCompare(b.name,"de"))){
      const card=document.createElement("div");
      for(const value of [p.name,p.count+" × · "+duration(p.time),p.open+" offen · "+duration(p.approved)+" genehmigt","Gutschrift +"+creditText(p.units)+" Terminpunkte"]){
        const part=document.createElement("div");
        part.textContent=value;
        card.append(part);
      }
      grid.append(card);
    }
  }
  async function readTimes(){
    const key=++dtRead;
    list.replaceChildren();
    byId("dt-totals").replaceChildren();
    if(!result || result.shared)return;
    if(!/^\d{4}-\d{2}$/.test(dtMonth.value)){summary.textContent="Bitte Monat auswählen.";return;}
    summary.textContent="Ausfallzeiten werden geladen …";
    try{
      const data=await timeRequest(dtMonth.value);
      if(key!==dtRead)return;
      showTotals(data.rows);
      let total=0;
      for(const row of data.rows){
        const span=minutes(row.ends)-minutes(row.starts);
        total+=span;
        const line=document.createElement("article");
        for(const value of [date(row.day),row.name,row.starts+" – "+row.ends,duration(span),row.activity]){
          const part=document.createElement("span");
          part.textContent=value;
          line.append(part);
        }
        reviewTime(row,line,span,key);
        list.append(line);
      }
      summary.textContent=data.rows.length?data.rows.length+" × · Gesamtdauer "+duration(total):"In diesem Monat gibt es noch keine Einträge.";
    }catch(error){if(key===dtRead)summary.textContent=dtError(error);}
  }
  dt.onsubmit=async event=>{
    event.preventDefault();
    const button=dt.querySelector("button");
    if(button.disabled || !result)return;
    const entry=Object.fromEntries(new FormData(dt));
    entry.activity=entry.activity.trim();
    if(!entry.activity || entry.ends<=entry.starts){
      feedback.textContent=!entry.activity?"Bitte beschreibe deine Tätigkeit.":"Das Ende muss nach dem Beginn liegen.";
      return;
    }
    const current=revision;
    entry.id=crypto.randomUUID();
    button.disabled=true;
    feedback.textContent="Wird gespeichert …";
    try{
      const data=await timeRequest(entry.day.slice(0,7),entry);
      if(current!==revision)return;
      if(!data.saved)throw Error("Speichern fehlgeschlagen.");
      feedback.textContent="Gespeichert · "+date(entry.day)+" · "+entry.starts+" – "+entry.ends+" Uhr";
      fields.starts.value=fields.ends.value=fields.activity.value=byId("dt-duration").textContent="";
      dtMonth.value=entry.day.slice(0,7);
      readTimes();
    }catch(error){if(current===revision)feedback.textContent=dtError(error);}
    finally{if(current===revision)button.disabled=false;}
  };
  byId("dt-back").onclick=()=>selectTime(false);
  byId("dt-open").onclick=()=>selectTime(true);
  dtMonth.onchange=byId("dt-refresh").onclick=readTimes;
  const editBox=byId("edit-entry"),audit=byId("audit-view"),items=byId("audit-items");
  const stageField=byId("edit-stage"),noteField=byId("edit-text"),editSave=byId("edit-save");
  let editing=null,historyCursor=null,auditVersion=0;
  function clearEditors(){
    auditVersion++;
    items.replaceChildren();
    byId("audit-open").hidden=true;
    if(audit.open)audit.close();
    if(editBox.open)editBox.close();
    editing=null;
    noteField.value=byId("edit-customer").textContent="";
  }
  function editEntry(entry,stage){
    if(!result || (!asAdmin && result.shared))return;
    editing=entry;
    byId("edit-customer").textContent=entry.customer+" · "+date(entry.appointment_day)+" · "+entry.appointment_time.slice(0,5)+" Uhr";
    byId("edit-message").textContent="";
    const choices=asAdmin?stages:[entry.status,entry.status==="Abgesagt"?"Offen":"Abgesagt"];
    stageField.replaceChildren(...choices.map(value=>new Option(value,value)));
    stageField.value=stage;
    noteField.value=entry.note||"";
    editSave.disabled=false;
    editBox.showModal();
    noteField.focus();
  }
  byId("edit-close").onclick=()=>editBox.close();
  byId("edit-details").onsubmit=async event=>{
    event.preventDefault();
    if(!editing || editSave.disabled)return;
    const entry=editing, version=revision,scope=asAdmin;
    const note=noteField.value, next=stageField.value;
    if(note===(entry.note||"") && next===entry.status){editBox.close();return;}
    editSave.disabled=true;
    byId("edit-message").textContent="Wird gespeichert …";
    try{
      await api("status",{id:entry.id,revision:entry.revision,status:next,note},scope);
      if(version!==revision)return;
      sheets.flush(scope,appointmentAdminToken);
      await load();
    }catch(error){
      if(version!==revision || editing!==entry)return;
      byId("edit-message").textContent=error.message;
      editSave.disabled=false;
    }
  };
  const timeLabel=new Intl.DateTimeFormat("de-DE",{dateStyle:"medium",timeStyle:"medium",timeZone:"Europe/Berlin"});
  function logCard(log){
    const card=document.createElement("article");
    const add=(tag,value)=>card.append(Object.assign(document.createElement(tag),{textContent:value}));
    add("strong",log.actor+" · "+timeLabel.format(new Date(log.changed_at)));
    add("p",log.customer+" · "+date(log.appointment_day)+" · "+log.appointment_time.slice(0,5)+" Uhr · Terminiert von "+log.scheduler);
    const c=log.changes;
    if(c.created)add("div","Termin angelegt · "+c.created);
    if(c.status)add("div","Status · "+c.status.join(" → "));
    if(c.confirmed)add("div","Terminbestätigung versendet");
    if(c.archived!=null)add("div",c.archived?"Termin gelöscht":"Termin wiederhergestellt");
    for(const [key,title] of [["note","Notiz"],["email","E-Mail-Adresse"]]){
      if(!c[key])continue;
      const details=document.createElement("details");
      details.append(Object.assign(document.createElement("summary"),{textContent:title+" geändert"}));
      c[key].forEach((value,i)=>details.append(Object.assign(document.createElement("p"),{textContent:(i?"Nachher · ":"Vorher · ")+(value||"Leer")})));
      card.append(details);
    }
    return card;
  }
  async function historyPage(){
    if(!asAdmin || !audit.open)return;
    const version=++auditVersion,more=byId("audit-more"),msg=byId("audit-message");
    more.hidden=true;
    msg.textContent="Historie wird geladen …";
    try{
      const data=await api("list",{view:"history",month:"",offset:0,before:historyCursor},true);
      if(version!==auditVersion || !asAdmin || !audit.open)return;
      const page=data.rows.slice(0,50);
      items.append(...page.map(logCard));
      msg.textContent=items.childElementCount?"":"Noch keine Änderungen erfasst.";
      more.hidden=data.rows.length<=50;
      if(page.length)historyCursor=page[page.length-1].seq;
    }catch(error){if(version===auditVersion)msg.textContent=error.message;}
  }
  byId("audit-open").onclick=()=>{
    if(!asAdmin)return;
    items.replaceChildren();
    historyCursor=null;
    audit.showModal();
    audit.scrollTop=0;
    historyPage();
  };
  byId("audit-more").onclick=historyPage;
  byId("audit-close").onclick=()=>audit.close();
  audit.onclose=()=>{auditVersion++;items.replaceChildren();};
  load();
})();
