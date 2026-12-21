import { timingSafeEqual } from "node:crypto";
import { processEmailPilot } from "@/lib/emailCampaignPilot";

export const maxDuration = 60;
export async function GET(req: Request) {
  const secret=process.env.CRON_SECRET;
  const supplied=Buffer.from(req.headers.get("authorization") ?? "");
  const expected=Buffer.from(`Bearer ${secret ?? ""}`);
  if (!secret || supplied.length!==expected.length || !timingSafeEqual(supplied,expected)) return new Response("Unauthorized",{status:401});
  try { return Response.json(await processEmailPilot()); }
  catch { return Response.json({error:"Pilot sweep failed; inspect logs before retrying."},{status:500}); }
}
