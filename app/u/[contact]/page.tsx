import { supabaseAdmin } from "@/lib/supabase/admin";
import { verifyUnsubToken } from "@/lib/messaging";
import { LinkIcon, MailX } from "lucide-react";
import { ClientShell, ResultCard } from "@/components/shell/public-shell";

export default async function Unsubscribe({
  params,
  searchParams,
}: {
  params: Promise<{ contact: string }>;
  searchParams: Promise<{ t?: string }>;
}) {
  const { contact } = await params;
  const { t } = await searchParams;
  const ok = !!t && verifyUnsubToken(contact, t);
  // Only confirm the opt-out once it is actually stored: a false "you have been unsubscribed" is a PECR breach waiting to happen.
  let saved = false;
  if (ok) {
    try {
      const { error } = await supabaseAdmin().from("contacts").update({ email_opt_out: true }).eq("id", contact);
      saved = !error;
    } catch {
      saved = false;
    }
  }
  return (
    <ClientShell width="sm" center>
      {ok && !saved ? (
        <ResultCard tone="danger" icon={<LinkIcon aria-hidden />} title="We couldn't update your preferences">Please try the link again in a few minutes, or reply to the email and ask us to unsubscribe you.</ResultCard>
      ) : ok ? (
        <ResultCard icon={<MailX aria-hidden />} title="You have been unsubscribed">You will no longer receive marketing emails from us.</ResultCard>
      ) : (
        <ResultCard tone="neutral" icon={<LinkIcon aria-hidden />} title="This link is not valid">Please use the unsubscribe link from the most recent email we sent you.</ResultCard>
      )}
    </ClientShell>
  );
}
