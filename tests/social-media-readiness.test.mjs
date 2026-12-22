import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const read = (path) => readFileSync(new URL("../"+path, import.meta.url), "utf8");
const sql = read("supabase/migrations/20261221140000_atomic_post_media.sql");

test("readiness requires storage object, MIME and actual byte count under invoker RLS",()=>{
 assert.match(sql,/ready_media_assets with \(security_invoker = true\)/);
 assert.match(sql,/o\.bucket_id = 'crm-media' and o\.name = a\.object_path/);
 assert.match(sql,/o\.metadata->>'size' = a\.size_bytes::text/);
 assert.match(sql,/lower\(o\.metadata->>'mimetype'\) = a\.mime_type/);
 assert.match(sql,/revoke all on public\.ready_media_assets from public, anon, authenticated/);
});
test("direct and atomic attachments reject incomplete or unrelated media",()=>{
 assert.match(sql,/from public\.ready_media_assets m\s+where m\.id = new\.asset_id and m\.workspace_id = new\.workspace_id/);
 assert.match(sql,/before insert or update of asset_id,workspace_id on public\.post_media/);
 assert.match(sql,/from public\.ready_media_assets m where m\.id=a\.id and m\.workspace_id=p_workspace/);
});
test("every consumer uses ready media rather than unverified registration",()=>{
 for(const path of ["app/(app)/media/page.tsx","app/(app)/calendar/page.tsx","app/f/cal/[token]/page.tsx"]){
 const src=read(path);
 assert.match(src,/\.from\("ready_media_assets"\)/);
 assert.doesNotMatch(src,/\.from\("media_assets"\)\.select/);
 }
});
test("browser only reports success after readiness verification",()=>{
 const src=read("app/(app)/media/upload.tsx");
 assert.match(src,/\.from\("ready_media_assets"\).*\.eq\("workspace_id",workspace\)\.eq\("id",id\)/);
 assert.match(src,/if\(ready&&!verification\)\{count\+\+;\}/);
});

test("storage policy binds outer object name, not the inner asset display name",()=>{
 assert.match(sql,/a\.object_path = storage\.objects\.name and public\.is_staff/);
 assert.match(sql,/a\.object_path = storage\.objects\.name and public\.is_member/);
 assert.doesNotMatch(sql,/a\.object_path = name and/);
 assert.match(sql,/crm_media_insert_boundary on storage\.objects as restrictive/);
 assert.match(sql,/crm_media_read_boundary on storage\.objects as restrictive/);
});
