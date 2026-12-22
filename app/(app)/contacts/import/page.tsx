import { importContacts } from "../../../actions";
import { Upload } from "lucide-react";
import { Alert, Card, Field, Page, PageHeader } from "@/components/ui";

export default async function Import({ searchParams }: { searchParams: Promise<{ error?: string; done?: string; merged?: string; skipped?: string; failed?: string }> }) {
  const { error, done, merged, skipped, failed } = await searchParams;
  return (
    <Page width="narrow">
      <PageHeader back={{ href: "/contacts", label: "Contacts" }} title="Import contacts (CSV)" description="Export contacts from GoHighLevel as CSV. Matched contacts retain their existing opt-outs. Importing never starts a workflow." />
      {error && <Alert tone="danger">{error}</Alert>}
      {done && <Alert tone={Number(failed) > 0 ? "warning" : "success"}>Imported {done} new, merged {merged} existing, skipped {skipped} without email or phone.{Number(failed) > 0 && <> {failed} row{failed === "1" ? "" : "s"} could not be saved: check them and import again.</>}</Alert>}
      <Card>
        <form action={importContacts} className="flex flex-col gap-4">
          <Field label="CSV file" hint={<>Recognised: First Name, Last Name, Email, Phone, Company Name, Tags, Source, Date Added (YYYY-MM-DD). For pre-created custom fields use custom.field_key, e.g. custom.greeting_name. Per-row consent columns: email_consent, whatsapp_consent, consent_source, consent_date.</>}>
            <input type="file" name="file" accept=".csv,text/csv" required className="input" />
          </Field>
          <Field label="Extra tag"><input name="extra_tag" placeholder="Extra tag for everyone in this file (optional)" className="input" /></Field>
          <Field label="Default source"><input name="source" placeholder="Source when missing" className="input"/></Field>
          <Field label="Consent evidence source" hint="Only confirm a channel where evidence exists. New contacts without confirmation remain opted out."><input name="consent_note" placeholder="e.g. enquiry form record" className="input" /></Field>
          <Field label="Consent date (where known)"><input type="date" name="consent_date" className="input"/></Field>
          <label className="check-row"><input type="checkbox" name="email_consent" className="checkbox"/>Confirm email marketing consent for rows without their own value</label>
          <label className="check-row"><input type="checkbox" name="whatsapp_consent" className="checkbox"/>Confirm WhatsApp marketing consent for rows without their own value</label>
          <p className="hint">Source and date are required for affirmative consent. SMS is not granted by WhatsApp consent. Conflicting email and phone identities are rejected, never silently merged.</p>
          <button className="btn btn-primary self-start"><Upload aria-hidden />Import</button>
        </form>
      </Card>
    </Page>
  );
}
