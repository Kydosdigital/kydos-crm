"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";

/**
 * The app sidebar. From the md breakpoint up it is the fixed column it has always been.
 * Below md it becomes an off-canvas drawer opened from a slim top bar, so phones get the whole
 * width for the page instead of losing 248px to navigation.
 *
 * The drawer closes on navigation (the open state is tied to the path it was opened on),
 * on Escape and on a tap outside it. While closed on a phone it is `invisible`, which takes its
 * links out of the tab order and the accessibility tree; on desktop it is always visible.
 * Visibility is only transitioned on the way out, so the drawer is focusable the moment it opens.
 */
export function ResponsiveSidebar({ brand, children }: { brand: ReactNode; children: ReactNode }) {
  const pathname = usePathname() ?? "";
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  function close(returnFocus = true) {
    setOpenOn(null);
    if (returnFocus) toggleRef.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpenOn(null); toggleRef.current?.focus(); } };
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; };
  }, [open]);

  return (
    <>
      <header className="app-side sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 bg-side-bg px-2 text-side-ink md:hidden">
        <button
          ref={toggleRef}
          type="button"
          aria-expanded={open}
          aria-controls="app-sidebar"
          onClick={() => setOpenOn(open ? null : pathname)}
          className="flex h-10 w-10 items-center justify-center rounded-lg text-side-ink hover:bg-side-hover"
        >
          <Menu className="h-5 w-5" aria-hidden />
          <span className="sr-only">Menu</span>
        </button>
        {brand}
      </header>
      {open && <div aria-hidden className="fixed inset-0 z-30 bg-black/45 md:hidden" onClick={() => close(false)} />}
      <aside
        id="app-sidebar"
        aria-label="Sidebar"
        onClick={(e) => { if ((e.target as HTMLElement).closest("a")) setOpenOn(null); }}
        className={`app-side fixed inset-y-0 left-0 z-40 flex h-dvh w-[min(85vw,280px)] shrink-0 flex-col bg-side-bg text-side-ink shadow-2xl duration-200 md:sticky md:top-0 md:z-auto md:h-screen md:w-[248px] md:translate-x-0 md:shadow-none motion-reduce:transition-none ${open ? "translate-x-0 transition-transform" : "transition-[transform,visibility] max-md:invisible max-md:-translate-x-full"}`}
      >
        <button
          ref={closeRef}
          type="button"
          onClick={() => close()}
          className="absolute right-2 top-3 flex h-9 w-9 items-center justify-center rounded-lg text-side-muted hover:bg-side-hover hover:text-side-ink md:hidden"
        >
          <X className="h-4.5 w-4.5" aria-hidden />
          <span className="sr-only">Close menu</span>
        </button>
        {children}
      </aside>
    </>
  );
}
