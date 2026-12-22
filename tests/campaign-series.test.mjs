import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const src=readFileSync(new URL("../app/actions.ts",import.meta.url),"utf8");
test("series release is admin-scoped and explicitly approved only in configured durable channel",()=>{
 const f=src.slice(src.indexOf("export async function controlCampaignSeries"));
 assert.match(f,/requireAdmin\(\)/);
 assert.match(f,/release_confirm.*!=="on"/);
 assert.ok(f.indexOf("if(!enabled)")<f.indexOf('rpc("transition_campaign_series"'));
 assert.match(f,/p_workspace:ws.id/);
});
