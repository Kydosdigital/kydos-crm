import { Alert, Card, CardTitle } from "@/components/ui";
import { upcomingGoogleAvailability } from "@/lib/google-workspace";
import { CalendarDays } from "lucide-react";

const format = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});

export async function GoogleAvailability({ workspaceId }: { workspaceId: string }) {
  let slots;
  try {
    slots = await upcomingGoogleAvailability(workspaceId);
  } catch {
    return <Alert tone="warning">Google Calendar availability couldn’t load. Try again or reconnect the account in Settings.</Alert>;
  }
  if (!slots) return null;
  return (
    <Card>
      <CardTitle icon={CalendarDays}>Google Calendar availability</CardTitle>
      {slots.length ? <ul className="flex flex-col gap-2 text-sm text-ink-2">
        {slots.map((slot) => (
          <li key={slot.start + slot.end}>Busy {format.formatRange(new Date(slot.start), new Date(slot.end))}</li>
        ))}
      </ul> : <p className="text-sm text-muted">No busy periods in the next 30 days.</p>}
    </Card>
  );
}
