import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const layout = readFileSync(new URL("../app/(app)/layout.tsx", import.meta.url), "utf8");
const drawer = readFileSync(new URL("../components/shell/responsive-sidebar.tsx", import.meta.url), "utf8");
const ui = readFileSync(new URL("../components/ui/index.tsx", import.meta.url), "utf8");
const nav = readFileSync(new URL("../components/shell/sidebar-nav.tsx", import.meta.url), "utf8");

test("the app shell no longer reserves a fixed 248px column on phones", () => {
  assert.doesNotMatch(layout, /<aside className="sticky top-0 flex h-screen w-\[248px\]/);
  assert.match(layout, /<ResponsiveSidebar brand=/);
  assert.match(layout, /flex min-h-screen flex-col md:flex-row/);
});

test("the drawer toggle is a labelled button that reports and controls its state", () => {
  assert.match(drawer, /aria-expanded=\{open\}/);
  assert.match(drawer, /aria-controls="app-sidebar"/);
  assert.match(drawer, /id="app-sidebar"/);
  assert.match(drawer, /<span className="sr-only">Menu<\/span>/);
  assert.match(drawer, /<span className="sr-only">Close menu<\/span>/);
});

test("a closed drawer is removed from the tab order on phones and always shown on desktop", () => {
  assert.match(drawer, /max-md:invisible max-md:-translate-x-full/);
  assert.match(drawer, /md:translate-x-0/);
  assert.match(drawer, /md:hidden/);
});

test("the drawer closes on Escape, on navigation and on a tap outside", () => {
  assert.match(drawer, /e\.key === "Escape"/);
  assert.match(drawer, /openOn === pathname/);
  assert.match(drawer, /closest\("a"\)/);
  assert.match(drawer, /fixed inset-0 z-30 bg-black\/45 md:hidden" onClick=/);
});

test("page gutters shrink on small screens", () => {
  assert.match(ui, /px-4 pb-16 pt-5 sm:px-6 md:px-8 md:pt-7/);
});

test("sidebar group labels use the full muted colour (4.5:1 contrast)", () => {
  assert.doesNotMatch(nav, /text-side-muted\/75/);
});
