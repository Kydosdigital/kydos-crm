import ImportForm from "./import-form";
import Link from "next/link";
import { FileSpreadsheet } from "lucide-react";
import { Alert, Card, Page, PageHeader } from "@/components/ui";
import { googlePickerConfig } from "@/lib/google-sheets";
import { currentRole, requireWorkspace } from "@/lib/workspace";

export default async function Import({ searchParams }: { searchParams: Promise<{ error?: string; done?: string; merged?: string; skipped?: string; failed?: string }> }) {
  const { error, done, merged, skipped, failed } = await searchParams;
  const configured = !!googlePickerConfig();
  const { ws } = await requireWorkspace();
  const role = configured ? await currentRole(ws.id) : null;
  return (
    <Page width="narrow">
      <PageHeader back={{ href: "/contacts", label: "Contacts" }} title="Import contacts (CSV)" description="Export contacts from GoHighLevel as CSV. Matched contacts retain their existing opt-outs. Importing never starts a workflow."
        actions={(role === "owner" || role === "admin") && <Link className="btn" href="/contacts/import/sheets"><FileSpreadsheet aria-hidden />Google Sheets</Link>} />
      {error && <Alert tone="danger">{error}</Alert>}
      {done && <Alert tone={Number(failed) > 0 ? "warning" : "success"}>Imported {done} new, merged {merged} existing, skipped {skipped} without email or phone.{Number(failed) > 0 && <> {failed} row{failed === "1" ? "" : "s"} could not be saved: check them and import again.</>}</Alert>}
      <Card>
        <ImportForm />

      </Card>
    </Page>
  );
}
