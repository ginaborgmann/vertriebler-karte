"use strict";
(() => {
  const key="employee_portal_session";
  const teamKey="mse_team_portal_session";
  const schedulerKey="mse_team_scheduler";
  const team=()=>localStorage.getItem(teamKey) || "";
  const generalToken=()=>team() || token();
  const adminKey="employee_portal_admin_session";
  const api="https://gaoihgqhnoooljlfhxgw.supabase.co/functions/v1/";
  const pages=new Set(["index.html","vertrieblerkarte.html","route.html","kalender.html","pause.html","akademie.html","arbeitsplan.html","provision.html","mitarbeiter.html","terminliste.html","olgas-work.html"]);
  const token=()=>localStorage.getItem(key) || "";
  const adminDuration=8*60*60*1000;
  let adminExpiryTimer;
  function adminSession() {
    try {
      const session=JSON.parse(localStorage.getItem(adminKey));
      return /^[a-f0-9]{64}$/.test(session?.token) && Number.isFinite(session?.expiresAt) ? session : null;
    } catch {return null;}
  }
  const adminToken=()=>{
    const session=adminSession();
    return session && session.expiresAt>Date.now() ? session.token : "";
  };
  function clearAdmin(expected=adminToken()) {
    if(adminSession()?.token!==expected)return;
    localStorage.removeItem(adminKey);
    sessionStorage.removeItem(adminKey);
    clearTimeout(adminExpiryTimer);
    dispatchEvent(new Event("portal-admin-session-ended"));
  }
  function scheduleAdminExpiry() {
    clearTimeout(adminExpiryTimer);
    const session=adminSession();
    if(session)adminExpiryTimer=setTimeout(()=>clearAdmin(session.token),Math.max(0,session.expiresAt-Date.now()));
  }
  scheduleAdminExpiry();
  window.addEventListener("storage",event=>{
    if(event.key!==adminKey)return;
    scheduleAdminExpiry();
    if(!adminToken())dispatchEvent(new Event("portal-admin-session-ended"));
  });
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
  const inlineSignIn=page==="provision.html" || page==="olgas-work.html";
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
    const shared=team();
    if(shared){
      try {await post("portal-access",{action:"check",token:shared});return ready();}
      catch(error){
        if(error.status===401 && team()===shared)localStorage.removeItem(teamKey);
        else if(!admin){document.documentElement.dataset.portalError="true";return false;}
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
    if (!await window.portalReady || !(token() || team())) return {error:{message:"Melde dich für diese Funktion im Portal an."}};
    try { return await post("portal-access",{action,token:token() || team(),...fields}); }
    catch(error) {
      if(error.status===401 && !adminToken())loginRedirect();
      return {error};
    }
  };
  window.portalAdmin={
    token:adminToken,
    clear:clearAdmin,
    async appointmentLogin(password) {
      const {token}=await post("portal-access",{action:"appointments_admin_login",password});
      return token;
    },
    async login(password) {
      const expiresAt=Date.now()+adminDuration;
      const session=await post("pausemanager",{action:"admin_login",password});
      localStorage.setItem(adminKey,JSON.stringify({token:session.token,expiresAt}));
      sessionStorage.removeItem(adminKey);
      scheduleAdminExpiry();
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
    async adminRequest(operation,fields,credential) {
      try {
        return await post("portal-access",{action:"commission_admin",operation,...fields,token:credential});
      } catch(error) {
        if(error.status===401)clearAdmin(credential);
        throw error;
      }
    },
    async request(operation,fields={},credential="") {
      if(credential)return post("portal-access",{action:"commission",operation,token:credential,...fields});
      if (operation==="list" && !token())throw Error("Melde dich mit deinem persönlichen Mitarbeiterkonto an.");
      if(!token() && team()) fields={personId:sessionStorage.getItem(schedulerKey) || "",...fields};
      const result=await window.portalPeople("commission",{operation,...fields});
      if(result.error)throw result.error;
      return result;
    },
    adminLogin:window.portalAdmin.login,
    adminLogout:window.portalAdmin.logout,
  };
  window.portalSession={
    token,team,generalToken,sessionKey:teamKey,
    scheduler:()=>sessionStorage.getItem(schedulerKey) || "",
    chooseScheduler(id){if(id)sessionStorage.setItem(schedulerKey,id);else sessionStorage.removeItem(schedulerKey);},
    async login(fields){
      const {token:session}=await post("pausemanager",{action:"login",...fields});
      localStorage.setItem(key,session);
      return session;
    },
  };
  window.portalAppointments=(operation,entry={},asAdmin=false,adminCredential="")=>{
    const session=asAdmin ? (adminCredential || adminToken()) : token() || team();
    const isTeam=Boolean(session && session===team());
    return post("portal-access",{action:"appointments",token:session,operation,
      entry:isTeam ? {employeeId:window.portalSession.scheduler(),...entry} : entry});
  };
  window.portalFeedback=(operation,entry={},asAdmin=false)=>post("portal-access",{
    action:"feedback_inbox",token:asAdmin ? adminToken() : token(),operation,entry,
  });
  const form=document.getElementById("portal-login");
  if (form) {
    form.onsubmit=async event=>{
      event.preventDefault();
      const button=form.querySelector("button");
      const status=document.getElementById("login-status");
      button.disabled=true;
      status.textContent="Anmeldung wird geprüft …";
      try {
        const fields=Object.fromEntries(new FormData(form));
        if (fields.name.trim().toLocaleLowerCase("de")==="gina portal") {
          const {token:session}=await post("portal-access",{action:"team_login",...fields});
          localStorage.setItem(teamKey,session);
        } else await window.portalSession.login(fields);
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
  window.addEventListener("storage",event=>{if([key,teamKey].includes(event.key)&&!event.newValue&&!generalToken()&&!adminToken())loginRedirect();});
  const logout=document.getElementById("portal-logout");
  if(logout)logout.onclick=async ()=>{
    logout.disabled=true;
    try {
      const current=token();
      const tasks=[];
      if(current)tasks.push(post("pausemanager",{action:"logout",token:current}));
      const shared=team();
      if(shared)tasks.push(post("pausemanager",{action:"logout",token:shared}));
      if(adminToken())tasks.push(window.portalAdmin.logout());
      await Promise.all(tasks);
      if(token()===current)localStorage.removeItem(key);
      if(team()===shared)localStorage.removeItem(teamKey);
      sessionStorage.removeItem(schedulerKey);
      location.replace("anmelden.html");
    } catch(error) { document.getElementById("portal-logout-status").textContent=error.message; }
    finally {logout.disabled=false;}
  };
})();