import { Resolver } from "node:dns/promises";
import { request, type RequestOptions } from "node:https";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { createHmac } from "node:crypto";

/** Deliberately conservative: outbound automation integration accepts DNS names
 * on an operator-managed exact allowlist and public IPv4 only. No redirects. */
export function isPublicWebhookIPv4(address: string) {
  if (isIP(address)!==4) return false;
  const [a,b,c]=address.split(".").map(Number);
  return !(a===0 || a===10 || a===127 || a>=224
    || (a===100 && b>=64 && b<=127)
    || (a===169 && b===254) || (a===172 && b>=16 && b<=31)
    || (a===192 && (b===168 || b===0 || b===88)) // conservative special-use ranges
    || (a===192 && b===0 && c===2)
    || (a===198 && (b===18 || b===19 || b===51))
    || (a===203 && b===0 && c===113));
}

const DNS_NAME=/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export function validateWebhookUrl(raw: string, allowed: string) {
  let url: URL;
  try { url=new URL(raw); } catch { throw new Error("Invalid automation webhook URL."); }
  const host=url.hostname.toLowerCase();
  const allow=new Set(allowed.split(",").map(v=>v.trim().toLowerCase()).filter(v=>DNS_NAME.test(v)&&!isIP(v)));
  if (url.protocol!=="https:" || url.port && url.port!=="443" || url.username || url.password || url.hash
      || !DNS_NAME.test(host) || isIP(host) || !allow.has(host)) throw new Error("Automation webhook host is not approved.");
  return url;
}

export async function resolveWebhookTarget(raw: string, allowed: string, resolve4: (host:string)=>Promise<string[]>) {
  const url=validateWebhookUrl(raw,allowed);
  const addresses=await resolve4(url.hostname);
  if (!addresses.length || addresses.some(ip=>!isPublicWebhookIPv4(ip))) throw new Error("Automation webhook DNS target is not approved.");
  return {url,address:addresses[0]};
}

/** Pin the actual connection to the validated DNS result; retain the original
 * hostname for TLS certificate verification, SNI and the HTTP Host header.
 * No connection reuse, DNS lookup, redirects or response-body buffering. */
export function pinnedWebhookOptions(target:{url:URL;address:string},payload:string,secret:string):RequestOptions {
  if (!secret || !isPublicWebhookIPv4(target.address)) throw new Error("Automation webhook configuration invalid.");
  return {
    protocol:"https:",hostname:target.address,port:443,path:target.url.pathname+target.url.search,
    method:"POST",family:4,agent:false,servername:target.url.hostname,rejectUnauthorized:true,
    checkServerIdentity:(_host,cert)=>checkServerIdentity(target.url.hostname,cert),
    signal:AbortSignal.timeout(10_000),
    headers:{"Host":target.url.hostname,"Content-Type":"application/json","Content-Length":Buffer.byteLength(payload),
      "X-Kydos-Signature":createHmac("sha256",secret).update(payload).digest("hex")},
  };
}

export async function sendAutomationWebhook(raw:string,payload:string) {
  const allowed=process.env.AUTOMATION_WEBHOOK_ALLOWED_HOSTS??"";
  const secret=process.env.CRON_SECRET;
  if (!secret) throw new Error("Automation webhook signing is not configured.");
  const resolver=new Resolver({timeout:2000,tries:1});
  const target=await resolveWebhookTarget(raw,allowed,host=>resolver.resolve4(host));
  const options=pinnedWebhookOptions(target,payload,secret);
  await new Promise<void>((resolve,reject)=>{
    const req=request(options,res=>{
      const status=res.statusCode??0;
      // The provider status is sufficient; never follow redirects or retain body.
      res.destroy();
      if(status>=200&&status<300) resolve();
      else reject(new Error("Automation webhook was not accepted."));
    });
    req.on("error",()=>reject(new Error("Automation webhook outcome uncertain; review before retrying.")));
    req.end(payload);
  });
}
