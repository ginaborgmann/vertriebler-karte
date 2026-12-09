const headers = {
  "Access-Control-Allow-Origin": "https://ginaborgmann.github.io",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "Content-Type": "application/json"
};
const reply = (data, status = 200) => new Response(JSON.stringify(data), { headers, status });
Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response(null, { headers, status: 204 });
  if (request.method !== "POST") return reply({ error: "POST erforderlich." }, 405);
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 4096) return reply({ error: "Anfrage zu groß." }, 413);
    body = JSON.parse(raw);
    if (!body || Array.isArray(body) || typeof body.action !== "string") throw new Error();
  } catch {
    return reply({ error: "Ungültige Anfrage." }, 400);
  }

  try {
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const url = Deno.env.get("SUPABASE_URL") + "/rest/v1/rpc/employee_portal_request";
    if (body.action === "login" && typeof body.name === "string" && body.name.trim().length <= 120) {
      const match = await fetch(Deno.env.get("SUPABASE_URL") + "/rest/v1/rpc/portal_canonical_employee_login", {
        method:"POST",
        headers:{apikey:key,Authorization:"Bearer " + key,"Content-Type":"application/json"},
        body:JSON.stringify({entered_name:body.name}),
      });
      if (match.ok) {
        const canonical = await match.json();
        if (typeof canonical === "string" && canonical) body.name = canonical;
      }
    }
    const response = await fetch(url, {
      method: "POST",
      headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ request: body })
    });
    if (!response.ok) {
      console.error("Portal RPC", response.status, (await response.json()).code);
      return reply({ error: "Das Portal ist gerade nicht erreichbar. Bitte versuche es erneut." }, 503);
    }
    const data = await response.json();
    return reply(data, data.unauthorized ? 401 : data.error ? 400 : 200);
  } catch {
    return reply({ error: "Das Portal ist gerade nicht erreichbar. Bitte versuche es erneut." }, 503);
  }
});