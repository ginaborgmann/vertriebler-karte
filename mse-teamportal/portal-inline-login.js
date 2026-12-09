"use strict";
(() => {
  const panel=document.getElementById("inline-account");
  const open=document.getElementById("inline-login-open");
  const form=document.getElementById("inline-login");
  const status=document.getElementById("inline-login-status");
  open.onclick=()=>{
    form.hidden=!form.hidden;
    open.setAttribute("aria-expanded",String(!form.hidden));
    if(!form.hidden)form.elements.name.focus();
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    const button=form.querySelector("[type=submit]");
    button.disabled=true;
    status.textContent="Anmeldung wird geprüft …";
    try {
      await window.portalSession.login(Object.fromEntries(new FormData(form)));
      form.reset();
      form.hidden=true;
      panel.hidden=true;
      open.setAttribute("aria-expanded","false");
      status.textContent="";
      window.dispatchEvent(new Event("portal-signin"));
    } catch(error) {
      status.textContent=error.message || "Anmeldung fehlgeschlagen.";
    } finally {button.disabled=false;}
  };
})();
