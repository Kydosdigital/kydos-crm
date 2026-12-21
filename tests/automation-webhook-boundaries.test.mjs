import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {isPublicWebhookIPv4,validateWebhookUrl,resolveWebhookTarget,pinnedWebhookOptions} from "../lib/automationWebhook.ts";
const host="hooks.example.invalid";
const url="https://"+host+"/receive?kind=automation";
test("outbound automation is closed by default and requires an exact allowlisted DNS name",()=>{
  assert.throws(()=>validateWebhookUrl(url,""),/not approved/);
  assert.throws(()=>validateWebhookUrl(url,"example.invalid"),/not approved/);
  assert.equal(validateWebhookUrl(url,host).hostname,host);
});
test("only normal HTTPS port and no URL credentials or fragment",()=>{
  for(const raw of ["http://"+host,"https://"+host+":8443","https://user:password@"+host,"https://"+host+"#fragment"]) assert.throws(()=>validateWebhookUrl(raw,host),/not approved/);
});
test("nonpublic or unsupported address ranges fail closed",()=>{
  for(const ip of ["0.0.0.0","10.0.0.1","127.0.0.1","100.64.0.1","169.254.0.1","172.16.0.1","192.168.0.1","192.0.2.1","198.18.0.1","198.51.100.1","203.0.113.1","224.0.0.1","::1","2001:db8::1","not-an-ip"]) assert.equal(isPublicWebhookIPv4(ip),false,ip);
  assert.equal(isPublicWebhookIPv4("8.8.8.8"),true);
});
test("no DNS resolution for unapproved endpoints",async()=>{
  let called=false;
  await assert.rejects(resolveWebhookTarget(url,"",async()=>{called=true;return ["8.8.8.8"]}),/not approved/);
  assert.equal(called,false);
});
test("all resolved IPv4 addresses must be public",async()=>{
  await assert.rejects(resolveWebhookTarget(url,host,async()=>["8.8.8.8","10.10.0.1"]),/DNS target/);
  await assert.rejects(resolveWebhookTarget(url,host,async()=>[]),/DNS target/);
});
test("request pins validated address while retaining TLS and original host",async()=>{
  const target=await resolveWebhookTarget(url,host,async()=>["8.8.8.8"]);
  const payload='{"synthetic":true}';
  const options=pinnedWebhookOptions(target,payload,"test-signing-secret");
  assert.equal(options.hostname,"8.8.8.8");
  assert.equal(options.servername,host);
  assert.equal(options.rejectUnauthorized,true);
  assert.equal(options.agent,false);
  assert.equal(options.port,443);
  assert.equal(options.path,"/receive?kind=automation");
  assert.equal(options.headers.Host,host);
  assert.equal(options.headers["X-Kydos-Signature"],createHmac("sha256","test-signing-secret").update(payload).digest("hex"));
});
