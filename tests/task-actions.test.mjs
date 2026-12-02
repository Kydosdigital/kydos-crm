import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as dates from "../lib/task-dates.ts";

const workspace = "11111111-1111-4111-8111-111111111111";
const otherWorkspace = "22222222-2222-4222-8222-222222222222";
const actor = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const assignee = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

// Execute the actual actions, role guards and assignee lookup with only the Next/Supabase
// boundaries replaced. No real credentials, database writes or external providers are used.
function harness(role = "member", options = {}) {
  const state = {
    rows: [], revalidated: [], membershipError: false, writeError: false,
    workspaces: [{ id: workspace }],
    members: [{ workspace_id: workspace, user_id: actor, role }, { workspace_id: workspace, user_id: assignee, role: "member" }],
    ...options,
  };
  const redirect = (url) => { throw new Error(`redirect:${decodeURIComponent(url)}`); };
  const db = {
    auth: { getUser: async () => ({ data: { user: state.noUser ? null : { id: actor } } }) },
    from(table) {
      const filters = [];
      let update;
      const query = {
        select() { return query; }, order() { return query; },
        eq(key, value) { filters.push([key, value]); return query; },
        update(value) { update = value; return query; },
        async insert(value) {
          if (state.writeError) return { error: { message: "private database error" } };
          state.rows.push(structuredClone(value));
          return { error: null };
        },
        result() {
          const records = table === "workspaces" ? state.workspaces : table === "workspace_members" ? state.members : state.rows;
          if (table === "workspace_members" && state.membershipError) return { data: null, error: { message: "query failed" } };
          const found = records.filter((r) => filters.every(([k, v]) => r[k] === v));
          if (update && state.writeError) return { data: null, error: { message: "private database error" } };
          if (update) found.forEach((r) => Object.assign(r, update));
          return { data: found, error: null };
        },
        async maybeSingle() { const result = query.result(); return { ...result, data: result.data?.[0] ?? null }; },
        then(resolve, reject) { return Promise.resolve(query.result()).then(resolve, reject); },
      };
      return query;
    },
  };
  const mocks = {
    "next/navigation": { redirect },
    "next/cache": { revalidatePath: (path) => state.revalidated.push(path) },
    "next/headers": { cookies: async () => ({ get: () => ({ value: state.cookie ?? workspace }) }) },
    "@/lib/supabase/server": { supabaseServer: async () => db },
    "@/lib/supabase/admin": { supabaseAdmin: () => db },
    "./supabase/server": { supabaseServer: async () => db },
    "./supabase/admin": { supabaseAdmin: () => db },
    "@/lib/task-dates": dates,
  };
  function load(path) {
    const loaded = { exports: {} };
    const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const requireMock = (id) => {
      if (id in mocks) return mocks[id];
      // Unrelated provider functions in the shared actions file must never be called.
      return new Proxy({}, { get: () => () => { throw new Error(`Unexpected dependency: ${id}`); } });
    };
    vm.runInNewContext("(function(require,module,exports){" + source + "\n})", { Error, Date, Intl })(requireMock, loaded, loaded.exports);
    return loaded.exports;
  }
  mocks["@/lib/workspace"] = load("../lib/workspace.ts");
  mocks["@/lib/task-assignee"] = load("../lib/task-assignee.ts");
  const actions = load("../app/actions.ts");
  return { state, create: load("../app/(app)/tasks/actions.ts").createBoardTask, assign: actions.assignTask, addContactTask: actions.addTask, toggle: actions.toggleTaskBoard };
}

function form(values = {}) {
  const fd = new FormData();
  for (const [key, value] of Object.entries({ title: "Isolated QA task", ...values })) fd.set(key, value);
  return fd;
}

for (const role of ["owner", "admin", "member"]) {
  test(`${role} creates a standalone task scoped to the active workspace`, async () => {
    const h = harness(role, { cookie: otherWorkspace });
    await assert.rejects(h.create(form({ assigned_to: assignee, due_at: "2026-07-02T09:30", workspace_id: otherWorkspace })), /redirect:\/tasks\?created=1/);
    assert.deepEqual(h.state.rows, [{ workspace_id: workspace, contact_id: null, title: "Isolated QA task", due_at: "2026-07-02T08:30:00.000Z", assigned_to: assignee }]);
    assert.deepEqual(h.state.revalidated, ["/tasks"]);
  });
}

for (const role of ["client", "unknown"]) {
  test(`${role} cannot create or assign tasks through the server actions`, async () => {
    const h = harness(role);
    await assert.rejects(h.create(form()), /view only/);
    await assert.rejects(h.assign(form({ id: "task", user_id: assignee })), /view only/);
    assert.equal(h.state.rows.length, 0);
  });
}

test("missing user, membership query failure and unassigned account fail closed", async () => {
  for (const options of [{ noUser: true }, { membershipError: true }, { members: [] }, { workspaces: [] }]) {
    const h = harness("member", options);
    await assert.rejects(h.create(form()), /redirect:/);
    assert.equal(h.state.rows.length, 0);
  }
});

test("cross-workspace, client and unknown-role assignees are rejected on create and reassignment", async () => {
  for (const membership of [
    { workspace_id: otherWorkspace, role: "member" },
    { workspace_id: workspace, role: "client" },
    { workspace_id: workspace, role: "unknown" },
  ]) {
    const h = harness();
    Object.assign(h.state.members[1], membership);
    await assert.rejects(h.create(form({ assigned_to: assignee })), /staff member of this workspace/);
    await assert.rejects(h.assign(form({ id: "task", user_id: assignee })), /staff member of this workspace/);
    assert.equal(h.state.rows.length, 0);
  }
});

test("optional due date and assignee persist as null", async () => {
  const h = harness();
  await assert.rejects(h.create(form()), /created=1/);
  assert.equal(h.state.rows[0].assigned_to, null);
  assert.equal(h.state.rows[0].due_at, null);
});

test("invalid titles, dates and assignees do not insert a task", async () => {
  for (const values of [{ title: " " }, { title: "x".repeat(241) }, { due_at: "2026-02-30T09:00" }, { due_at: "2026-03-29T01:30" }, { assigned_to: "invalid" }]) {
    const h = harness();
    await assert.rejects(h.create(form(values)), /redirect:\/tasks\?error=/);
    assert.equal(h.state.rows.length, 0);
    assert.equal(h.state.revalidated.length, 0);
  }
});

test("database insert errors produce safe feedback and no success", async () => {
  const h = harness("member", { writeError: true });
  await assert.rejects(h.create(form()), /Could not create task\. Please try again/);
  assert.deepEqual(h.state.revalidated, []);
});

test("assignment and unassignment persist only on a task in the active workspace", async () => {
  const h = harness();
  h.state.rows.push({ id: "local", workspace_id: workspace, assigned_to: null }, { id: "foreign", workspace_id: otherWorkspace, assigned_to: null });
  await h.assign(form({ id: "local", user_id: assignee }));
  assert.equal(h.state.rows[0].assigned_to, assignee);
  await h.assign(form({ id: "local", user_id: "" }));
  assert.equal(h.state.rows[0].assigned_to, null);
  await assert.rejects(h.assign(form({ id: "foreign", user_id: assignee })), /Could not assign task/);
  assert.equal(h.state.rows[1].assigned_to, null);
});

test("assignment write errors are visible instead of falsely reporting success", async () => {
  const h = harness("member", { writeError: true });
  await assert.rejects(h.assign(form({ id: "local", user_id: assignee })), /Could not assign task/);
  assert.deepEqual(h.state.revalidated, []);
});


test("contact-linked task preserves London summer time in UTC", async () => {
  const h = harness();
  h.state.rows.push({ id: "qa-contact", workspace_id: workspace });
  await h.addContactTask(form({ contact_id: "qa-contact", due_at: "2026-07-02T09:30" }));
  assert.equal(h.state.rows.length, 2);
  assert.equal(h.state.rows[1].due_at, "2026-07-02T08:30:00.000Z");
  assert.equal(h.state.rows[1].contact_id, "qa-contact");
  assert.deepEqual(h.state.revalidated, ["/contacts/qa-contact"]);
});

test("contact-linked task rejects nonexistent London DST time without inserting", async () => {
  const h = harness();
  h.state.rows.push({ id: "qa-contact", workspace_id: workspace });
  await assert.rejects(h.addContactTask(form({ contact_id: "qa-contact", due_at: "2026-03-29T01:30" })), /clocks change/);
  assert.equal(h.state.rows.length, 1);
});

test("contact-linked task reports failed inserts without claiming success", async () => {
  const h = harness("member", { writeError: true });
  h.state.rows.push({ id: "qa-contact", workspace_id: workspace });
  await assert.rejects(h.addContactTask(form({ contact_id: "qa-contact" })), /Could not create task/);
  assert.equal(h.state.rows.length, 1);
  assert.deepEqual(h.state.revalidated, []);
});

test("completed standalone tasks can be reopened through workspace-scoped board action", async () => {
  const h = harness();
  h.state.rows.push({ id: "standalone", workspace_id: workspace, contact_id: null, done: true });
  await h.toggle(form({ id: "standalone", done: "false" }));
  assert.equal(h.state.rows[0].done, false);
  assert.deepEqual(h.state.revalidated, ["/tasks"]);
});

test("task completion cannot modify a different workspace task", async () => {
  const h = harness();
  h.state.rows.push({ id: "foreign", workspace_id: otherWorkspace, contact_id: null, done: true });
  await assert.rejects(h.toggle(form({ id: "foreign", done: "false" })), /Could not update task/);
  assert.equal(h.state.rows[0].done, true);
});

test("read-only clients cannot reopen completed tasks", async () => {
  const h = harness("client");
  h.state.rows.push({ id: "local", workspace_id: workspace, done: true });
  await assert.rejects(h.toggle(form({ id: "local", done: "false" })), /view only/);
  assert.equal(h.state.rows[0].done, true);
});

test("task board offers a staff-only completed task reopen control", () => {
  const page = readFileSync(new URL("../app/(app)/tasks/page.tsx", import.meta.url), "utf8");
  assert.match(page, /\.eq\("workspace_id", ws\.id\)\.eq\("done", true\)/);
  assert.match(page, /role !== "client" && \(completedTasks \?\? \[\]\)\.length > 0/);
  assert.match(page, /name="done" value="false"/);
  assert.match(page, /Recently completed tasks/);
});
