import { verifyUnsubToken } from "@/lib/messaging";
import { LinkIcon, MailX } from "lucide-react";
import { ClientShell, ResultCard } from "@/components/shell/public-shell";
export const dynamic="force-dynamic";
/** Email scanners may open this URL. Only the POST form actually records an opt-out. */
export default async function Unsubscribe({params,searchParams}:{params:Promise<{contact:string}>;searchParams:Promise<{t?:string}>}){
 const {contact}=await params;const {t}=await searchParams;
 const ok=!!(process.env.CRON_SECRET&&t&&verifyUnsubToken(contact,t));
 return <ClientShell width="sm" center>{ok?<ResultCard icon={<MailX aria-hidden/>} title="Unsubscribe from marketing"><p>Confirm below to stop marketing messages from us, including email, SMS and WhatsApp.</p><form method="post" action={`/api/unsubscribe/${encodeURIComponent(contact)}?t=${encodeURIComponent(t!)}`}><button className="btn btn-primary mt-4" type="submit" name="confirm" value="yes">Unsubscribe</button></form></ResultCard>:<ResultCard tone="neutral" icon={<LinkIcon aria-hidden/>} title="This link is not valid">Please use the unsubscribe link from the most recent email we sent you.</ResultCard>}</ClientShell>;
}
