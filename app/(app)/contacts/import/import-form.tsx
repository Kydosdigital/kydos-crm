"use client";
import {useRef,useState} from "react";
import {importContacts,previewContactImport} from "../../../actions";
import type {ImportReview} from "@/lib/contactImportReview";
import {Upload} from "lucide-react";
import {Alert,Field} from "@/components/ui";
export default function ImportForm(){
 const formRef=useRef<HTMLFormElement>(null),revision=useRef(0);
 const [review,setReview]=useState<ImportReview|null>(null),[busy,setBusy]=useState(false);
 async function preview(){
  const form=formRef.current;
  if(!form||!form.reportValidity())return;
  const file=new FormData(form).get("file");
  if(file instanceof File && file.size>750_000){setReview({created:0,merged:0,skipped:0,issues:[],emailConsent:0,whatsappConsent:0,error:"Choose a CSV file up to 750 KB."});return;}
  const version=revision.current;
  setBusy(true);setReview(null);
  try{const result=await previewContactImport(new FormData(form));if(version===revision.current)setReview(result);}
  catch{if(version===revision.current)setReview({created:0,merged:0,skipped:0,issues:[],emailConsent:0,whatsappConsent:0,error:"Preview unavailable. Please retry."});}
  finally{setBusy(false);}
 }
 return (
        <form ref={formRef} action={importContacts} onChange={()=>{revision.current++;setReview(null);}} className="flex flex-col gap-4">
          <Field label="CSV file" hint={<>Up to 750 KB and 5,000 records. Recognised: First Name, Last Name, Email, Phone, Company Name, Tags, Source, Date Added (YYYY-MM-DD). For pre-created custom fields use custom.field_key, e.g. custom.greeting_name. Per-row consent columns: email_consent, whatsapp_consent, consent_source, consent_date.</>}>
            <input type="file" name="file" accept=".csv,text/csv" required className="input" />
          </Field>
          <Field label="Extra tag"><input name="extra_tag" placeholder="Extra tag for everyone in this file (optional)" className="input" /></Field>
          <Field label="Default source"><input name="source" placeholder="Source when missing" className="input"/></Field>
          <Field label="Consent evidence source" hint="Only confirm a channel where evidence exists. New contacts without confirmation remain opted out."><input name="consent_note" placeholder="e.g. enquiry form record" className="input" /></Field>
          <Field label="Consent date (where known)"><input type="date" name="consent_date" className="input"/></Field>
          <label className="check-row"><input type="checkbox" name="email_consent" className="checkbox"/>Confirm email marketing consent for rows without their own value</label>
          <label className="check-row"><input type="checkbox" name="whatsapp_consent" className="checkbox"/>Confirm WhatsApp marketing consent for rows without their own value</label>
          <p className="hint">Source and date are required for affirmative consent. SMS is not granted by WhatsApp consent. Conflicting email and phone identities are rejected, never silently merged.</p>
          <button type="button" className="btn self-start" disabled={busy} onClick={preview}>{busy?"Checking…":"Preview import"}</button>
          {review && <div className="flex flex-col gap-2" aria-live="polite">
            {review.error ? <Alert tone="danger">{review.error}</Alert> : <>
              <p>Estimated: {review.created} new, {review.merged} matching, {review.skipped} without contact details.</p>
              <p className="hint">Rows declaring consent: email {review.emailConsent}, WhatsApp {review.whatsappConsent}. Existing opt-outs remain in place. Counts are recalculated on import.</p>
              {review.issues.length>0 && <Alert tone="danger">{review.issues.length} issue(s). Correct the file and preview again.<ul>{review.issues.slice(0,100).map((issue,i)=><li key={i}>Record {issue.row}: {issue.reason}</li>)}</ul></Alert>}
              {review.token && <Alert tone="success">Ready for review. Import approval expires in 15 minutes. No contacts have been written.</Alert>}
            </>}
          </div>}
          <input type="hidden" name="preview_token" value={review?.token??""}/>
          <button className="btn btn-primary self-start" disabled={busy||!review?.token}><Upload aria-hidden />Confirm import</button>
        </form>
 );
}
