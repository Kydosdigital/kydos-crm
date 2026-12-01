# Standalone task board release

PR #42 extends the existing task board. The follow-up fixes validate London calendar times,
reject nonexistent and repeated DST hours with explicit feedback, group Today in London,
restrict creation and reassignment to staff in the active workspace, and hide mutation
controls from clients. Assignment failures are visible; creation redirects to a success notice.

## Automated evidence

Run `node --test tests/*.test.mjs`, the CI lint/type-generation/TypeScript steps, and
`npm run build`. CI runs all regression tests on every PR. Task action tests execute the
real action, role guard and assignee validation modules with mocked Next/Supabase boundaries.
They prove application behavior under those controlled responses, not production RLS or
browser persistence. Date tests include both 2026 London clock changes and London midnight.

## Required live acceptance

Use only the existing dedicated test workspace `9cf9943f-27d9-4dd8-a7c3-274a1e04fbba`.
Rotate the QA password through supported Supabase Auth administration before use. Preserve
member-only membership and verify no active external automations before synthetic mutations.
Keep passwords, tokens, session state and service keys outside Git and evidence artifacts.

- Owner/admin and QA member: create an unassigned standalone task, then one assigned to a
  valid workspace staff account. Confirm `contact_id = null`, exact workspace, title and
  UTC `due_at` in production; refresh the board and verify persistence.
- Test 2 December 2026 09:30 London, 2 July 2027 09:30 London and both clock-change edge
  cases. Invalid/ambiguous dates must display feedback and create no task.
- Attempt forged create and reassignment requests as client/unassigned accounts and with
  another workspace's task/assignee IDs. Verify denial and unchanged rows in both workspaces.
- Complete/reopen synthetic tasks and verify open-board filtering, assignment/unassignment,
  London grouping, and correct status after refresh. Existing contact-linked tasks must work.
- Check database failure feedback without leaking database details. Verify labels and modal
  keyboard controls in the browser. Capture exact deployed SHA and fixture IDs with outcomes.

Do not mark UAT-029 Passed until all relevant criteria have live evidence. Independent
review, required checks on the merge candidate and protected merge remain required.
After production deployment is READY at the merge SHA, rerun the live checks before closing
superseded PR #9. Do not enable signup PR #40 as part of this task-board release.

## Rollback

This PR has no migration or provider sends. Revert the protected merge through a reviewed
PR if needed; verify the resulting main SHA is deployed. Preserve synthetic task records
until evidence is reconciled. Any later cleanup must use exact IDs and workspace scope.
