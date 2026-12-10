"use strict";
(() => {
  const title="'Terminierungstabelle ab November'";
  const sheetId=2041443173;
  const base="https://sheets.googleapis.com/v4/spreadsheets/1LPT0nyxTv8GC7clwi_Lcalu0FjL7rcTfmo-syvlRGjs";
  const key="mse.appointment.sheet";
  const marker="mse_portal_booking_id";
  const scope="https://www.googleapis.com/auth/spreadsheets";
  const credential=(admin,adminCredential="")=>admin ? (adminCredential || window.portalAdmin.token()) : (window.portalSession.token() || window.portalSession.team());
  const header=["Terminiert von","Terminiert für","Name des Kunden","PLZ","Telefonnummer","Leadquelle",
    "Wurde gelegt am 📅","Soll stattfinden am 📅","Uhrzeit","Notiz","Status"];
  function remember(access,seconds,admin=false) {
    sessionStorage.setItem(key,JSON.stringify({access,expires:Date.now()+Number(seconds || 3600)*1000,owner:credential(admin)}));
  }
  function accessFor(admin,adminCredential="") {
    try {
      const session=JSON.parse(sessionStorage.getItem(key));
      const allowed=session?.owner && (session.owner===credential(admin,adminCredential) || (admin && credential(true,adminCredential) && session.owner===credential(false)));
      return allowed && session.expires>Date.now()+5000 ? session.access : "";
    } catch {return "";}
  }
  async function google(path,access,body) {
    const response=await fetch(base+path,{method:body ? "POST" : "GET",
      headers:{Authorization:"Bearer "+access,...(body ? {"Content-Type":"application/json"} : {})},
      ...(body ? {body:JSON.stringify(body)} : {}),signal:AbortSignal.timeout(20000)});
    if (!response.ok) {
      if(response.status===401)sessionStorage.removeItem(key);
      const error=new Error(response.status===403 ? "Google erlaubt den Tabellenzugriff für dieses Konto nicht." :
        response.status===401 ? "Verbinde die Google-Tabelle erneut." : "Die Google-Tabelle antwortet mit HTTP "+response.status+".");
      error.status=response.status;
      throw error;
    }
    return response.json();
  }
  const cell=value=>value===null ? {} : {userEnteredValue:typeof value==="number" ? {numberValue:value} : {stringValue:value}};
  const value=entry=>entry?.userEnteredValue;
  const populated=entry=>Boolean(value(entry) || entry?.effectiveValue || entry?.note || entry?.chipRuns?.length);
  function range(ranges,fields) {
    const params=new URLSearchParams({fields});
    ranges.forEach(item=>params.append("ranges",title+"!"+item));
    return "?"+params;
  }
  async function readGrid(access) {
    const fields="sheets(properties(sheetId,gridProperties(rowCount)),data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,note,chipRuns,dataValidation(condition(type))))))";
    const result=await google(range(["A34:S34","35:1003"],fields),access);
    const sheet=result.sheets?.[0];
    const top=sheet?.data?.find(grid=>grid.startRow===33)?.rowData?.[0]?.values;
    const body=sheet?.data?.find(grid=>grid.startRow===34);
    if(sheet?.properties?.sheetId!==sheetId || !body || !header.every((text,i)=>value(top?.[i])?.stringValue===text) ||
      value(top?.[18])?.stringValue!=="E-Mail")throw Error("Die untere November-Tabelle konnte nicht eindeutig erkannt werden.");
    return {rows:body.rowData || [],rowCount:sheet.properties.gridProperties.rowCount};
  }
  function serial(day) {return Date.parse(day+"T00:00:00Z")/86400000+25569;}
  function rowValues(entry) {
    const [hour,minute]=entry.appointment_time.split(":").map(Number);
    return [entry.scheduler,entry.adviser,entry.customer,entry.postal,entry.phone,entry.lead_source,serial(entry.booked_day),
      serial(entry.appointment_day),(hour*60+minute)/1440,entry.note || null,entry.status,...Array(7).fill(null),entry.email || null];
  }
  function legacyRow(rows,entry) {
    const expected=rowValues(entry);
    const same=(field,known)=>typeof known==="number" ? Math.abs((field?.numberValue ?? NaN)-known)<0.000001 :
      String(field?.stringValue ?? field?.numberValue ?? "").trim().toLocaleLowerCase("de")===String(known).trim().toLocaleLowerCase("de");
    const matches=rows.flatMap((row,index)=>[1,2,3,7,8].every(col=>same(value(row.values?.[col]),expected[col])) ? [index] : []);
    if(matches.length!==1)throw Error("Die bereits vorhandene Tabellenzeile konnte nicht eindeutig zugeordnet werden.");
    return matches[0];
  }
  async function sync(entry,admin=false,override="",adminCredential="") {
    const access=override || accessFor(admin);
    if(!access)throw Error("Verbinde die November-Tabelle, um den Eintrag zu übertragen.");
    const notePrefix="Portal-Termin "+entry.id+" / ";
    const stamp=notePrefix+entry.revision;
    const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("mse-booking:"+entry.id));
    const metadataId=(new DataView(digest).getUint32(0)%2147483646)+1;
    const lookup=async()=>{
      try {
        const data=await google("/developerMetadata/"+metadataId,access);
        if(data.metadataKey!==marker || data.metadataValue!==entry.id || data.location?.sheetId!==sheetId)throw Error("Die Termin-ID ist bereits anderweitig vergeben.");
        return true;
      } catch(error) {if(error.status===404)return false;throw error;}
    };
    async function write() {
      const {rows,rowCount}=await readGrid(access);
      const tagged=rows.findIndex(row=>row.values?.[18]?.note?.startsWith(notePrefix));
      const known=tagged>=0 || await lookup();
      const email={...cell(entry.email || null),note:stamp};
      if(known){
        const index=tagged>=0 ? tagged : legacyRow(rows,entry);
        const previous=rows[index].values?.[18];
        if(previous?.note && !previous.note.startsWith(notePrefix))throw Error("Die E-Mail-Zelle ist bereits einem anderen Eintrag zugeordnet.");
        if(previous?.note?.startsWith(notePrefix) && Number(previous.note.slice(notePrefix.length))>=entry.revision)return;
        if(!previous?.note && populated(previous))throw Error("Die E-Mail-Zelle der vorhandenen Zeile ist belegt.");
        const rowIndex=34+index;
        const update=(columnIndex,data,fields)=>({updateCells:{start:{sheetId,rowIndex,columnIndex},rows:[{values:[data]}],fields}});
        await google(":batchUpdate",access,{requests:[
          update(10,cell(entry.status),"userEnteredValue"),
          update(18,email,"userEnteredValue,note"),
        ]});
        return;
      }
      const last=rows.findLastIndex(row=>(row.values || []).some(populated));
      const next=rows[last+1]?.values || [];
      if(last<0 || 35+last+1>rowCount || next[5]?.dataValidation?.condition?.type!=="ONE_OF_LIST" ||
        next[10]?.dataValidation?.condition?.type!=="ONE_OF_LIST" || next.some(populated)) {
        throw Error("In der unteren November-Tabelle gibt es keine vollständig leere vorbereitete Zeile.");
      }
      const values=rowValues(entry).map(cell);
      values[18]=email;
      try {
        await google(":batchUpdate",access,{requests:[
          {appendCells:{sheetId,rows:[{values}],fields:"userEnteredValue,note"}},
          {createDeveloperMetadata:{developerMetadata:{metadataId,metadataKey:marker,metadataValue:entry.id,location:{sheetId},visibility:"DOCUMENT"}}},
        ]});
      } catch(error) {
        if(!await lookup().catch(()=>false))throw error;
        await write();
      }
    }
    await write();
    await window.portalAppointments("sheet",{id:entry.id,revision:entry.revision},admin,adminCredential);
  }
  const pending=new Map();
  function flush(admin=false,adminCredential="") {
    const access=accessFor(admin,adminCredential);
    if(!access)return Promise.resolve();
    const owner=credential(admin,adminCredential);
    if(pending.has(owner))return pending.get(owner);
    const work=(async()=>{
      try {
        const {rows}=await window.portalAppointments("backup_queue",{},admin,adminCredential);
        for(const entry of rows){
          if(owner!==credential(admin,adminCredential) || access!==accessFor(admin,adminCredential))break;
          try {await sync(entry,admin,access,adminCredential);}
          catch(error){if([401,403,429].includes(error.status))break;}
        }
      } catch {}
    })().finally(()=>pending.delete(owner));
    pending.set(owner,work);
    return work;
  }
  function forget() {
    try {if(accessFor(false))sessionStorage.removeItem(key);} catch {}
  }
  window.portalAppointmentSheet={scope,remember,flush,forget};
})();
