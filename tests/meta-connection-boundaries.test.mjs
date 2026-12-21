import {readFileSync} from "node:fs";
import {test} from "node:test";
import assert from "node:assert/strict";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
const impl=read("lib/meta-connection.ts");
const sql=read("supabase/migrations/20261221130000_social_publishing_foundation.sql");
test("Meta pilot fails closed and authorises active workspace admins only",()=>{
 assert.match(impl,/META_PUBLISHING_ENABLED!=="true"/);
 assert.match(impl,/META_PUBLISHING_WORKSPACE_ID/);
 assert.match(read("lib/meta-session.ts"),/active.id!==config.workspace/);
 assert.match(read("lib/meta-session.ts"),/role!=="owner"&&role!=="admin"/);
 for(const path of ["start","select","disconnect"])assert.match(read("app/api/social/meta/"+path+"/route.ts"),/sameOrigin\(req,s.config\)/);
});
test("callback consumes matching state once and binds to workspace and user",()=>{
 const cb=read("app/api/social/meta/callback/route.ts");
 assert.match(cb,/equalState\(state,req.cookies.get/);
 assert.match(cb,/\.eq\("workspace_id",s.workspace\)\.eq\("user_id",s.user\)\.eq\("state_hash",stateHash\(state\)\)\.eq\("status","pending"\)/);
 assert.match(cb,/\.update\(\{status:"exchanging"\}\)/);
});
test("tokens are sealed with destination-bound associated data, never selected in UI",()=>{
 assert.match(impl,/createCipheriv\("aes-256-gcm"/);
 assert.match(impl,/cipher.setAAD\(aad\(ws,platform,id\)\)/);
 assert.match(impl,/decipher.setAuthTag/);
 const page=read("app/(app)/social-accounts/page.tsx");
 assert.doesNotMatch(page,/encrypted_token|access_token/);
 assert.match(page,/\.select\("id,platform,display_name"\)/);
});
test("atomic service-only selection protects global provider ownership",()=>{
 assert.match(sql,/unique\(platform,external_id\)/);
 assert.match(sql,/where public.social_accounts.workspace_id=p_workspace returning id into account/);
 assert.match(sql,/status='ready' and expires_at>now\(\) for update/);
 assert.match(sql,/revoke all on function public.meta_connect_complete.*from public,anon,authenticated/);
 assert.match(sql,/update public.social_account_credentials set encrypted_token=null where workspace_id=p_workspace and account_id=p_account/);
});

test("provider deletion is signed, replay-aware and removes secrets/identifiers",()=>{
 const signed=read("lib/meta-signed-request.ts");
 assert.match(signed,/createHmac\("sha256",secret\)/);
 assert.match(signed,/timingSafeEqual/);
 assert.match(signed,/data.algorithm!=="HMAC-SHA256"/);
 assert.match(sql,/on conflict\(request_hash\) do nothing returning confirmation_code/);
 assert.match(sql,/c.updated_at<=p_issued_at/);
 assert.match(sql,/external_id='deleted:'\|\|id::text/);
 assert.match(read("lib/meta-deletion.ts"),/verifyMetaSignedRequest/);
});

test("MFA is enforced on API routes which bypass the page proxy",()=>{
 assert.match(read("lib/meta-session.ts"),/getAuthenticatorAssuranceLevel/);
 assert.match(read("lib/meta-session.ts"),/aal.nextLevel==="aal2"&&aal.currentLevel!=="aal2"/);
});
