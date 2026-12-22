import { syncScheduledGmail } from "@/lib/google-workspace";

export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== "Bearer " + secret) {
    return new Response("Unauthorized", { status: 401 });
  }
  try {
    return Response.json(await syncScheduledGmail());
  } catch {
    return Response.json({ error: "Gmail sync could not start" }, { status: 503 });
  }
}
