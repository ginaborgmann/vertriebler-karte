"use strict";
(() => {
  const token=location.hash.slice(1);
  const form=document.getElementById("report-form");
  const status=document.getElementById("report-status");
  const again=document.getElementById("report-again");
  if(!/^[a-f0-9]{64}$/.test(token)){
    status.textContent="Dieser Meldelink ist unvollständig.";
    return;
  }
  let id=crypto.randomUUID();
  form.hidden=false;
  form.onsubmit=async event=>{
    event.preventDefault();
    const entry={id,...Object.fromEntries(new FormData(form))};
    const controls=[...form.elements];
    controls.forEach(control=>{control.disabled=true;});
    status.textContent="Meldung wird gesendet …";
    try {
      const response=await fetch("https://gaoihgqhnoooljlfhxgw.supabase.co/functions/v1/portal-access",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action:"feedback_submit",linkToken:token,entry}),
      });
      const result=await response.json();
      if(!response.ok || !result.submitted)throw Error(result.error||"Meldung konnte nicht gesendet werden.");
      form.reset();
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
    status.textContent="";
    form.elements.customer.focus();
  };
})();
