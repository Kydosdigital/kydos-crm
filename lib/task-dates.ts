const london = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function londonParts(date: Date) {
  const parts = Object.fromEntries(london.formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

/** A wall-clock time must resolve to exactly one London instant. Never silently shift DST gaps/folds. */
export function taskDueAt(local: string): string | null {
  if (!local) return null;
  const invalid = "Choose a valid due date and time";
  if (!/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) throw new Error(invalid);
  const wall = new Date(`${local}:00Z`);
  if (!Number.isFinite(wall.getTime()) || wall.toISOString().slice(0, 16) !== local) throw new Error(invalid);
  const offsets = new Set<number>();
  for (const delta of [-864e5, 0, 864e5]) {
    const sample = new Date(wall.getTime() + delta);
    offsets.add(new Date(`${londonParts(sample)}Z`).getTime() - sample.getTime());
  }
  const matches = [...offsets].map((offset) => new Date(wall.getTime() - offset))
    .filter((candidate) => londonParts(candidate) === `${local}:00`);
  if (matches.length === 0) throw new Error("That London time does not exist because the clocks change. Choose another time");
  if (matches.length > 1) throw new Error("That London time occurs twice because the clocks change. Choose a time outside the repeated hour");
  return matches[0].toISOString();
}

export function taskDueGroup(dueAt: string | null, now: number) {
  if (!dueAt) return "Later or no date";
  const due = new Date(dueAt);
  if (due.getTime() < now) return "Overdue";
  if (londonParts(due).slice(0, 10) === londonParts(new Date(now)).slice(0, 10)) return "Today";
  return due.getTime() <= now + 7 * 864e5 ? "This week" : "Later or no date";
}
