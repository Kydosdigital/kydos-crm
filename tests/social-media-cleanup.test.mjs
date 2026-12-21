import {readFileSync} from "node:fs";
import {test} from "node:test";
import assert from "node:assert/strict";
const read=(p)=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
const sql=read("supabase/migrations/20261221140000_atomic_post_media.sql");
const worker=read("lib/media-cleanup.ts");
test("cleanup is disabled by default and needs one explicit UUID workspace",()=>{
 assert.match(worker,/mode!=="report"&&mode!=="apply"/);
 assert.match(worker,/MEDIA_CLEANUP_WORKSPACE_ID/);
 assert.match(worker,/!workspace\|\|!uuid.test\(workspace\)/);
 assert.match(read("app/api/cron/media-cleanup/route.ts"),/!secret\|\|req.headers.get\("authorization"\)/);
});
test("storage removes only after current decision, then verifies reconciliation",()=>{
 assert.match(worker,/media_cleanup_inspect/);
 assert.match(worker,/decision==="remove"[\s\S]*?\.remove\(\[row.object_path\]\)/);
 assert.match(worker,/media_cleanup_finish/);
 assert.doesNotMatch(sql,/delete from storage\.objects/i);
 assert.match(sql,/if d='remove' then return false/);
});
test("quarantine preserves unknown and referenced objects, leases are private",()=>{
 assert.match(sql,/for update of a skip locked/);
 assert.match(sql,/interval '24 hours'/);
 assert.match(sql,/interval '15 minutes'/);
 assert.match(sql,/post_media p where p.workspace_id=a.workspace_id and p.asset_id=a.id\) then 'retain'/);
 assert.match(sql,/else 'hold'/);
 assert.match(sql,/from public,anon,authenticated;/);
});
