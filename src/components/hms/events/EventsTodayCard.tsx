import Link from "next/link";
import { CalendarDays } from "lucide-react";
import { HmsCard, hmsButton } from "@/components/hms/hms-ui";
import type { eventsAtAGlance } from "@/lib/hms/events/reports";
import { nairaEvent } from "@/lib/hms/events/shared";

/** Halls and events on the hotel dashboard: what is on, what is held and what is late. */
export function EventsTodayCard({ slug, glance: g }: { slug: string; glance: Awaited<ReturnType<typeof eventsAtAGlance>> }) {
  const facts: [string, string, boolean][] = [
    ["Today", String(g.today), false],
    ["Next 7 days", String(g.next7), false],
    ["Dates on hold", String(g.holds), false],
    ["Late payments", g.late ? `${g.late} (${nairaEvent(g.lateAmount)})` : "0", g.late > 0],
    ["Finished, not closed", String(g.toClose), g.toClose > 0],
  ];
  return (
    <HmsCard title="Halls & events" icon={CalendarDays} meaning="guests" actions={<Link href={`/hms/${slug}/events`} className={hmsButton.small}>All events</Link>}>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {facts.map(([label, value, warn]) => (
          <div key={label}><dt className="text-sm text-slate-600">{label}</dt><dd className={`text-lg font-semibold tabular-nums ${warn ? "text-amber-800" : "text-slate-900"}`}>{value}</dd></div>
        ))}
      </dl>
    </HmsCard>
  );
}
