"use strict";
(() => {
  const byId=id=>document.getElementById(id);
  const status=byId("feedback-status");
  const inbox=byId("feedback-inbox");
  const adminPanel=byId("feedback-admin");
  const adminForm=byId("feedback-admin-form");
  const dialog=byId("feedback-review");
  const review=byId("feedback-review-form");
  const search=byId("feedback-search-form");
  const reviewStatus=byId("feedback-review-status");
  const stageSet=["Abgesagt","Nicht erschienen","Verschoben"];
  let preferAdmin=Boolean(window.portalAdmin.token());
  let current;
  let suggestions=[];
  let offset=0;
  const view=byId("feedback-view");
  let busy=false;
  let version=0;
  let suggestionsVersion=0;
  const get=(operation,entry={})=>window.portalFeedback(operation,entry,preferAdmin);
  const date=value=>value ? value.split("T")[0].split("-").reverse().join(".") : "";
  const receivedDate=new Intl.DateTimeFormat("de-DE",{dateStyle:"short",timeStyle:"short",timeZone:"Europe/Berlin"});
  const node=(tag,text,className="")=>Object.assign(document.createElement(tag),{textContent:text,className});
  const button=(label,handler)=>Object.assign(node("button",label,"secondary"),{type:"button",onclick:handler});

  async function load() {
    const currentVersion=++version;
    inbox.hidden=true;
    if(!await window.portalReady || currentVersion!==version)return;
    const token=preferAdmin ? window.portalAdmin.token() : window.portalSession.token();
    if(!token){
      byId("inline-account").hidden=false;
      status.textContent="Für das Postfach ist Olgas Anmeldung oder ein Admin-Zugang nötig.";
      return;
    }
    try {
      const access=await get("access");
      if(currentVersion!==version)return;
      if(!access.canReview){
        byId("inline-account").hidden=false;
        status.textContent="Dieses Konto hat keinen Zugriff auf das Postfach.";
        return;
      }
      const result=await get("list",{offset,view:view.value});
      if(currentVersion!==version)return;
      byId("inline-account").hidden=true;
      adminPanel.hidden=result.admin;
      byId("feedback-links").hidden=!result.admin;
      byId("feedback-list-title").textContent=({open:"Offene Meldungen",unmatched:"Ohne Zuordnung",reviewed:"Bearbeitete Meldungen"}[view.value])+" ("+result.total+")";
      byId("feedback-reports").replaceChildren(...result.reports.map(renderReport));
      byId("feedback-link-list").replaceChildren(...result.links.map(renderLink));
      byId("feedback-pagination").hidden=result.total<=40;
      byId("feedback-prev").disabled=offset===0;
      byId("feedback-next").disabled=offset+40>=result.total;
      inbox.hidden=false;
      status.textContent=result.total ? "" : "In dieser Ansicht gibt es gerade keine Meldungen.";
    } catch(error) {
      if(currentVersion!==version)return;
      if(error.status===401){
        if(preferAdmin)window.portalAdmin.clear(token);
        preferAdmin=false;
        byId("inline-account").hidden=false;
      }
      status.textContent=error.message;
    }
  }
  function renderReport(report) {
    const row=node("tr","");
    const received=receivedDate.format(new Date(report.received_at));
    const customer=node("td","");
    customer.append(node("strong",report.customer));
    const details=[report.postal,date(report.appointment_day)].filter(Boolean).join(" · ");
    if(details)customer.append(node("small",details));
    const reason=node("td",report.reason);
    if(report.hasScreenshot)reason.append(node("small","Screenshot angehängt"));
    const action=node("td","");
    if(report.appointment_id)action.append(node("strong",report.outcome),button("Ansehen",()=>openReport(report)));
    else action.append(button(report.reviewed_at ? "Erneut prüfen" : "Prüfen",()=>openReport(report)));
    row.append(node("td",received),node("td",report.adviser),customer,reason,action);
    return row;
  }
  function renderLink(link) {
    const row=node("li","","feedback-row");
    row.append(node("span",link.adviser));
    if(link.shareCode)row.append(button("Link anzeigen",()=>setShareLink(link.shareCode)));
    row.append(button("Link deaktivieren",async()=>{
      if(!window.confirm("Meldelink für „"+link.adviser+"“ deaktivieren?"))return;
      try{await get("revoke_link",{id:link.id});if(link.generic)byId("feedback-generated").hidden=true;await load();status.textContent="Meldelink deaktiviert.";}
      catch(error){status.textContent=error.message;}
    }));
    return row;
  }

  function openReport(report) {
    current=report;
    search.elements.search.value=report.customer;
    review.elements.status.value=stageSet.includes(report.reason) ? report.reason : "Abgesagt";
    byId("feedback-review-summary").textContent=[report.customer,report.adviser,report.reason,report.postal,date(report.appointment_day)].filter(Boolean).join(" · ");
    const note=byId("feedback-review-note");
    note.textContent=report.note;
    note.hidden=!report.note;
    byId("feedback-attachment").hidden=!report.hasScreenshot;
    resetScreenshot();
    const reviewed=Boolean(report.appointment_id);
    search.hidden=reviewed;
    review.hidden=reviewed;
    dialog.showModal();
    if(!reviewed)loadMatches("");
  }
  async function loadMatches(query) {
    const request=++suggestionsVersion;
    const reportId=current.id;
    const container=byId("feedback-matches");
    suggestions=[];
    container.replaceChildren();
    byId("feedback-approve").disabled=true;
    reviewStatus.textContent="Passende Termine werden gesucht …";
    try {
      const data=await get("suggest",{id:reportId,search:query});
      if(request!==suggestionsVersion || current?.id!==reportId || !dialog.open)return;
      suggestions=data.matches;
      const matches=suggestions.map(item=>{
        const label=node("label","","feedback-match");
        const choose=Object.assign(document.createElement("input"),{type:"radio",name:"appointment",value:item.id});
        choose.onchange=()=>{byId("feedback-approve").disabled=false;};
        const text=node("span","");
        text.append(node("strong",item.customer),node("small",[item.adviser,item.postal,date(item.appointment_day),item.appointment_time.slice(0,5),item.status].join(" · ")));
        label.append(choose,text);
        return label;
      });
      container.replaceChildren(...matches);
      reviewStatus.textContent=matches.length ? "Wähle den Termin, dessen Ergebnis du übernehmen möchtest." :
        "Kein passender Termin gefunden. Du kannst erneut suchen oder die Meldung ohne Zuordnung ablegen.";
    } catch(error){if(request===suggestionsVersion)reviewStatus.textContent=error.message;}
  }
  search.onsubmit=event=>{event.preventDefault();loadMatches(search.elements.search.value.trim());};
  function resetScreenshot() {
    const image=byId("feedback-image");
    image.hidden=true;
    image.removeAttribute("src");
    byId("feedback-image-status").textContent="";
  }
  byId("feedback-show-image").onclick=async event=>{
    const trigger=event.currentTarget;
    const id=current?.id;
    const message=byId("feedback-image-status");
    trigger.disabled=true;
    message.textContent="Screenshot wird geladen …";
    try {
      const {url}=await get("attachment",{id});
      if(!dialog.open || current?.id!==id)return;
      const image=byId("feedback-image");
      image.onload=()=>{message.textContent="";};
      image.onerror=()=>{message.textContent="Screenshot konnte nicht geladen werden. Versuche es erneut.";image.hidden=true;};
      image.src=url;
      image.hidden=false;
    } catch(error){if(dialog.open && current?.id===id)message.textContent=error.message;}
    finally{trigger.disabled=false;}
  };
  dialog.addEventListener("close",resetScreenshot);
  byId("feedback-close").onclick=()=>dialog.close();
  dialog.addEventListener("cancel",event=>{if(busy)event.preventDefault();});
  async function resolve(item) {
    if(busy)return;
    busy=true;
    const controls=[...dialog.querySelectorAll("button,input,select")].filter(control=>!control.disabled);
    controls.forEach(control=>{control.disabled=true;});
    reviewStatus.textContent="Meldung wird gespeichert …";
    try {
      await get("review",{id:current.id,appointmentId:item?.id ?? null,
        revision:item?.revision,status:item ? review.elements.status.value : null});
      dialog.close();
      await load();
      status.textContent=item ? "Das Terminergebnis steht jetzt in der Terminliste." : "Die Meldung wurde ohne Zuordnung abgelegt.";
    } catch(error){reviewStatus.textContent=error.message;}
    finally{busy=false;controls.forEach(control=>{control.disabled=false;});}
  }
  review.onsubmit=event=>{
    event.preventDefault();
    const id=new FormData(review).get("appointment");
    const item=suggestions.find(match=>match.id===id);
    if(item)resolve(item);
  };
  byId("feedback-unmatched").onclick=()=>{
    if(window.confirm("Meldung ohne Änderung in der Terminliste ablegen?"))resolve(null);
  };
  adminForm.onsubmit=async event=>{
    event.preventDefault();
    const save=adminForm.querySelector("button");
    save.disabled=true;
    try {
      await window.portalAdmin.login(adminForm.elements.password.value);
      preferAdmin=true;
      adminForm.reset();
      await load();
    } catch(error){status.textContent=error.message;}
    finally{save.disabled=false;}
  };
  function setShareLink(token) {
    const url=new URL("https://terminmeldungen.github.io/");
    url.hash=token;
    byId("feedback-link").value=url.href;
    byId("feedback-generated").hidden=false;
  }
  byId("feedback-create-link").onclick=async event=>{
    const trigger=event.currentTarget;
    trigger.disabled=true;
    try {
      const result=await get("create_link",{generic:true});
      setShareLink(result.linkToken);
      await load();
      status.textContent="Der gemeinsame Meldelink ist bereit zum Kopieren.";
    } catch(error){status.textContent=error.message;}
    finally{trigger.disabled=false;}
  };
  byId("feedback-copy").onclick=async()=>{
    const field=byId("feedback-link");
    try{await navigator.clipboard.writeText(field.value);status.textContent="Meldelink kopiert.";}
    catch{field.select();status.textContent="Der Link ist zum Kopieren markiert.";}
  };
  byId("feedback-reload").onclick=load;
  view.onchange=()=>{offset=0;load();};
  byId("feedback-prev").onclick=()=>{offset=Math.max(0,offset-40);load();};
  byId("feedback-next").onclick=()=>{offset+=40;load();};
  window.addEventListener("portal-signin",()=>{preferAdmin=false;offset=0;load();});
  load();
})();
