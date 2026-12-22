import { requireAdmin } from "@/lib/workspace";
import { exportWorkspace } from "@/lib/backup";

// Signed-in private archive download. Never respond with partial data.
export async function GET() {
  const { ws } = await requireAdmin();
  try {
    const body=JSON.stringify(await exportWorkspace(ws.id),null,1);
    return new Response(body,{headers:{"Content-Type":"application/json","Cache-Control":"private, no-store","Content-Disposition":`attachment; filename="${ws.slug}-backup-${new Date().toISOString().slice(0,10)}.json"`}});
  } catch {
    return new Response("Workspace backup could not be completed. No partial archive was returned.",{status:503,headers:{"Cache-Control":"no-store"}});
  }
}
