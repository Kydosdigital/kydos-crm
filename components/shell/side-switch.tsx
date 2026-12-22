"use client";

import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify); }; };
const read = () => (document.documentElement.dataset.side === "light" ? "light" : "charcoal");

/** Sidebar colour: charcoal (default) or light. Remembered on this device and applied before first paint by the root layout. */
export function SideSwitch() {
  const side = useSyncExternalStore(subscribe, read, () => "charcoal");

  function choose(next: "charcoal" | "light") {
    document.documentElement.dataset.side = next;
    try { localStorage.setItem("kydos-side", next); } catch { /* storage unavailable */ }
    listeners.forEach((notify) => notify());
  }

  return (
    <div role="group" aria-label="Sidebar colour" className="mx-3 mb-2 flex gap-0.5 rounded-control bg-side-hover p-0.5">
      {(["charcoal", "light"] as const).map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={side === option}
          onClick={() => choose(option)}
          className={`h-7 flex-1 rounded-[5px] text-[12px] font-semibold capitalize transition-colors ${side === option ? "bg-side-active text-white" : "text-side-muted hover:text-side-ink"}`}
        >
          {option}
        </button>
      ))}
    </div>
  );
}
