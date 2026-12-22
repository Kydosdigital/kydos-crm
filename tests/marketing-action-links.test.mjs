import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {actionSlugs,actionSignature,verifyAction,expandActionLinks} from '../lib/marketingActionLinks.ts';
import {trackHtml} from '../lib/tracking.ts';
import {brandEmail} from '../lib/emailBrand.ts';
process.env.CRON_SECRET='synthetic-secret';process.env.NEXT_PUBLIC_APP_URL='https://crm.example.invalid';
const m='10000000-0000-0000-0000-000000000001',l='20000000-0000-0000-0000-000000000001';
test('action tokens bind exact message and definition; cannot be reused with changed identity',()=>{
 const sig=actionSignature(m,l);assert.equal(verifyAction(m,l,sig),true);assert.equal(verifyAction(l,m,sig),false);assert.equal(verifyAction(m,l,'bad'),false);assert.equal(verifyAction(m,l,sig,'wrong'),false);
});
test('render actions as buttons, skip redirects and reject absent definitions',()=>{
 const body='Hello\n\n[action: request_details]';assert.deepEqual(actionSlugs(body),['request_details']);assert.throws(()=>expandActionLinks(body,m,[],'https://crm.example.invalid'));
 const rendered=expandActionLinks(body,m,[{id:l,slug:'request_details',label:'Send details'}],'https://crm.example.invalid');
 const html=trackHtml(brandEmail({name:'Synthetic'},rendered),m);assert.match(html,new RegExp(`/a/${m}/${l}/`));assert.doesNotMatch(html,/api\/t\/c\?m=/);
});
test('GET route is read-only, POST validates confirmation and invokes transactional RPC',()=>{
 const src=readFileSync(new URL('../app/a/[message]/[link]/[token]/route.ts',import.meta.url),'utf8');const [get,post]=src.split('export async function POST');assert.doesNotMatch(get,/\.rpc\(|\.update\(|\.insert\(/);assert.match(post,/get\("confirm"\)!=="yes"/);assert.match(post,/confirm_marketing_action/);
});
