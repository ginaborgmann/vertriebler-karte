"use strict";
(() => {
  const key="employee_portal_session";
  const adminKey="employee_portal_admin_session";
  const api="https://gaoihgqhnoooljlfhxgw.supabase.co/functions/v1/";
  const pages=new Set(["index.html","vertrieblerkarte.html","route.html","kalender.html","pause.html","akademie.html","arbeitsplan.html","provision.html","mitarbeiter.html","terminliste.html"]);
  const token=()=>localStorage.getItem(key) || "";
  const adminToken=()=>sessionStorage.getItem(adminKey) || "";
  const clearAdmin=(expected=adminToken())=>{if(expected===adminToken())sessionStorage.removeItem(adminKey);};
  const params=new URLSearchParams(location.search);
  const requested=params.get("next");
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
  const inlineSignIn=page==="provision.html" || page==="terminliste.html";
  function loginRedirect() {
    if(inlineSignIn)return;
    location.replace("anmelden.html?next="+encodeURIComponent(page));
  }
  async function check() {
    const current=token();
    const admin=adminToken();
    const ready=()=>{document.documentElement.dataset.portalReady="true";return true;};
    if (current) {
      try {await post("portal-access",{action:"check",token:current});return ready();}
      catch(error) {
        if(error.status!==401 && !admin) {document.documentElement.dataset.portalError="true";return false;}
        if(error.status===401 && token()===current)localStorage.removeItem(key);
      }
    }
    if (admin) {
      try {await post("portal-access",{action:"admin_check",token:admin});return ready();}
      catch(error) {
        if(error.status!==401 && page!=="mitarbeiter.html") {document.documentElement.dataset.portalError="true";return false;}
        if(error.status===401)clearAdmin(admin);
      }
    }
    if(page==="mitarbeiter.html" || inlineSignIn)return ready();
    loginRedirect();
    return false;
  }
  window.portalPeople=async (action,fields={})=>{
    if (!await window.portalReady || !token()) return {error:{message:"Melde dich für diese Funktion mit deinem Mitarbeiterkonto an."}};
    try { return await post("portal-access",{action,token:token(),...fields}); }
    catch(error) {
      if(error.status===401 && !adminToken())loginRedirect();
      return {error};
    }
  };
  window.portalAdmin={
    token:adminToken,
    clear:clearAdmin,
    async login(password) {
      const session=await post("pausemanager",{action:"admin_login",password});
      sessionStorage.setItem(adminKey,session.token);
      return session;
    },
    async logout(expected=adminToken()) {
      if(!expected)return;
      clearAdmin(expected);
      await post("pausemanager",{action:"logout",token:expected});
    },
    async workforce(operation,fields={}) {
      const current=adminToken();
      try{return await post("portal-access",{action:"workforce",operation,token:current,...fields});}
      catch(error){if(error.status===401)clearAdmin(current);throw error;}
    },
  };
  window.portalCommission={
    async request(operation,fields={},credential="") {
      if(credential)return post("portal-access",{action:"commission",operation,token:credential,...fields});
      const result=await window.portalPeople("commission",{operation,...fields});
      if(result.error)throw result.error;
      return result;
    },
    adminLogin:window.portalAdmin.login,
    adminLogout:window.portalAdmin.logout,
  };
  window.portalSession={
    token,
    async login(fields){
      const {token:session}=await post("pausemanager",{action:"login",...fields});
      localStorage.setItem(key,session);
      return session;
    },
  };
  window.portalAppointments=(operation,entry={},asAdmin=false)=>{
    const session=asAdmin ? adminToken() : token();
    return post("portal-access",{action:"appointments",token:session,operation,entry});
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
        await window.portalSession.login(Object.fromEntries(new FormData(form)));
        location.replace(next+(next==="provision.html" && params.get("view")==="personal" ? "#persoenlich" : ""));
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
  window.addEventListener("storage",event=>{if(event.key===key&&!event.newValue&&!adminToken())loginRedirect();});
  const logout=document.getElementById("portal-logout");
  if(logout)logout.onclick=async ()=>{
    logout.disabled=true;
    try {
      const current=token();
      const tasks=[];
      if(current)tasks.push(post("pausemanager",{action:"logout",token:current}));
      if(adminToken())tasks.push(window.portalAdmin.logout());
      await Promise.all(tasks);
      if(token()===current)localStorage.removeItem(key);
      location.replace("anmelden.html");
    } catch(error) { document.getElementById("portal-logout-status").textContent=error.message; }
    finally {logout.disabled=false;}
  };
})();