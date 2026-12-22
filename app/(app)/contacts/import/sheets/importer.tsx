"use client";

import { useState, useTransition } from "react";
import { FileSpreadsheet, Upload } from "lucide-react";
import { Alert, Card, Field } from "@/components/ui";
import { importSheet, loadSheetTabs, pickerCredentials, previewSheet } from "./actions";

type Selection = { action: string; docs?: { id: string }[] };
type PickerBuilder = {
  addView: (view: unknown) => PickerBuilder;
  setOAuthToken: (token: string) => PickerBuilder;
  setDeveloperKey: (key: string) => PickerBuilder;
  setAppId: (id: string) => PickerBuilder;
  setOrigin: (origin: string) => PickerBuilder;
  setCallback: (callback: (data: Selection) => void) => PickerBuilder;
  build: () => { setVisible: (open: boolean) => void };
};
type PickerWindow = Window & {
  gapi?: { load: (module: string, options: { callback: () => void; onerror: () => void; ontimeout: () => void; timeout: number }) => void };
  google?: { picker?: { PickerBuilder: new () => PickerBuilder; DocsView: new () => { setMimeTypes: (mime: string) => unknown } } };
};

let loadingPicker: Promise<NonNullable<NonNullable<PickerWindow["google"]>["picker"]>> | undefined;

function getPicker() {
  loadingPicker ??= new Promise<NonNullable<NonNullable<PickerWindow["google"]>["picker"]>>((resolve, reject) => {
    const browser = window as PickerWindow;
    const fail = () => {
      window.clearTimeout(timer);
      reject(new Error("Google Picker could not load."));
    };
    const timer = window.setTimeout(fail, 15000);
    function load() {
      if (!browser.gapi) return fail();
      browser.gapi.load("picker", { callback: () => {
        const picker = browser.google?.picker;
        if (!picker) return fail();
        window.clearTimeout(timer);
        resolve(picker);
      }, onerror: fail, ontimeout: fail, timeout: 10000 });
    }
    if (browser.gapi) load();
    else {
      const script = document.createElement("script");
      script.src = "https://apis.google.com/js/api.js";
      script.onload = load;
      script.onerror = fail;
      document.head.append(script);
    }
  }).catch((error: unknown) => {
    loadingPicker = undefined;
    throw error;
  });
  return loadingPicker;
}

type Preview = Extract<Awaited<ReturnType<typeof previewSheet>>, { rows: unknown }>;

export function SheetsImporter({ workspaceId }: { workspaceId: string }) {
  const [sheet, setSheet] = useState<{ id: string; title: string; tabs: string[] }>();
  const [tab, setTab] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ imported: number; duplicates: number; invalid: number }>();
  const [running, start] = useTransition();

  function run(action: () => Promise<void>) {
    setError("");
    start(async () => {
      try { await action(); } catch { setError("Something went wrong. Try again."); }
    });
  }

  function choose() {
    run(async () => {
      const credentials = await pickerCredentials(workspaceId);
      if (!credentials.config) return setError(credentials.error);
      const { config, token } = credentials;
      const picker = await getPicker();
      const view = new picker.DocsView();
      view.setMimeTypes("application/vnd.google-apps.spreadsheet");
      new picker.PickerBuilder().addView(view).setAppId(config.appId).setDeveloperKey(config.key)
        .setOAuthToken(token).setOrigin(window.location.origin).setCallback((data) => {
          if (data.action === "error") setError("Google Picker could not open. Try again.");
          const id = data.action === "picked" ? data.docs?.[0]?.id : undefined;
          if (!id) return;
          run(async () => {
            setPreview(undefined);
            setDone(undefined);
            const result = await loadSheetTabs(workspaceId, id);
            if (!result.sheet) return setError(result.error);
            setSheet({ id, ...result.sheet });
            setTab(result.sheet.tabs[0]);
          });
        }).build().setVisible(true);
    });
  }

  return (
    <Card>
      <div className="flex flex-col gap-4" aria-busy={running}>
        <p className="text-sm text-muted">Use up to 500 rows. Put Email or Phone in the first row. You can also include Name, First Name, Last Name and Company.</p>
        <button type="button" disabled={running} className="btn self-start" onClick={choose}><FileSpreadsheet aria-hidden />{sheet ? "Choose another spreadsheet" : "Choose a spreadsheet"}</button>
        {sheet && (
          <>
            <Field label={sheet.title} hint="Worksheet to import">
              <select className="input" aria-label="Worksheet" value={tab} disabled={running} onChange={(event) => {
                setTab(event.target.value);
                setPreview(undefined);
                setDone(undefined);
              }}>
                {sheet.tabs.map((name) => <option key={name}>{name}</option>)}
              </select>
            </Field>
            <button type="button" className="btn btn-primary self-start" disabled={running} onClick={() => run(async () => {
              setPreview(undefined);
              setDone(undefined);
              const result = await previewSheet(workspaceId, sheet.id, tab);
              if (!result.rows) return setError(result.error);
              setPreview(result);
            })}>Check for duplicates</button>
          </>
        )}
        {running && <p role="status" className="text-sm text-muted">Working with Google Sheets…</p>}
        {error && <Alert tone="danger">{error}</Alert>}
        {done && <Alert tone="success">Imported {done.imported}. Skipped {done.duplicates} duplicates and {done.invalid} invalid rows.</Alert>}
        {sheet && preview && (
          <>
            <p className="text-sm text-ink">{preview.readyRows.length} ready to import · {preview.rows.length - preview.readyRows.length} to skip</p>
            {preview.rows.length > 0 && <div className="max-h-80 overflow-auto rounded-lg border border-line">
              <table className="table"><thead><tr><th>Row</th><th>Contact</th><th>Status</th></tr></thead><tbody>
                {preview.rows.map((row) => <tr key={row.number}><td>{row.number}</td><td>{row.label ?? "—"}</td><td>{row.status}</td></tr>)}
              </tbody></table>
            </div>}
            {preview.readyRows.length > 0 && (
              <button type="button" className="btn btn-primary self-start" disabled={running} onClick={() => run(async () => {
                const result = await importSheet(workspaceId, sheet.id, tab, preview.readyRows, preview.proof);
                setPreview(undefined);
                if (result.imported === undefined) return setError(result.error);
                setDone(result);
              })}><Upload aria-hidden />Import {preview.readyRows.length} leads</button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
