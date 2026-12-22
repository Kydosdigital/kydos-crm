-- Preserve the historical 0038 definition exactly; this is a new follow-up.
-- Existing app enrolment, merges and worker updates use service-role paths.
-- A browser must not be able to clear a claim, reset step position or insert runs.
revoke insert, update, delete, truncate, references, trigger
  on public.automation_runs from public, anon, authenticated;
grant select, insert, update, delete on public.automation_runs to service_role;
-- Explicit privileges rather than relying on project-specific default grants.
grant select, insert, update, delete on public.stripe_events, public.retainer_paid_events to service_role;
grant execute on function public.retainer_mark_paid(uuid, text, timestamptz) to service_role;
