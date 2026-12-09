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
      byId("feedback-list-title").textContent=(view.value==="open" ? "Offene Meldungen" : "Ohne Zuordnung")+" ("+result.total+")";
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
    const row=node("li","","feedback-row");
    const text=node("div","");
    text.append(node("strong",report.customer+" · "+report.reason),
      node("small",[report.adviser,report.postal,date(report.appointment_day)].filter(Boolean).join(" · ")));
    row.append(text,button("Prüfen",()=>openReport(report)));
    return row;
  }
  function renderLink(link) {
    const row=node("li","","feedback-row");
    row.append(node("span",link.adviser),button("Link deaktivieren",async()=>{
      if(!window.confirm("Meldelink für „"+link.adviser+"“ deaktivieren?"))return;
      try{await get("revoke_link",{id:link.id});await load();status.textContent="Meldelink deaktiviert.";}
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
    dialog.showModal();
    loadMatches("");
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
  const linkForm=byId("feedback-link-form");
  linkForm.onsubmit=async event=>{
    event.preventDefault();
    const submit=event.submitter;
    submit.disabled=true;
    try {
      const result=await get("create_link",{adviser:linkForm.elements.adviser.value});
      const url=new URL("terminmeldung.html",location.href);
      url.hash=result.linkToken;
      byId("feedback-link").value=url.href;
      byId("feedback-generated").hidden=false;
      linkForm.reset();
      await load();
      status.textContent="Meldelink erstellt. Kopiere ihn, um ihn an den Vertriebler weiterzugeben.";
    } catch(error){status.textContent=error.message;}
    finally{submit.disabled=false;}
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
