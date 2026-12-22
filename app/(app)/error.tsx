"use client";

import { useEffect } from "react";
import { Page, PageHeader, Alert } from "@/components/ui";

/**
 * Shown when a page or a server action in the signed-in app fails, for example when a save, delete or
 * toggle could not be written. It keeps the sidebar, says plainly that the change did not happen, and
 * offers a retry. Production builds hide the underlying message, so nothing internal is shown here.
 */
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  const digest = typeof error === "object" && error && "digest" in error ? String((error as { digest?: unknown }).digest ?? "") : "";
  return (
    <Page width="narrow">
      <PageHeader title="That didn't work" description="Something went wrong. If you were saving a change, it was not saved." />
      <Alert tone="danger">
        Go back to the page and try the change again. If it keeps happening, check whether the change is there before repeating it, and quote the reference when reporting it.{digest && <> Reference: <code>{digest}</code></>}
      </Alert>
      <div className="mt-5 flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary" onClick={() => retry()}>Back to the page</button>
      </div>
    </Page>
  );
}
