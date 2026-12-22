import {test} from 'node:test';
import assert from 'node:assert/strict';
import {metaInboundTime,withinWhatsAppWindow,validTemplateIdentity} from '../lib/whatsappPolicy.ts';
import {parseSteps,stepsToText} from '../lib/automationSteps.ts';
const now=Date.parse('2026-12-22T12:00:00Z');
test('only verified past timestamp opens the session; exact 24h boundary fails closed',()=>{
 assert.equal(metaInboundTime(String(now/1000),now),'2026-12-22T12:00:00.000Z');
 assert.equal(metaInboundTime(String(now/1000+1),now),null);
 assert.equal(metaInboundTime('bad',now),null);
 assert.equal(withinWhatsAppWindow('2026-12-21T12:00:00.000Z',now),false);
 assert.equal(withinWhatsAppWindow('2026-12-21T12:00:01.000Z',now),true);
 assert.equal(withinWhatsAppWindow(null,now),false);
 assert.equal(withinWhatsAppWindow('2026-12-22T12:00:01.000Z',now),false);
});
test('language variants survive builder round trip',()=>{
 const line='send_whatsapp: welcome@en_US | {{first_name}}';
 assert.equal(parseSteps(line)[0].config.lang,'en_US');assert.equal(stepsToText(parseSteps(line)),line);
 assert.equal(validTemplateIdentity('welcome_2','en_US'),true);assert.equal(validTemplateIdentity('welcome@broken','en_US'),false);
});
import {templateComponents} from '../lib/whatsappPolicy.ts';
test('approved body variables and quick reply payloads are constructed in order',()=>{
 const t={components:[{type:'BODY',text:'Hi {{1}}, {{2}}'},{type:'BUTTONS',buttons:[{type:'QUICK_REPLY',text:'Yes please'},{type:'QUICK_REPLY',text:'No thanks'}]}]};
 const c=templateComponents(t,['Alex','your business']);assert.equal(c.length,3);assert.deepEqual(c[1].parameters,[{type:'payload',payload:'Yes please'}]);
 assert.throws(()=>templateComponents(t,['Alex']));assert.throws(()=>templateComponents(t,['Alex','']));
 assert.throws(()=>templateComponents({components:[{type:'BODY',text:'Hi'},{type:'HEADER',format:'IMAGE'}]},[]));
});
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {ownsSharedMetaConnection} from '../lib/meta-workspace.ts';
process.env.META_WORKSPACE_ID = 'ws';
const code=stripTypeScriptTypes(readFileSync(new URL('../lib/whatsapp.ts',import.meta.url),'utf8').replace(/^import [^\r\n]+;\r?\n/gm,'' )).replace(/export async function/g,'async function');
function harness({phone='+447700900000',optOut=false,last=new Date().toISOString(),log=true,approval=true,receipt=true,permit="allowed"}={}){
 const events=[];const db={from(table){const op={table,filters:[]};const q={select(){return q},eq(k,v){op.filters.push([k,v]);return q},not(){return q},order(){return q},limit(){return q},maybeSingle(){return Promise.resolve({data:table==='contacts'?{phone,whatsapp_opt_out:optOut}:{provider_received_at:last}})},insert(row){events.push(['log',row]);return q},single(){return Promise.resolve({data:log?{id:'message'}:null})},update(row){events.push(['update',row]);return q},then(resolve){return Promise.resolve({error:null}).then(resolve)}};return q}};
 const api=new Function('supabaseAdmin','ownsSharedMetaConnection','templateComponents','validTemplateIdentity','withinWhatsAppWindow','approvedWaTemplate','reserveMarketingDispatch','marketingMessageFields','fetch','process',code+'\nreturn {sendWhatsAppText,sendWhatsAppTemplate};')(()=>db,ownsSharedMetaConnection,templateComponents,validTemplateIdentity,withinWhatsAppWindow,async()=>{events.push(['approval']);if(!approval)throw Error('not approved');return {components:[{type:'BODY',text:'Hi'}]}},async()=>{events.push(['reservation']);return permit;},(mode,campaign)=>({...mode&&{marketing_mode:mode},...campaign&&{marketing_campaign_draft_id:campaign.draftId}}),async(url,req)=>{events.push(['provider',JSON.parse(req.body)]);return {ok:true,json:async()=>({messages:receipt?[{id:'synthetic-id'}]:[]})}},{env:{WHATSAPP_TOKEN:'fake',WHATSAPP_PHONE_NUMBER_ID:'fake'}});
 return {...api,events};
}
const ws={id:'ws'},contact={id:'c',phone:'+447700900000',first_name:'Alex',sms_opt_out:false};
test('real sender routine prevents provider dispatch outside window, wrong workspace and opt-outs',async()=>{
 for(const options of [{last:null},{last:'2000-01-01T00:00:00.000Z'},{optOut:true},{log:false}]){const h=harness(options);assert.equal((await h.sendWhatsAppText(ws,contact,'test')).ok,false);assert.equal(h.events.some(e=>e[0]==='provider'),false);}
 const other=harness();
 assert.equal((await other.sendWhatsAppText({id:'other'},contact,'test')).ok,false);
 assert.deepEqual(other.events,[]);
});
test('template requires exact approval and prelog; provider acknowledgement is mandatory',async()=>{
 const rejected=harness({approval:false});assert.equal((await rejected.sendWhatsAppTemplate(ws,contact,'welcome',[])).ok,false);assert.equal(rejected.events.some(e=>e[0]==='provider'),false);
 const accepted=harness({last:null});assert.equal((await accepted.sendWhatsAppTemplate(ws,contact,'welcome',[],'en_US',{runId:'run',stepPosition:3})).ok,true);assert.deepEqual(accepted.events.map(e=>e[0]),['approval','log','provider','update']);assert.equal(accepted.events[1][1].automation_run_id,'run');assert.equal(accepted.events[2][1].template.language.code,'en_US');
 const uncertain=harness({receipt:false});assert.equal((await uncertain.sendWhatsAppText(ws,contact,'test')).ok,false);
});

test('marketing WhatsApp quota denial occurs after audit record and before provider dispatch',async()=>{const h=harness({permit:'rate_limited'});const r=await h.sendWhatsAppTemplate(ws,contact,'welcome',[],'en_US',undefined,'live');assert.equal(r.error,'rate_limited');assert.deepEqual(h.events.map(e=>e[0]),['approval','log','reservation','update']);});
