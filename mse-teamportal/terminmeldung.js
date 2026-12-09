"use strict";
(() => {
  const byId=id=>document.getElementById(id);
  const token=location.hash.slice(1);
  const form=byId("report-form");
  const status=byId("report-status");
  const again=byId("report-again");
  if(!/^[a-f0-9]{64}$/.test(token)){
    status.textContent="Dieser Meldelink ist unvollständig.";
    return;
  }
  const steps=[...form.querySelectorAll("[data-step]")];
  const next=byId("report-next"),back=byId("report-back"),preview=byId("report-preview");
  let step=0;
  let id=crypto.randomUUID();
  let objectUrl="";
  function showStep(index,focus=true){
    step=index;
    steps.forEach((section,i)=>{section.hidden=i!==index;});
    byId("funnel-indicator").textContent="Schritt "+(index+1)+" von "+steps.length;
    form.querySelector("progress").value=index+1;
    next.textContent=index===steps.length-1 ? "Meldung abschicken" : "Weiter";
    back.hidden=index===0;
    status.textContent="";
    if(focus)steps[index].querySelector("h2").focus();
  }
  function validation(index) {
    for(const input of steps[index].querySelectorAll("input,select,textarea")){
      if(!input.checkValidity())return input;
    }
    return null;
  }
  function syncNote(){
    const required=form.elements.reason.value==="Sonstiges";
    form.elements.note.required=required;
    byId("report-note-label").textContent=required ? "Pflichtfeld" : "optional";
  }
  form.elements.reason.onchange=syncNote;
  function showScreenshot(){
    const file=form.elements.screenshot.files[0];
    const valid=!file || (file.size<=5*1024*1024 && /\.(png|jpe?g|webp)$/i.test(file.name));
    form.elements.screenshot.setCustomValidity(valid ? "" : "Wähle ein Bild als PNG, JPG oder WebP mit höchstens 5 MB.");
    if(objectUrl)URL.revokeObjectURL(objectUrl);
    objectUrl=file && valid ? URL.createObjectURL(file) : "";
    preview.hidden=!objectUrl;
    if(objectUrl)preview.src=objectUrl;else preview.removeAttribute("src");
  }
  form.elements.screenshot.onchange=showScreenshot;
  back.onclick=()=>showStep(step-1);
  form.onsubmit=async event=>{
    event.preventDefault();
    syncNote();
    const invalid=validation(step);
    if(invalid){invalid.reportValidity();return;}
    if(step<steps.length-1){showStep(step+1);return;}
    const issue=steps.map((_,index)=>validation(index)).findIndex(Boolean);
    if(issue>=0){showStep(issue);validation(issue)?.reportValidity();return;}
    const payload=new FormData(form);
    payload.set("linkToken",token);
    payload.set("id",id);
    const controls=[...form.elements];
    controls.forEach(control=>{control.disabled=true;});
    status.textContent="Meldung wird gesendet …";
    try {
      const response=await fetch("https://gaoihgqhnoooljlfhxgw.supabase.co/functions/v1/terminmeldung",{method:"POST",body:payload});
      const result=await response.json();
      if(!response.ok || !result.submitted)throw Error(result.error||"Meldung konnte nicht gesendet werden.");
      form.reset();
      showScreenshot();
      form.hidden=true;
      again.hidden=false;
      status.textContent="Danke. Deine Meldung ist in Olgas Postfach eingegangen.";
      again.focus();
    } catch(error){status.textContent=error.message;}
    finally{controls.forEach(control=>{control.disabled=false;});}
  };
  again.onclick=()=>{
    id=crypto.randomUUID();
    again.hidden=true;
    form.hidden=false;
    syncNote();
    showStep(0);
  };
  form.hidden=false;
  showStep(0,false);
})();
