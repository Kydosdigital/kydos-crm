import { Field } from "@/components/ui";

export function WorkflowSettings({ config = {} }: {config?:Record<string,unknown>}) {
  const text=(key:string)=>String(config[key]??"");
  const tags=(key:string)=>Array.isArray(config[key])?(config[key] as string[]).join(", "):"";
  return <details className="disclosure well px-4 py-3" open={Object.keys(config).some(k=>["test_only","require_tags","exclude_tags","exit_tags","stop_on_reply","stop_on_booking","cleanup_tag","reply_channel","reply_text","click_url"].includes(k))}>
    <summary className="text-[13px] font-medium">Audience, exit rules and event filters</summary>
    <div className="mt-3 flex flex-col gap-3">
      <label className="check-row"><input type="checkbox" name="test_only" defaultChecked={config.test_only===true} className="checkbox"/>Test only (admin-marked test contacts; never real contacts)</label>
      <Field label="Required tags (all)" hint="Only contacts with all these tags may enter or continue."><input name="require_tags" defaultValue={tags("require_tags")} placeholder="campaign audience, opted in" className="input"/></Field>
      <Field label="Excluded tags (any)"><input name="exclude_tags" defaultValue={tags("exclude_tags")} placeholder="client, do not contact" className="input"/></Field>
      <Field label="Exit tags (any)" hint="Checked before each due step."><input name="exit_tags" defaultValue={tags("exit_tags")} placeholder="booked, replied" className="input"/></Field>
      <label className="check-row"><input type="checkbox" name="stop_on_reply" defaultChecked={config.stop_on_reply===true} className="checkbox"/>Stop if the contact replies after enrolment</label>
      <label className="check-row"><input type="checkbox" name="stop_on_booking" defaultChecked={config.stop_on_booking===true} className="checkbox"/>Stop if a booking exists or is made</label>
      <Field label="Remove tag on completion or guarded exit"><input name="cleanup_tag" defaultValue={text("cleanup_tag")} placeholder="sequence active" className="input"/></Field>
      <Field label="Reply channel (reply triggers only)"><select name="reply_channel" defaultValue={text("reply_channel")} className="select"><option value="">Any channel</option><option value="email">Email</option><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option><option value="messenger">Messenger</option><option value="instagram">Instagram</option></select></Field>
      <Field label="Exact reply text (reply triggers only)" hint="Case-insensitive exact match, including supported quick-reply labels."><input name="reply_text" defaultValue={text("reply_text")} className="input"/></Field>
      <Field label="Exact destination URL (click triggers only)"><input name="click_url" defaultValue={text("click_url")} placeholder="https://..." className="input"/></Field>
    </div>
  </details>;
}
