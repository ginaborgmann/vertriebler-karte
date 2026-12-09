"use strict";
(() => {
  const key="employee_portal_session";
  const api="https://gaoihgqhnoooljlfhxgw.supabase.co/functions/v1/";
  const pages=new Set(["index.html","vertrieblerkarte.html","route.html","kalender.html","pause.html","akademie.html","arbeitsplan.html","provision.html"]);
  const token=()=>localStorage.getItem(key) || "";
  const requested=new URLSearchParams(location.search).get("next");
  const next=pages.has(requested) ? requested : "index.html";
  const page=location.pathname.split("/").pop() || "index.html";
  async function post(name, body) {
    const response=await fetch(api+name,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const result=await response.json();
    if (!response.ok || result.error) {
      const error=new Error(result.error||"Anfrage fehlgeschlagen.");
      error.status=response.status;
      throw error;
    }
    return result;
  }
  function loginRedirect() {
    location.replace("anmelden.html?next="+encodeURIComponent(page));
  }
  async function check() {
    const current=token();
    if (!current) { loginRedirect();return false; }
    try {
      await post("portal-access",{action:"check",token:current});
      document.documentElement.dataset.portalReady="true";
      return true;
    } catch (error) {
      if (error.status===401) {
        if(token()===current)localStorage.removeItem(key);
        loginRedirect();
      } else {
        document.documentElement.dataset.portalError="true";
      }
      return false;
    }
  }
  window.portalPeople=async (action,fields={})=>{
    if (!await window.portalReady) return {error:{message:"Bitte melde dich erneut an."}};
    try { return await post("portal-access",{action,token:token(),...fields}); }
    catch(error) { if(error.status===401)loginRedirect();return {error}; }
  };
  window.portalCommission={
    async request(operation,fields={},adminToken="") {
      if(adminToken)return post("portal-access",{action:"commission",operation,token:adminToken,...fields});
      const result=await window.portalPeople("commission",{operation,...fields});
      if(result.error)throw result.error;
      return result;
    },
    adminLogin(password) {return post("pausemanager",{action:"admin_login",password});},
    adminLogout(token) {return post("pausemanager",{action:"logout",token});},
  };
  const form=document.getElementById("portal-login");
  if (form) {
    form.onsubmit=async event=>{
      event.preventDefault();
      const button=form.querySelector("button");
      const status=document.getElementById("login-status");
      button.disabled=true;
      status.textContent="Anmeldung wird geprüft …";
      try {
        const {token:session}=await post("pausemanager",{action:"login",...Object.fromEntries(new FormData(form))});
        localStorage.setItem(key,session);
        location.replace(next);
      } catch(error) {status.textContent=error.message||"Anmeldung fehlgeschlagen.";}
      finally {button.disabled=false;}
    };
    return;
  }
  window.portalReady=check();
  window.addEventListener("pageshow",event=>{
    if(!event.persisted)return;
    delete document.documentElement.dataset.portalReady;
    delete document.documentElement.dataset.portalError;
    window.portalReady=check();
  });
  window.addEventListener("storage",event=>{if(event.key===key&&!event.newValue)loginRedirect();});
  const logout=document.getElementById("portal-logout");
  if(logout)logout.onclick=async ()=>{
    logout.disabled=true;
    try {
      const current=token();
      if(current)await post("pausemanager",{action:"logout",token:current});
      if(token()===current)localStorage.removeItem(key);
      location.replace("anmelden.html");
    } catch(error) { document.getElementById("portal-logout-status").textContent=error.message; }
    finally {logout.disabled=false;}
  };
})();