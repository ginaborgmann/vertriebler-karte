"use strict";
window.commissionSettings=async(portal_token,person_id,params)=>{
  const response=await fetch(window.SUPABASE_URL+"/rest/v1/rpc/portal_commission_settings_v1",{
    method:"POST",headers:{apikey:window.SUPABASE_PUBLISHABLE_KEY,"Content-Type":"application/json"},
    body:JSON.stringify({portal_token,person_id,params})
  });
  const result=await response.json();
  if(!response.ok)throw Error(result.code==="P0001"?result.message:"Zeitraum konnte nicht verarbeitet werden. Bitte erneut versuchen.");
  return result;
};