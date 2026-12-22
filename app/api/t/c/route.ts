import { supabaseAdmin } from "@/lib/supabase/admin";
import { verifyClick } from "@/lib/tracking";

// A signed redirect is an engagement signal, not consent or an affirmative action.
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const m = q.get("m") ?? "", u = q.get("u") ?? "", s = q.get("s") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(m) || !/^https?:\/\//.test(u) || !verifyClick(m, u, s)) return new Response("Not found", { status: 404 });
  let destination: URL;
  try { destination = new URL(u); } catch { return new Response("Not found",{status:404}); }
  try {
    const {error}=await supabaseAdmin().rpc("record_email_engagement",{p_message:m,p_kind:"clicked",p_url:destination.href,p_machine_hint:false});
    if(error)console.error("Could not persist signed email click");
  } catch {console.error("Could not persist signed email click");}
  // Never hold the redirect hostage to workflow execution. The scheduler drains receipts.
  return Response.redirect(destination, 302);
}
