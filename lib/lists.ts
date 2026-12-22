import { supabaseAdmin } from "./supabase/admin";

export type ListFilter = {
  tags_any?: string[]; tags_all?: string[]; tags_none?: string[];
  source?: string; state?: string; has_email?: boolean; has_phone?: boolean;
  created_within_days?: number; field?: string; q?: string;
};

type C = { id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null; company: string | null; tags: string[]; custom: Record<string, unknown>; source: string | null; created_at: string; email_opt_out: boolean; sms_opt_out: boolean; whatsapp_opt_out?:boolean|null; workspace_id: string };

/** Uses exactly the same validated server predicates as the durable queue.
 * Non-send previews remain bounded. Legacy send evaluation is complete or rejected.
 */
export async function matchList(wsId: string, f: ListFilter, options?: {requireComplete?: boolean}): Promise<C[]> {
  const {data,error}=await supabaseAdmin().rpc("match_marketing_smart_list",{p_workspace:wsId,p_filter:f,p_require_complete:options?.requireComplete===true});
  if(error||!Array.isArray(data?.rows)||typeof data.truncated!=="boolean"||(options?.requireComplete&&data.truncated)||data.rows.some((r:C)=>r.workspace_id!==wsId))throw new Error("Smart list could not be completely evaluated. Check the filter or use a smaller audience.");
  return data.rows as C[];
}
