import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const code=stripTypeScriptTypes(readFileSync(new URL("../lib/backup.ts",import.meta.url),"utf8")).replace(/^import .*;$/gm,"").replace(/^export /gm,"");
function setup(opts={}){
  const calls=[];
  const db={from(table){const query={table,keys:[],workspace:null,start:0};calls.push(query);const q={select(){return q},eq(k,v){query.workspace=v;return q},order(k){query.keys.push(k);return q},single(){return Promise.resolve({data:{id:"w",name:"Synthetic"},error:null})},range(start,end){query.start=start;const rows=table==="contacts"?Array.from({length:1203},(_,i)=>({id:String(i),workspace_id:opts.foreign?"foreign":"w"})):table==="proposals"?[{id:"p",workspace_id:"w",token:"secret"}]:table==="post_media"?[{workspace_id:"w",post_id:"p",asset_id:"a"},{workspace_id:"w",post_id:"p",asset_id:"b"}]:[];return Promise.resolve({data:opts.duplicate&&table==="contacts"&&start>0?rows.slice(0,Math.min(500,rows.length-start)):rows.slice(start,Math.min(end+1,start+500)),count:opts.missingCount&&table==="contacts"?null:rows.length,error:opts.fail===table?{message:"denied"}:null});}};return q;}};
  const fn=new Function("supabaseAdmin",code+"\nreturn exportWorkspace;")(()=>db);
  return {fn,calls};
}
test("complete archive includes campaign and studio tables even when API pages are capped below 1000",async()=>{const h=setup();const v=await h.fn("w");assert.equal(v.format_version,3);assert.equal(v.contacts.length,1203);assert.deepEqual(h.calls.filter(c=>c.table==="contacts").map(c=>c.start),[0,500,1000]);assert.deepEqual(h.calls.find(c=>c.table==="post_media").keys,["post_id","asset_id"]);assert.ok(Array.isArray(v.campaign_batch_recipients));assert.ok(Array.isArray(v.publishing_jobs));assert.equal(v.proposals[0].token,undefined);assert.ok(!h.calls.some(c=>c.table==="social_account_credentials"||c.table==="mail_connections"));});
test("database errors, missing counts, foreign rows and duplicate pages reject the entire archive",async()=>{for(const opts of [{fail:"campaign_batches"},{missingCount:true},{foreign:true},{duplicate:true}]) await assert.rejects(setup(opts).fn("w"),/Backup/);});
