import ImportForm from "./import-form";
import { Alert, Card, Page, PageHeader } from "@/components/ui";

export default async function Import({ searchParams }: { searchParams: Promise<{ error?: string; done?: string; merged?: string; skipped?: string; failed?: string }> }) {
  const { error, done, merged, skipped, failed } = await searchParams;
  return (
    <Page width="narrow">
      <PageHeader back={{ href: "/contacts", label: "Contacts" }} title="Import contacts (CSV)" description="Export contacts from GoHighLevel as CSV. Matched contacts retain their existing opt-outs. Importing never starts a workflow." />
      {error && <Alert tone="danger">{error}</Alert>}
      {done && <Alert tone={Number(failed) > 0 ? "warning" : "success"}>Imported {done} new, merged {merged} existing, skipped {skipped} without email or phone.{Number(failed) > 0 && <> {failed} row{failed === "1" ? "" : "s"} could not be saved: check them and import again.</>}</Alert>}
      <Card>
        <ImportForm />

      </Card>
    </Page>
  );
}
