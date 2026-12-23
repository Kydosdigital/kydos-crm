"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { NAV } from "./nav";

/**
 * Grouped navigation. Each section is its own panel that folds open and closed.
 * The section holding the current page is open unless the user closes it.
 */
export function SidebarNav({ counts = {}, hidden = [] }: { counts?: Record<string, number>; hidden?: string[] }) {
  const pathname = usePathname() ?? "";
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const isActive = (href: string) => pathname === href || pathname.startsWith(href + "/");

  return (
    <nav aria-label="Main" className="flex flex-col gap-1.5">
      {NAV.map((group, gi) => {
        const items = group.items.filter((i) => !hidden.includes(i.href));
        if (!items.length) return null;
        const open = !group.label || (chosen[group.label] ?? items.some((i) => isActive(i.href)));
        const waiting = items.reduce((n, i) => n + (counts[i.href] ?? 0), 0);
        const listId = `nav-group-${gi}`;
        return (
          <div key={group.label ?? gi} className="rounded-card border border-side-line bg-side-card p-1">
            {group.label && (
              <button
                type="button"
                aria-expanded={open}
                aria-controls={listId}
                onClick={() => setChosen((c) => ({ ...c, [group.label!]: !open }))}
                className="flex h-7 w-full items-center gap-2 rounded-control px-2 text-[12px] font-semibold text-side-label hover:bg-side-hover"
              >
                <span className="flex-1 text-left">{group.label}</span>
                {!open && waiting > 0 && <Count n={waiting} />}
                {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
              </button>
            )}
            <ul id={listId} hidden={!open} className="flex flex-col gap-px">
              {items.map(({ href, label, icon: Icon }) => {
                const active = isActive(href);
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      aria-current={active ? "page" : undefined}
                      className={`group flex h-8 items-center gap-2.5 rounded-control px-2 text-[13px] outline-offset-0 transition-colors ${active ? "bg-side-active font-semibold text-white" : "font-medium text-side-muted hover:bg-side-hover hover:text-side-ink"}`}
                    >
                      <Icon className={`h-4 w-4 shrink-0 ${active ? "" : "opacity-80 group-hover:opacity-100"}`} aria-hidden />
                      <span className="truncate">{label}</span>
                      {counts[href] > 0 && <span className="ml-auto"><Count n={counts[href]} /></span>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function Count({ n }: { n: number }) {
  return <span className="rounded-full bg-spark px-1.5 text-[10.5px] font-semibold leading-[18px] text-spark-ink tabular">{n > 99 ? "99+" : n}</span>;
}
