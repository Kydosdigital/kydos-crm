// Converts between the one-line-per-step text used in the editor and the stored step rows.
// Newlines inside message bodies are written as \n so each step stays on one line.
const enc = (s: string) => s.replace(/\r/g, "").replace(/\n/g, "\\n");
const dec = (s: string) => s.replace(/\\n/g, "\n");

export type StepRow = { type: string; config: Record<string, unknown> };

export function parseSteps(text: string): StepRow[] {
  return text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const i = line.indexOf(":");
    const t = (i === -1 ? line : line.slice(0, i)).trim();
    const arg = i === -1 ? "" : line.slice(i + 1).trim();
    const pair = () => { const [a, ...b] = arg.split("|"); return [a.trim(), dec(b.join("|").trim())] as const; };
    let config: Record<string, unknown> = {};
    if (t === "send_email" || t === "notify") { const [subject, body] = pair(); config = { subject, body }; }
    else if (t === "send_email_template") config = {template:arg};
    else if (t === "send_sms") config = { body: dec(arg) };
    else if (t === "wait") config = { hours: Number(arg) || 24 };
    else if (t === "add_tag" || t === "remove_tag") config = { tag: arg };
    else if (t === "create_task") {const [title,hours,owner] = arg.split("|").map(x=>x.trim());config={title,...(hours?{due_hours:hours}:{}),...(owner==="contact_owner"?{assignee:owner}:{})};}
    else if (t === "create_opportunity") { const [title, value, stage,pipeline] = arg.split("|").map((x) => x.trim()); config = { title: title || "New opportunity", value: Number(value) || 0, stage: stage || undefined,...(pipeline?{pipeline}:{}) }; }
    else if (t === "wait_weekday") config = { hour: Number(arg) || 9 };
    else if (t === "enrol") config = { automation: arg };
    else if (t === "move_stage") {const [stage,pipeline]=arg.split("|").map(x=>x.trim());config={stage,...(pipeline?{pipeline}:{})};}
    else if (t === "skip_if" || t === "skip_unless") { const [cond, n] = arg.split("|").map((x) => x.trim()); config = { cond, n: Number(n) || 1 }; }
    else if (t === "wait_until") { const [cond, hours] = arg.split("|").map((x) => x.trim()); config = { cond, hours: Number(hours) || 24 }; }
    else if (t === "wait_before") { const [hours, skip] = arg.split("|").map((x) => x.trim()); config = { hours: Number(hours) || 24, skip: Number(skip) || 0 }; }
    else if (t === "wait_after") config = { hours: Number(arg) || 1 };
    else if (t === "webhook") config = { url: arg };
    else if (t === "assign_owner") config = { who: arg };
    else if (t === "set_field") { const [k, ...v] = arg.split("="); config = { key: k.trim(), value: v.join("=").trim() }; }
    else if (t === "split") { const [pct, n] = arg.split("|").map((x) => x.trim()); config = { pct: Number(pct) || 50, n: Number(n) || 1 }; }
    else if (t === "send_whatsapp") { const [identity, ...vars] = arg.split("|").map((x) => x.trim()); const [template,lang] = identity.split("@"); config = { template, ...(lang?{lang}:{}), vars: vars.map(dec) }; }
    else if (arg.startsWith("{")) { try { config = JSON.parse(arg); } catch { /* keep empty */ } }
    return { type: t, config };
  });
}

export function stepsToText(steps: StepRow[]): string {
  return steps.map(({ type: t, config: c }) => {
    const g = (k: string) => String(c[k] ?? "");
    switch (t) {
      case "send_email": case "notify": return `${t}: ${g("subject")} | ${enc(g("body"))}`;
      case "send_email_template": return `send_email_template: ${g("template")}`;
      case "send_sms": return `send_sms: ${enc(g("body"))}`;
      case "wait": return `wait: ${g("hours")}`;
      case "add_tag": case "remove_tag": return `${t}: ${g("tag")}`;
      case "create_task": return `create_task: ${g("title")}${g("due_hours")||g("assignee")?` | ${g("due_hours")} | ${g("assignee")}`:""}`;
      case "create_opportunity": return `create_opportunity: ${g("title")} | ${g("value")} | ${g("stage")}${g("pipeline")?` | ${g("pipeline")}`:""}`;
      case "wait_weekday": return `wait_weekday: ${g("hour")}`;
      case "enrol": return `enrol: ${g("automation")}`;
      case "move_stage": return `move_stage: ${g("stage")}${g("pipeline")?` | ${g("pipeline")}`:""}`;
      case "skip_if": case "skip_unless": return `${t}: ${g("cond")} | ${g("n")}`;
      case "wait_until": return `wait_until: ${g("cond")} | ${g("hours")}`;
      case "wait_before": return `wait_before: ${g("hours")} | ${g("skip")}`;
      case "wait_after": return `wait_after: ${g("hours")}`;
      case "webhook": return `webhook: ${g("url")}`;
      case "assign_owner": return `assign_owner: ${g("who")}`;
      case "set_field": return `set_field: ${g("key")} = ${g("value")}`;
      case "split": return `split: ${g("pct")} | ${g("n")}`;
      case "send_whatsapp": return `send_whatsapp: ${[g("template")+(g("lang")?`@${g("lang")}`:""), ...((c.vars as string[]) ?? []).map((v) => enc(String(v)))].join(" | ")}`;
      case "stop_if_replied": case "end": return t;
      default: return Object.keys(c).length ? `${t}: ${JSON.stringify(c)}` : t;
    }
  }).join("\n");
}

export function triggerConfig(type: string, value: string | null): Record<string, unknown> {
  if ((type === "tag_added" || type === "tag_removed")) return { tag: value };
  if (type === "form_submitted") return { form: value };
  if (type === "date_reached") { const [field, off, yr] = (value ?? "").split(",").map((x) => x.trim()); return { field, offset_days: off || "0", yearly: yr === "yearly" ? "1" : "0" }; }
  return {};
}
export function triggerValue(type: string, c: Record<string, unknown>): string {
  if ((type === "tag_added" || type === "tag_removed")) return String(c.tag ?? "");
  if (type === "form_submitted") return String(c.form ?? "");
  if (type === "date_reached") return [c.field, c.offset_days ?? "0", c.yearly === "1" ? "yearly" : ""].filter((x) => x !== "").join(", ");
  return "";
}

/** Generic marketing settings, stored with the trigger. Unset values keep legacy behaviour. */
export function workflowSettings(fd: FormData): Record<string, unknown> {
  const str=(key:string)=>String(fd.get(key)??"").trim();
  const tags=(key:string)=>Array.from(new Set(str(key).split(",").map(t=>t.trim()).filter(Boolean)));
  const out:Record<string,unknown>={};
  for(const k of ["require_tags","exclude_tags","exit_tags"]) {const list=tags(k);if(list.length>20||list.some(t=>t.length>100))throw new Error("Use up to 20 tags of 100 characters.");if(list.length)out[k]=list;}
  const type=str("trigger_type");
  if(type==="reply_received") {
    const channel=str("reply_channel"),reply=str("reply_text");
    if(channel&&!["email","whatsapp","sms","messenger","instagram"].includes(channel))throw new Error("Invalid reply channel.");
    if(reply.length>250)throw new Error("Reply text is too long.");
    if(channel)out.reply_channel=channel;if(reply)out.reply_text=reply;
  }
  if(type==="email_clicked"&&str("click_url")){const u=new URL(str("click_url"));if(!["http:","https:"].includes(u.protocol))throw new Error("Use an HTTP(S) click URL.");out.click_url=u.href;}
  if(fd.get("test_only")==="on")out.test_only=true;
  if(fd.get("stop_on_reply")==="on")out.stop_on_reply=true;
  if(fd.get("stop_on_booking")==="on")out.stop_on_booking=true;
  if(str("cleanup_tag")){if(str("cleanup_tag").length>100)throw new Error("Cleanup tag is too long.");out.cleanup_tag=str("cleanup_tag");}
  return out;
}
