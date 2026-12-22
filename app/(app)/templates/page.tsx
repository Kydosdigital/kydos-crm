import { currentRole, requireStaff } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createMarketingAction,disableMarketingAction,deleteTemplate, saveTemplate } from "../../actions";
import { LayoutTemplate, Plus } from "lucide-react";
import { Alert, Card, CardTitle, EmptyState, Field, Page, PageHeader } from "@/components/ui";

export default async function Templates({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const { ws } = await requireStaff();
  const { data } = await (await supabaseServer()).from("email_templates").select("*").eq("workspace_id", ws.id).order("name");
  const role=await currentRole(ws.id);
  const admin=role==="owner"||role==="admin";
  const {data:links,error:linksError}=await supabaseAdmin().from("marketing_action_links").select("id,slug,label,tag,active,expires_at,stop_marketing").eq("workspace_id",ws.id).order("created_at",{ascending:false});
  return (
    <Page>
      <PageHeader title="Email templates" description="Use saved templates in contact messages or automation steps. Merge fields support defaults, for example {{greeting_name:-there}}." />
      {error && <Alert tone="danger">{error}</Alert>}
      <div className="grid grid-cols-[minmax(0,1fr)_380px] items-start gap-6">
        <div className="flex flex-col gap-3">
          {(data ?? []).length === 0 && <div className="card"><EmptyState icon={LayoutTemplate} title="No templates yet">Save the emails you send most often so they are one click away on every contact.</EmptyState></div>}
          {(data ?? []).map((t) => (
            <div key={t.id} className="card p-5 text-[13px]">
              <div className="flex items-start justify-between gap-3"><div><b className="text-sm font-semibold text-ink">{t.name}</b>
                <div className="mt-0.5 text-muted">Subject: <span className="text-ink-2">{t.subject}</span></div></div>
                <form action={deleteTemplate}><input type="hidden" name="id" value={t.id} /><button className="btn btn-danger btn-sm">Delete</button></form></div>
              <pre className="well mt-3 whitespace-pre-wrap px-4 py-3 font-sans leading-relaxed text-ink-2">{t.body}</pre>
            </div>
          ))}
        </div>
        <Card className="sticky top-7">
          <CardTitle icon={Plus}>New template</CardTitle>
          <form action={saveTemplate} className="flex flex-col gap-3">
            <Field label="Name"><input name="name" placeholder="Template name" required className="input" /></Field>
            <Field label="Subject"><input name="subject" placeholder="Subject" required className="input" /></Field>
            <Field label="Body"><textarea name="body" rows={8} placeholder="Body. Use {{first_name}}." required className="textarea" /></Field>
            <button className="btn btn-primary">Save template</button>
          </form>
        </Card>
      </div>
      <Card>
        <CardTitle>Confirmed marketing action links</CardTitle>
        <p className="text-sm text-muted">Insert an action marker on its own paragraph in an email. The recipient confirms the choice before tags or opt-outs change. Ordinary tracked clicks do not confirm actions.</p>
        {linksError && <Alert tone="warning">Action links are not available.</Alert>}
        {(links??[]).map(l=><div key={l.id} className="flex flex-wrap items-center justify-between gap-2 border-b py-3"><div><b>{l.label}</b><p className="font-mono text-xs">{`[action: ${l.slug}]`}</p><p className="text-xs text-muted">{l.active?"Active":"Disabled"} · tag: {l.tag}{l.stop_marketing?" · opt out all channels":""}{l.expires_at?` · expires ${l.expires_at.slice(0,10)} UTC`:""}</p></div>{admin&&l.active&&<form action={disableMarketingAction}><input type="hidden" name="id" value={l.id}/><button className="btn btn-danger btn-sm">Disable</button></form>}</div>)}
        {admin&&!linksError&&<form action={createMarketingAction} className="grid gap-3 mt-4">
          <Field label="Link name"><input name="slug" required placeholder="request_details" className="input"/></Field>
          <Field label="Button label"><input name="label" required placeholder="Send me the details" className="input"/></Field>
          <Field label="Tag to apply after confirmation"><input name="tag" required className="input"/></Field>
          <Field label="Required audience tag (optional)"><input name="required_tag" className="input"/></Field>
          <Field label="Expires at end of date (UTC, optional)"><input name="expires_at" type="date" className="input"/></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="stop_marketing"/> Stop marketing by email, WhatsApp and SMS</label>
          <button className="btn btn-primary">Create action link</button>
        </form>}
      </Card>
    </Page>
  );
}
