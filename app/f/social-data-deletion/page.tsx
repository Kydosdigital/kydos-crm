import {supabaseAdmin} from "@/lib/supabase/admin";
import {isUuid} from "@/lib/meta-connection";
export const dynamic="force-dynamic";
export default async function DataDeletion({searchParams}:{searchParams:Promise<{code?:string}>}){
 const {code}=await searchParams;
 let completed=false;
 if(code&&isUuid(code)){
  const {data,error}=await supabaseAdmin().from("meta_deletion_receipts").select("confirmation_code").eq("confirmation_code",code).maybeSingle();
  completed=!!data&&!error;
 }
 return <main className="max-w-xl mx-auto p-8"><h1 className="text-2xl font-semibold">Social account data deletion</h1><p className="mt-4">{completed?"Your request to remove Meta publishing connection data has been processed.":"No completed request was found for this confirmation code."}</p><p className="mt-4">For help with your request, contact <a className="link" href="mailto:support@kydosdigital.com">support@kydosdigital.com</a>.</p></main>;
}
