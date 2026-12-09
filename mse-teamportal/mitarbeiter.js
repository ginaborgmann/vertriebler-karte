"use strict";
(() => {
  const byId=id=>document.getElementById(id);
  const admin=window.portalAdmin;
  const login=byId("staff-login");
  const logout=byId("staff-logout");
  const linkForm=byId("staff-link");
  const status=byId("staff-status");

  function showAdmin(active) {
    login.hidden=active;
    logout.hidden=!active;
    byId("staff-controls").hidden=!active;
    if (!active) {
      byId("staff-list").replaceChildren();
      byId("staff-create").reset();
      linkForm.reset();
    }
  }

  async function loadStaff() {
    const {staff,planners}=await admin.workforce("list");
    const rows=staff.map(person=>{
      const row=document.createElement("li");
      const form=document.createElement("form");
      form.className="staff-row";
      const field=document.createElement("label");
      field.textContent="Vor- und Nachname";
      const input=Object.assign(document.createElement("input"),{
        name:"name",value:person.name,required:true,maxLength:120,autocomplete:"off",
      });
      field.append(input);
      const save=Object.assign(document.createElement("button"),{textContent:"Name speichern",className:"secondary"});
      const feedback=Object.assign(document.createElement("p"),{className:"muted"});
      feedback.textContent=/\S+\s+\S+/.test(person.name.trim()) ? "" : "Vollständigen Namen ergänzen";
      feedback.setAttribute("role","status");
      form.append(field,save,feedback);
      form.onsubmit=event=>{
        event.preventDefault();
        run(save,async()=>{
          const {name}=await admin.workforce("rename",{personId:person.id,name:input.value});
          input.value=name;
          const option=[...linkForm.elements.personId.options].find(item=>item.value===person.id);
          if (option) option.textContent=name;
          return "Der Name wurde als „"+name+"“ gespeichert.";
        },feedback);
      };
      row.append(form);
      return row;
    });
    byId("staff-list").replaceChildren(...rows);
    const available=staff.filter(person=>!person.linked);
    byId("staff-link-panel").hidden=!available.length || !planners.length;
    linkForm.elements.plannerId.replaceChildren(new Option("Planungsprofil auswählen",""),
      ...planners.map(person=>new Option(person.name,person.id)));
    linkForm.elements.personId.replaceChildren(new Option("Mitarbeiterkonto auswählen",""),
      ...available.map(person=>new Option(person.name,person.id)));
    showAdmin(true);
  }

  async function run(button,task,target=status) {
    button.disabled=true;
    target.textContent="Wird verarbeitet …";
    try {target.textContent=await task();}
    catch(error) {
      if (!admin.token()) {
        showAdmin(false);
        status.textContent=error.message;
      } else target.textContent=error.message;
    } finally {button.disabled=false;}
  }

  login.onsubmit=event=>{
    event.preventDefault();
    run(login.querySelector("button"),async()=>{
      await admin.login(login.elements.password.value);
      login.reset();
      await loadStaff();
      return "Admin angemeldet.";
    });
  };
  logout.onclick=()=>run(logout,async()=>{
    showAdmin(false);
    await admin.logout();
    return "Admin abgemeldet.";
  });
  const create=byId("staff-create");
  create.onsubmit=event=>{
    event.preventDefault();
    run(create.querySelector("button"),async()=>{
      const values=Object.fromEntries(new FormData(create));
      const {name}=await admin.workforce("create",values);
      create.reset();
      await loadStaff();
      return "Zugang für „"+name+"“ angelegt. Die Person kann sich mit diesem Namen und dem vergebenen Passwort anmelden.";
    });
  };
  linkForm.onsubmit=event=>{
    event.preventDefault();
    const values=Object.fromEntries(new FormData(linkForm));
    const planner=linkForm.elements.plannerId.selectedOptions[0].textContent;
    const person=linkForm.elements.personId.selectedOptions[0].textContent;
    if (!window.confirm("Alle Schichten von „"+planner+"“ dem Konto „"+person+"“ zuordnen?")) return;
    run(linkForm.querySelector("button"),async()=>{
      const {count}=await admin.workforce("link",values);
      await loadStaff();
      return count===1 ? "Eine Schicht wurde zugeordnet." : count+" Schichten wurden zugeordnet.";
    });
  };
  if (admin.token()) run(login.querySelector("button"),async()=>{
    await loadStaff();
    return "Admin angemeldet.";
  });
})();
