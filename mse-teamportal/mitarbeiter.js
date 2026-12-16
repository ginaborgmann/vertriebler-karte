"use strict";
(() => {
  const byId=id=>document.getElementById(id);
  const admin=window.portalAdmin;
  const login=byId("staff-login");
  const logout=byId("staff-logout");
  const status=byId("staff-status");
  const createDialog=byId("staff-create-dialog");
  const create=byId("staff-create");
  const editDialog=byId("staff-edit-dialog");
  const edit=byId("staff-edit");
  const linkDialog=byId("staff-link-dialog");
  const linkForm=byId("staff-link");
  const search=byId("staff-search");
  const editModes=[...editDialog.querySelectorAll("[data-mode]")];
  const editSubmit=byId("staff-edit-submit");
  let staff=[];
  let planners=[];
  let selectedPerson;
  let editMode="rename";

  function showAdmin(active) {
    byId("staff-signin").hidden=active;
    byId("staff-controls").hidden=!active;
    logout.hidden=!active;
    if (active) return;
    for (const dialog of [createDialog,editDialog,linkDialog]) if (dialog.open) dialog.close();
    staff=[];
    planners=[];
    search.value="";
    byId("staff-list").replaceChildren();
  }

  function showRoster() {
    const query=search.value.trim().toLocaleLowerCase("de");
    const matches=staff.filter(person=>person.name.toLocaleLowerCase("de").includes(query));
    const rows=matches.map(person=>{
      const row=document.createElement("li");
      const words=person.name.trim().split(/\s+/);
      const initials=words.length>1 ? words[0][0]+words.at(-1)[0] : words[0].slice(0,2);
      const avatar=Object.assign(document.createElement("span"),{
        className:"avatar",textContent:initials.toLocaleUpperCase("de"),
      });
      avatar.setAttribute("aria-hidden","true");
      const identity=document.createElement("div");
      identity.append(Object.assign(document.createElement("strong"),{className:"person-name",textContent:person.name}));
      if (words.length<2) identity.append(Object.assign(document.createElement("span"),{
        className:"person-hint",textContent:"Nachname fehlt",
      }));
      const manage=Object.assign(document.createElement("button"),{
        type:"button",className:"secondary",textContent:"Verwalten",
      });
      manage.setAttribute("aria-label",person.name+" verwalten");
      manage.onclick=()=>{
        selectedPerson=person;
        byId("staff-edit-title").textContent=person.name;
        showMode("rename");
        editDialog.showModal();
        edit.elements.name.focus();
      };
      row.append(avatar,identity,manage);
      return row;
    });
    byId("staff-count").textContent=String(staff.length);
    byId("staff-list").replaceChildren(...rows);
    const empty=byId("staff-empty");
    empty.hidden=rows.length>0;
    empty.textContent=query ? "Keine passenden Mitarbeiter gefunden." : "Es sind noch keine Mitarbeiterkonten angelegt.";
  }

  function renderStaff() {
    showRoster();
    const available=staff.filter(person=>!person.linked);
    byId("staff-link-panel").hidden=!available.length || !planners.length;
    linkForm.elements.plannerId.replaceChildren(new Option("Planungsprofil auswählen",""),
      ...planners.map(person=>new Option(person.name,person.id)));
    linkForm.elements.personId.replaceChildren(new Option("Mitarbeiterkonto auswählen",""),
      ...available.map(person=>new Option(person.name,person.id)));
  }

  async function loadStaff() {
    const token=admin.token();
    const result=await admin.workforce("list");
    if (token!==admin.token()) return;
    staff=result.staff;
    planners=result.planners;
    renderStaff();
    showAdmin(true);
    const target=new URLSearchParams(location.search).get("provision");
    const match=staff.find(p=>p.id===target);
    if(match){
      history.replaceState(null,"",location.pathname);
      selectedPerson=match;
      byId("staff-edit-title").textContent=match.name;
      showMode("commission");
      editDialog.showModal();
    }
  }

  async function run(control,feedback,task) {
    const dialog=control.closest("dialog");
    const controls=dialog ? [...dialog.querySelectorAll("button,input,select")].filter(element=>!element.disabled) : [control];
    controls.forEach(element=>{element.disabled=true;});
    if (dialog) dialog.setAttribute("aria-busy","true");
    feedback.textContent="Wird verarbeitet …";
    try {feedback.textContent=await task();}
    catch(error) {
      if (!admin.token() && dialog) {
        showAdmin(false);
        status.textContent=error.message;
      } else {
        feedback.textContent=error.message;
        if (dialog) feedback.focus();
      }
    } finally {
      if (dialog) dialog.removeAttribute("aria-busy");
      controls.forEach(element=>{element.disabled=false;});
    }
  }

  async function refreshAfterChange(message) {
    try {await loadStaff();}
    catch(error) {
      if (!admin.token()) showAdmin(false);
      return message+" Die Liste konnte gerade nicht aktualisiert werden. "+error.message;
    }
    return message;
  }

  const config=byId("period-config"),day=byId("period-day"),from=byId("period-from"),to=byId("period-to");
  let generation=0, settings=null;
  function example(){
    to.min=from.value||"1900-01-01";
    const output=byId("period-example");
    output.textContent="";
    if(!day.validity.valid || !from.validity.valid || !to.validity.valid)return;
    const date=from.value||new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Berlin"}).format(new Date());
    const [y,m]=date.split("-").map(Number);
    const iso=t=>new Date(t).toISOString().slice(0,10);
    const start=i=>Math.min(Date.UTC(y,i,Number(day.value)),Date.UTC(y,i+1,0));
    const i=iso(start(m-1))>date?m-2:m-1;
    const a=from.value||iso(start(i)), b=iso(start(i+1)-86400000);
    const fmt=v=>v.split("-").reverse().join(".");
    output.textContent=to.value && to.value<a?"Ende der Anrechnung am "+fmt(to.value):
      (from.value?"Erster Zeitraum":"Aktueller Zeitraum")+" · "+fmt(a)+" – "+fmt(to.value && to.value<b?to.value:b);
  }
  from.oninput=()=>{if(from.value)day.value=Number(from.value.slice(-2));example();};
  day.oninput=to.oninput=example;
  function showMode(mode) {
    editMode=mode;
    const rename=mode==="rename";
    const reset=mode==="reset_password";
    editModes.forEach(button=>button.setAttribute("aria-pressed",String(button.dataset.mode===mode)));
    edit.reset();
    edit.elements.name.value=selectedPerson.name;
    edit.elements.name.disabled=!rename;
    edit.elements.name.required=rename;
    edit.elements.password.disabled=!reset;
    edit.elements.password.required=reset;
    byId("staff-edit-name").hidden=!rename;
    byId("staff-edit-password").hidden=!reset;
    const hint=byId("staff-edit-hint");
    hint.hidden=rename;
    hint.textContent=reset ? "Das neue Passwort gilt für alle Portalbereiche. Das Konto wird auf allen Geräten abgemeldet." :
      "Der Portalzugang wird gesperrt. Vorhandene Schichten, Termine und Provisionsbuchungen bleiben erhalten.";
    editSubmit.classList.toggle("danger",mode==="delete");
    editSubmit.textContent=rename ? "Name speichern" : reset ? "Neues Passwort speichern" : "Konto endgültig sperren";
    const feedback=byId("staff-edit-status");
    feedback.textContent="";
    const request=++generation;
    settings=null;
    config.hidden=config.disabled=mode!=="commission";
    editSubmit.disabled=mode==="commission";
    if(mode!=="commission")return;
    hint.hidden=true;
    editSubmit.textContent="Zeitraum speichern";
    config.disabled=true;
    byId("period-example").textContent="";
    feedback.textContent="Einstellungen werden geladen …";
    window.commissionSettings(admin.token(),selectedPerson.id,{action:"get"}).then(data=>{
      if(request!==generation)return;
      settings=data;
      day.value=data.day;from.value=data.begins||"";to.value=data.ends||"";
      config.disabled=editSubmit.disabled=false;
      feedback.textContent="";
      example();
    }).catch(error=>{if(request===generation)feedback.textContent=error.message;});
  }

  for (const dialog of [createDialog,editDialog,linkDialog]) {
    dialog.querySelectorAll("[data-close]").forEach(button=>{button.onclick=()=>dialog.close();});
    dialog.addEventListener("cancel",event=>{if(dialog.hasAttribute("aria-busy"))event.preventDefault();});
    dialog.querySelector(".feedback").tabIndex=-1;
    dialog.addEventListener("close",()=>dialog.querySelector("form").reset());
  }

  login.onsubmit=event=>{
    event.preventDefault();
    run(login.querySelector("button"),status,async()=>{
      await admin.login(login.elements.password.value);
      login.reset();
      await loadStaff();
      byId("staff-roster-title").focus();
      return "";
    });
  };
  logout.onclick=()=>run(logout,status,async()=>{
    showAdmin(false);
    await admin.logout();
    login.elements.password.focus();
    return "Admin abgemeldet.";
  });
  search.oninput=showRoster;

  byId("staff-create-open").onclick=()=>{
    byId("staff-create-status").textContent="";
    createDialog.showModal();
    create.elements.name.focus();
  };
  create.onsubmit=event=>{
    event.preventDefault();
    const values=Object.fromEntries(new FormData(create));
    run(create.querySelector(".primary"),byId("staff-create-status"),async()=>{
      const {name}=await admin.workforce("create",values);
      createDialog.close();
      status.textContent=await refreshAfterChange("Zugang für „"+name+"“ angelegt.");
      return "";
    });
  };

  editModes.forEach(button=>{button.onclick=()=>showMode(button.dataset.mode);});
  edit.onsubmit=event=>{
    event.preventDefault();
    const {id,name}=selectedPerson;
    const mode=editMode;
    const values={personId:id,...Object.fromEntries(new FormData(edit))};
    const feedback=byId("staff-edit-status");
    run(editSubmit,feedback,async()=>{
      if(mode==="commission"){
        if(!settings)throw Error("Bitte die Einstellungen erneut öffnen.");
        const saved=await window.commissionSettings(admin.token(),id,{action:"save",day:Number(day.value),begins:from.value,ends:to.value,revision:settings.revision});
        editDialog.close();
        status.textContent="Provision für "+name+" gespeichert. Monatlicher Beginn am "+saved.day+".";
        return "";
      }
      const result=await admin.workforce(mode,values);
      if (mode==="reset_password") {
        edit.elements.password.value="";
        return "Neues Passwort gespeichert. Die bisherigen Sitzungen sind abgemeldet.";
      }
      editDialog.close();
      const message=mode==="delete" ? "Das Konto von „"+name+"“ wurde gelöscht." : "„"+result.name+"“ gespeichert.";
      status.textContent=await refreshAfterChange(message);
      byId("staff-roster-title").focus();
      return "";
    });
  };

  byId("staff-link-open").onclick=()=>{
    byId("staff-link-status").textContent="";
    linkDialog.showModal();
    linkForm.elements.plannerId.focus();
  };
  linkForm.onsubmit=event=>{
    event.preventDefault();
    const values=Object.fromEntries(new FormData(linkForm));
    run(linkForm.querySelector(".primary"),byId("staff-link-status"),async()=>{
      const {count}=await admin.workforce("link",values);
      linkDialog.close();
      status.textContent=await refreshAfterChange(count===1 ? "Eine Schicht wurde zugeordnet." : count+" Schichten wurden zugeordnet.");
      return "";
    });
  };
  window.addEventListener("portal-admin-session-ended",()=>{
    showAdmin(false);
    linkForm.elements.plannerId.replaceChildren();
    linkForm.elements.personId.replaceChildren();
  });
  window.addEventListener("pageshow",event=>{if(event.persisted && !admin.token())showAdmin(false);});
  if (admin.token()) run(login.querySelector("button"),status,async()=>{
    await loadStaff();
    return "";
  });
})();
