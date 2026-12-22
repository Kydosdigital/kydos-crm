import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const src=readFileSync(new URL("../lib/outlook.ts",import.meta.url),"utf8");
const chunk=stripTypeScriptTypes(src.slice(src.indexOf("export async function syncInbox"),src.indexOf("export async function syncAllInboxes"))).replace(/^export /gm,"");
function setup(o={}){
 const calls=[];let selected="";
 const q={select(){return q},eq(){return q},ilike(){return q},is(){return q},update(...a){calls.push({name:"checkpoint",value:a[0]});return q},limit:async()=>({data:selected==="contacts"?[{email:"reply@example.invalid"}]:[],error:null}),then(resolve){resolve({count:1,error:null});}};
 const db={from(t){selected=t;return q;},rpc:async(name,args)=>{calls.push({name,args});return {data:o.fail?null:"stored",error:o.fail?{message:"unavailable"}:null};}};
 async function* pages(){yield [{id:"m",subject:"Hi",receivedDateTime:"2026-12-22T10:00:00Z",from:{emailAddress:{address:"reply@example.invalid"}}}];}
 const fn=new Function("supabaseAdmin","accessToken","outlookInboxPages","outlookTextBody",chunk+"\nreturn syncInbox;")(()=>db,async()=>({token:"synthetic",account:"owner@example.invalid",lastSynced:null}),pages,async()=>({text:"Yes",automatic:!!o.automatic}));
 return {fn,calls};
}
test("receipt is committed before checkpoint; full reply passed to database",async()=>{const h=setup();assert.equal(await h.fn("w"),1);assert.equal(h.calls[0].name,"record_outlook_inbound");assert.equal(h.calls[0].args.p_body,"Yes");assert.equal(h.calls[1].name,"checkpoint");});
test("failed durable receipt never advances checkpoint",async()=>{const h=setup({fail:true});await assert.rejects(h.fn("w"),/could not be committed/);assert.equal(h.calls.length,1);});
test("automatic reply classification reaches durable receipt",async()=>{const h=setup({automatic:true});await h.fn("w");assert.equal(h.calls[0].args.p_automatic,true);});
