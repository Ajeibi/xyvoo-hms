import type { Metadata } from "next";
import { eventsShell } from "@/components/hms/events/EventsShell";
import { EventClient } from "@/components/hms/events/EventClient";
import { loadEventView } from "@/lib/hms/events/view";

export const metadata: Metadata = { title: "Event booking" };

export default async function EventPage({ params, searchParams }: { params: Promise<{ slug: string; eventId: string }>; searchParams: Promise<{ tab?: string }> }) {
  const [{ slug, eventId }, q] = await Promise.all([params, searchParams]);
  return eventsShell(slug, ["events", "events-money"], async (page) => <EventClient slug={slug} view={await loadEventView(page, eventId)} tab={typeof q.tab === "string" ? q.tab : ""} role={page.access.roleLabel} />);
}
