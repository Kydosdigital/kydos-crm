import { redirect } from "next/navigation";
import { Alert, Card, Page, PageHeader } from "@/components/ui";
import { googlePickerConfig, googleSheetsConnected } from "@/lib/google-sheets";
import { googleWorkspaceSession } from "@/lib/google-workspace-session";
import { SheetsImporter } from "./importer";

const errors: Record<string, string> = {
  expired: "The connection attempt expired. Try again.",
  cancelled: "Google Sheets was not connected. You can try again when ready.",
  permissions: "Google did not grant access to selected spreadsheet files. Try connecting again.",
  unavailable: "Google Sheets could not connect. Try again.",
};

export default async function ImportSheets({ searchParams }: { searchParams: Promise<{ google?: string }> }) {
  const session = await googleWorkspaceSession();
  if (!session.ok) redirect(session.redirect);
  const { google } = await searchParams;
  const configured = !!googlePickerConfig();
  const connected = await googleSheetsConnected(session.workspaceId, session.userId).catch(() => false);
  return (
    <Page width="narrow">
      <PageHeader back={{ href: "/contacts/import", label: "Import contacts" }} title="Import from Google Sheets"
        description="Check for matching emails or phone numbers before adding new leads." />
      {google === "connected" && connected && <Alert tone="success">Google Sheets is connected.</Alert>}
      {google && Object.hasOwn(errors, google) && <Alert tone="danger">{errors[google]}</Alert>}
      {configured ? (
        <>
          {connected && <SheetsImporter workspaceId={session.workspaceId} />}
          <Card className="mt-4">
            {!connected && <p className="mb-3 text-sm text-muted">Connect your Google account to select spreadsheets for import and create private report exports.</p>}
            <a className={connected ? "btn" : "btn btn-primary"} href="/api/auth/google-workspace/start?for=sheets">{connected ? "Reconnect Google Sheets" : "Connect Google Sheets"}</a>
          </Card>
        </>
      ) : <Alert tone="danger">Google Sheets setup is incomplete.</Alert>}
    </Page>
  );
}
