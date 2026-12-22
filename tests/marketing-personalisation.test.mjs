import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {parseContactCsv,compileContactImport} from "../lib/contactImport.ts";
import {parseSteps,stepsToText} from "../lib/automationSteps.ts";
const raw=readFileSync(new URL("../lib/messaging.ts",import.meta.url),"utf8");
const render=new Function(stripTypeScriptTypes(raw).replace(/^import .*;$/gm,"").replace(/^export /gm,"")+"\nreturn render;")();
const empty={emailConsent:false,whatsappConsent:false};
test("generic custom defaults work in subjects, emails, and WhatsApp variables",()=>{
 const c={first_name:null,custom:{name:"",business:"Plumber",bad:{object:true},zero:0}};
 assert.equal(render("Hi {{first_name:-friend}}, {{name:-there}} from {{business:-your business}}. {{bad:-fallback}} {{zero:-no}}",c),"Hi friend, there from Plumber. fallback 0");
 assert.equal(render("{{first_name}} {{unknown:-fallback}} {{constructor:-safe}}",c),"there fallback safe");
});
test("saved email reference round trips in workflow builder syntax",()=>{const steps=parseSteps("send_email_template: Welcome email");assert.deepEqual(steps,[{type:"send_email_template",config:{template:"Welcome email"}}]);assert.equal(stepsToText(steps),"send_email_template: Welcome email");});
test("mapped CSV keeps custom fields, source, original date and independent consent",()=>{
 const rows=parseContactCsv('\uFEFFEmail,Source,Date Added,custom.interest,email_consent,whatsapp_consent,consent_source,consent_date\r\nlead@example.invalid,Instagram,2025-05-01,"social, ads",yes,no,Form,2025-05-01');
 const p=compileContactImport(rows[0],[{key:"interest",label:"Interest",type:"text"}])(rows[1],empty);
 assert.equal(p.custom.interest,"social, ads");assert.equal(p.source,"Instagram");assert.equal(p.created_at,"2025-05-01T00:00:00Z");assert.equal(p.email_opt_out,false);assert.equal(p.sms_opt_out,true);assert.equal(p.whatsapp_opt_out,true);assert.equal(p.marketing_consent.whatsapp.status,"declined");
});
test("unconfirmed imports are suppressed; WhatsApp consent never enables SMS",()=>{
 const plan=compileContactImport(["email","whatsapp_consent","consent_source","consent_date"],[]);
 const p=plan(["x@example.invalid","yes","Synthetic form","2026-01-01"],empty);
 assert.equal(p.email_opt_out,true);assert.equal(p.sms_opt_out,true);assert.equal(p.whatsapp_opt_out,false);
 assert.throws(()=>plan(["x@example.invalid","yes","",""],empty),/requires evidence/);
});
test("malformed CSV, unknown mappings, conflicting headers and impossible dates are refused",()=>{
 assert.throws(()=>parseContactCsv('"unterminated'),/quote/);
 assert.throws(()=>compileContactImport(["email","email"],[]),/Duplicate/);
 assert.throws(()=>compileContactImport(["email","custom.unknown"],[]),/Unknown/);
 assert.throws(()=>compileContactImport(["email","date added"],[])(["x@example.invalid","2026-02-31"],empty),/Invalid/);
});
test('task due offsets and explicit pipeline names survive editor round trip',()=>{
 for(const line of ['create_task: Call lead | 0 | contact_owner','create_opportunity: Lead | 0 | Contacted | Marketing','move_stage: Engaged | Marketing']) assert.deepEqual(parseSteps(stepsToText(parseSteps(line))),parseSteps(line));
});
