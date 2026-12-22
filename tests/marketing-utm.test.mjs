import {test} from "node:test";
import assert from "node:assert/strict";
import {trackHtml,verifyClick,marketingUtmDestination} from "../lib/tracking.ts";
import {brandEmail} from "../lib/emailBrand.ts";
process.env.CRON_SECRET="synthetic-secret";process.env.NEXT_PUBLIC_APP_URL="https://crm.example.invalid";
const msg="10000000-0000-0000-0000-000000000001",utm={website:"https://site.example.invalid",campaign:"campaign_fixture",content:"step_2"};
const get=(html)=>new URL(html.match(/href="(https:\/\/crm\.example\.invalid\/api\/t\/c[^"]+)"/)[1]).searchParams;
test("HTML escaped query parameters decode exactly once, and the original signed URL stays intact",()=>{
 const target="https://site.example.invalid/page?foo=1&bar=a%26b";
 const p=get(trackHtml(brandEmail({name:"Synthetic"},`[button: Visit | ${target}]`),msg,utm));
 assert.equal(p.get("u"),target);assert.equal(p.get("d"),null);assert.equal(verifyClick(msg,target,p.get("s")),true);
});
test("owned website receives defaults while explicit UTM values and fragment are retained",()=>{
 const target="https://site.example.invalid/page?utm_source=custom#section";
 const p=get(trackHtml(`<a href="${target}">Visit</a>`,msg,utm));
 const d=new URL(p.get("d"));assert.equal(d.searchParams.get("utm_source"),"custom");assert.equal(d.searchParams.get("utm_medium"),"email");assert.equal(d.searchParams.get("utm_campaign"),"campaign_fixture");assert.equal(d.hash,"#section");
 assert.equal(p.get("u"),target);assert.equal(verifyClick(msg,target,p.get("s"),d.href),true);assert.equal(verifyClick(msg,target,p.get("s"),d.href+"x"),false);assert.equal(verifyClick(msg,target,p.get("s")),false);
});
test("external, internal, signed, payment and non-https URLs are left unchanged",()=>{
 for(const s of ["https://cal.example.invalid/stephen","https://site.example.invalid/pay","https://site.example.invalid/p?token=secret","https://crm.example.invalid/a/x","http://site.example.invalid/"])assert.equal(marketingUtmDestination(new URL(s),utm),null);
});
