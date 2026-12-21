import {readFileSync} from "node:fs";
import {test} from "node:test";
import assert from "node:assert/strict";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
const sql=read("supabase/migrations/20261221140000_atomic_post_media.sql"),worker=read("lib/meta-publish.ts");
test("publishing separately disabled, admin and origin protected",()=>{
 assert.match(worker,/META_PUBLISHING_EXECUTION_ENABLED==="true"/);
 const route=read("app/api/social/meta/queue/route.ts");
 assert.match(route,/!s\|\|!sameOrigin/);
 assert.match(route,/if\(!publishingConfig\(\)\)return new Response\("Publishing disabled"/);
 assert.match(sql,/status='approved' for update/);
 assert.match(sql,/Post already dispatched/);
});
test("claim is atomic, unknown outcomes not retried",()=>{
 assert.match(sql,/for update of j skip locked/);
 assert.match(sql,/status='unknown',last_error='Worker interrupted/);
 assert.match(worker,/publicAttempted\?"unknown":"failed"/);
 assert.match(sql,/p_status not in \('succeeded','failed','unknown','waiting'\)/);
 assert.match(sql,/status<>'published'/);
});
test("only ready private media signed, supported publish types and separate credentials",()=>{
 assert.match(sql,/public.ready_media_assets/);
 assert.match(sql,/Instagram pilot requires one JPEG/);
 assert.match(worker,/openToken\(config.key,workspace,platform,destination/);
 assert.match(worker,/\.from\("crm-media"\)\.createSignedUrl/);
 assert.match(worker,/await recheck\(\);publicAttempted=true/);
 assert.doesNotMatch(worker,/META_PAGE_TOKEN/);
});
test("Instagram container persisted before publish and wait bounded",()=>{
 assert.match(worker,/store_meta_container/);
 assert.match(worker,/status_code==="IN_PROGRESS"/);
 assert.match(worker,/attempts<6/);
 assert.match(worker,/media_publish/);
 assert.match(sql,/provider_container_id is not null and attempts<6/);
});
