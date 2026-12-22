import { Mail } from "lucide-react";
import { Alert, Section } from "@/components/ui";
import { googleConnectionStatus } from "@/lib/google-workspace";
import { disconnectGoogle, syncGmailNow } from "./google-workspace-actions";

const MESSAGES = {
  connected: "Google Workspace connected.",
  disconnected: "Google Workspace disconnected.",
  expired: "The Google connection link expired. Start again in this workspace.",
  cancelled: "Google Workspace connection was cancelled.",
  permissions: "Allow both Gmail permissions and Calendar access to connect.",
  "mailbox-in-use": "This Gmail mailbox is already connected to a CRM workspace.",
  unavailable: "Google Workspace couldn’t connect. Check the setup and try again.",
  "sync-error": "Gmail sync couldn’t finish. Try again or reconnect the mailbox.",
  "disconnect-error": "Google Workspace couldn’t disconnect. Try again.",
} as const;

export async function GoogleWorkspaceSection({
  workspaceId, status, imported, more,
}: { workspaceId: string; status?: string; imported?: string; more?: string }) {
  const { configured, connection, unavailable } = await googleConnectionStatus(workspaceId);
  const message = status && Object.hasOwn(MESSAGES, status) ? MESSAGES[status as keyof typeof MESSAGES] : null;
  const synced = status === "synced" && /^\d{1,3}$/.test(imported ?? "");
  return (
    <Section id="google-workspace" title="Google Workspace" description="Connect a shared Gmail mailbox for this business and display availability from its primary Google Calendar. Workspace staff can see imported correspondence with CRM contacts.">
      {message && <Alert tone={status === "connected" || status === "disconnected" ? "success" : "warning"}>{message}</Alert>}
      {synced && <Alert tone="success">{imported} Gmail messages imported.{more === "true" && " Select Sync Gmail again for the next page."}</Alert>}
      {!configured && <p className="text-sm text-muted">Google Workspace needs to be set up for this deployment.</p>}
      {unavailable && <Alert tone="warning">Google Workspace connection status is unavailable.</Alert>}
      {configured && !unavailable && (
        <div className="flex flex-col gap-3">
          {connection && <p className="text-sm text-ink-2">Connected as <strong>{connection.account_email}</strong></p>}
          <div className="flex flex-wrap items-center gap-2">
            <a href="/api/auth/google-workspace/start" className="btn btn-secondary"><Mail aria-hidden />{connection ? "Reconnect Google Workspace" : "Connect Google Workspace"}</a>
            {connection && <>
              <form action={syncGmailNow}><button className="btn btn-secondary">Sync Gmail now</button></form>
              <form action={disconnectGoogle.bind(null, workspaceId, connection.connection_id)}>
                <button className="btn btn-secondary">Disconnect Google Workspace</button>
              </form>
            </>}
          </div>
        </div>
      )}
    </Section>
  );
}
