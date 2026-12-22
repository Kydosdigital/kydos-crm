import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {stripTypeScriptTypes} from 'node:module';
const source=stripTypeScriptTypes(readFileSync(new URL('../lib/whatsappCampaignQueue.ts',import.meta.url),'utf8')).replace(/^import .*;$/gm,'').replace(/^export /gm,'');
const ws='10000000-0000-0000-0000-000000000001',other='10000000-0000-0000-0000-000000000002';
function setup(options={}){
 const calls=[],sends=[];let claimed=false;
 const db={async rpc(name,args){calls.push({name,args});let data=true;
 if(name==='quarantine_whatsapp_campaign_claims')data=0;
 if(name==='claim_whatsapp_campaign_recipient'){data=claimed?[]:[{id:'r',batch_id:'d',workspace_id:options.foreign?other:ws,contact_id:'c',destination:'+447700900000',claim_token:'token'}];claimed=true;}
 if(name==='preflight_whatsapp_campaign_recipient')data=options.preflight??'ready';
 return {data,error:null};},from(table){const q={select(){return q},eq(){return q},single(){return q},maybeSingle(){return q},then(resolve){const data=table==='workspaces'?{id:ws}:table==='contacts'?{id:'c',phone:options.changed?'+447700900001':'+447700900000',sms_opt_out:false}: {wa_template:'approved',wa_lang:'en_GB',body:'hello',channel:'whatsapp',status:'released',delivery_kind:'whatsapp_queue'};return Promise.resolve({data,error:null}).then(resolve);}};return q;}};
 const api=new Function('supabaseAdmin','render','sendWhatsAppTemplate','process',source+'\nreturn {processWhatsAppQueue};')(()=>db,v=>v,async(...args)=>{sends.push(args);if(options.throwSend)throw Error('network');return options.result??{ok:true,providerId:'receipt'};},{env:{WHATSAPP_CAMPAIGN_WORKSPACE_ID:ws,WHATSAPP_CAMPAIGN_MODE:options.disabled?'disabled':'enabled'}});
 return {...api,calls,sends};
}
const finished=h=>h.calls.find(c=>c.name==='finish_whatsapp_campaign_recipient')?.args;
test('disabled queue never touches database or provider',async()=>{const h=setup({disabled:true});assert.equal((await h.processWhatsAppQueue()).enabled,false);assert.equal(h.calls.length,0);});
test('confirmed receipt uses approved template, live protection and exact workspace',async()=>{const h=setup();await h.processWhatsAppQueue();assert.equal(h.sends.length,1);assert.equal(h.sends[0][6],'live');assert.equal(finished(h).p_result,'sent');assert.equal(finished(h).p_provider_id,'receipt');assert.ok(h.calls.every(c=>c.args.p_workspace===ws));});
test('lost, foreign and changed claims never touch provider',async()=>{for(const o of [{preflight:'lost'},{preflight:'excluded'},{changed:true}]){const h=setup(o);await h.processWhatsAppQueue();assert.equal(h.sends.length,0);}const h=setup({foreign:true});await assert.rejects(h.processWhatsAppQueue(),/Invalid/);assert.equal(h.sends.length,0);});
test('known quota deferral preserves recipient and stops sweep',async()=>{const h=setup({result:{ok:false,error:'rate_limited_daily'}});await h.processWhatsAppQueue();assert.equal(finished(h).p_result,'deferred');assert.equal(finished(h).p_daily,true);assert.equal(h.sends.length,1);});
test('unknown receipt or thrown provider call quarantines rather than replays',async()=>{for(const o of [{result:{ok:true}},{throwSend:true}]){const h=setup(o);await h.processWhatsAppQueue();assert.equal(finished(h).p_result,'unknown');assert.equal(h.sends.length,1);}});

test("paused claim requeues before provider or after known pre-provider refusal",async()=>{for(const options of [{preflight:"paused"},{result:{ok:false,error:"campaign_paused"}}]){const h=setup(options);await h.processWhatsAppQueue();assert.equal(h.sends.length,options.preflight?0:1);assert.equal(finished(h),undefined);assert.equal(h.calls.find(x=>x.name==="release_paused_campaign_claim").args.p_channel,"whatsapp");}});
