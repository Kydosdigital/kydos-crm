import {supabaseAdmin} from "./supabase/admin";
export type MarketingMode="live"|"test";
export type ProtectedContact={marketing_suppressed?:boolean;marketing_test_contact?:boolean};
export function contactModeAllowed(c:ProtectedContact,mode:MarketingMode){return c.marketing_suppressed!==true && (c.marketing_test_contact===true)===(mode==="test");}
export async function marketingDispatchAllowed(workspace:string,contact:string,channel:string,destination:string|null,mode:MarketingMode){
 if(!destination)return false;
 const {data,error}=await supabaseAdmin().rpc("marketing_dispatch_allowed",{p_workspace:workspace,p_contact:contact,p_channel:channel,p_destination:destination,p_test_only:mode==="test"});
 if(error)throw new Error("Marketing protection check unavailable");
 return data===true;
}
export async function eligibleMarketingContacts<T extends {id:string}>(workspace:string,contacts:T[]){
 const allowed=new Set<string>();const db=supabaseAdmin();
 for(let i=0;i<contacts.length;i+=300){
  const {data,error}=await db.rpc("marketing_eligible_ids",{p_workspace:workspace,p_ids:contacts.slice(i,i+300).map(c=>c.id)});
  if(error||!Array.isArray(data))throw new Error("Marketing audience protection check unavailable");
  for(const row of data)allowed.add(String(row.id));
 }
 return contacts.filter(c=>allowed.has(c.id));
}
