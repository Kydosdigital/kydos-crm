import { supabaseAdmin } from "@/lib/supabase/admin";
import { verifyOpen } from "@/lib/tracking";
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

// Opens are indicative only. Privacy proxies and gateway prefetches can resemble human activity.
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const m = q.get("m") ?? "", s = q.get("s") ?? "";
  if (/^[0-9a-f-]{36}$/.test(m) && verifyOpen(m, s)) {
    try {
      const {error}=await supabaseAdmin().rpc("record_email_engagement",{p_message:m,p_kind:"opened",p_url:null,p_machine_hint:!(req.headers.get("user-agent")??"")});
      if(error)console.error("Could not persist signed email open");
    } catch {console.error("Could not persist signed email open");}
  }
  return new Response(GIF, { headers: { "Content-Type": "image/gif", "Cache-Control": "no-store, max-age=0" } });
}
