import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const src=stripTypeScriptTypes(readFileSync(new URL("../lib/bookingEmails.ts",import.meta.url),"utf8")).replace(/^import .*;$/gm,"").replace(/^export /gm,"");
function setup(o={}){
 const calls=[],sends=[];let claimed=false;
 const q={select(){return q},eq(){return q},maybeSingle:async()=>({data:{id:"w",name:"Synthetic",email_from:"sender@example.invalid"},error:null})};
 const db={from(){return q},rpc:async(name,args)=>{
  calls.push({name,args});
  if(name==="claim_booking_email"){const data=claimed?[]:[{id:"j",workspace_id:o.foreign?"other":"w",claim_token:"fence",mode:"test",kind:"confirmation",audience:"attendee",destination:"recipient@example.invalid",start_time:"2026-12-29T12:00:00Z",title:"Test appointment"}];claimed=true;return {data,error:null};}
  if(name==="preflight_booking_email")return {data:!o.blocked,error:null};
  return {data:!o.lost,error:null};
 }};
 class Provider{emails={send:async msg=>{sends.push(msg);if(o.unknown)throw Error("network");return {data:{id:"provider-receipt"}};}};}
 const api=new Function("Resend","supabaseAdmin","process",src+"\nreturn {processBookingEmails,appointmentEmail};")(Provider,()=>db,{env:{BOOKING_EMAIL_MODE:o.off?"off":"test",BOOKING_EMAIL_WORKSPACE_SLUG:"qa",CALCOM_WEBHOOK_WORKSPACE_SLUG:o.wrong?"wrong":"qa",RESEND_API_KEY:"synthetic"}});
 return {...api,calls,sends};
}
test("default-off and wrong workspace never dispatch",async()=>{for(const o of [{off:true},{wrong:true}]){const h=setup(o);assert.equal((await h.processBookingEmails()).paused,true);assert.equal(h.calls.length,0);assert.equal(h.sends.length,0);}});
test("transactional confirmation has no marketing text or tracking and records accepted receipt",async()=>{const h=setup();assert.equal((await h.processBookingEmails()).accepted,1);assert.match(h.sends[0].subject,/\[TEST\] Appointment confirmed/);assert.match(h.sends[0].text,/UK time/);assert.equal(h.sends[0].html,undefined);assert.equal(h.calls.find(x=>x.name==="finish_booking_email").args.p_status,"accepted");});
test("cancelled or foreign claim never sends",async()=>{const h=setup({blocked:true});assert.equal((await h.processBookingEmails()).blocked,1);assert.equal(h.sends.length,0);const f=setup({foreign:true});await assert.rejects(f.processBookingEmails(),/scope mismatch/);assert.equal(f.sends.length,0);});
test("unknown receipt quarantines and lost completion rejects",async()=>{const h=setup({unknown:true});assert.equal((await h.processBookingEmails()).unknown,1);assert.equal(h.calls.find(x=>x.name==="finish_booking_email").args.p_status,"unknown");const l=setup({lost:true});await assert.rejects(l.processBookingEmails(),/receipt not stored/);assert.equal(l.sends.length,1);});
