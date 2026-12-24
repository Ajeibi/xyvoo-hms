import type { Metadata } from "next";
import { HmsPageHeader } from "@/components/hms/hms-ui";
import { eventsShell } from "@/components/hms/events/EventsShell";
import { NewEventClient } from "@/components/hms/events/NewEventClient";
import { customerPicks } from "@/lib/hms/events/page";
import { loadHalls, loadPackages } from "@/lib/hms/events/spaces";

export const metadata: Metadata = { title: "New event booking" };

export default async function NewEventPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ date?: string; hall?: string }> }) {
  const [{ slug }, q] = await Promise.all([params, searchParams]);
  return eventsShell(slug, ["events"], async ({ ctx, access }) => {
    const [halls, packages, customers] = await Promise.all([loadHalls(ctx.db, ctx.tenantId), loadPackages(ctx.db, ctx.tenantId), customerPicks(ctx)]);
    return (
      <>
        <HmsPageHeader eyebrow={access.roleLabel} meaning="guests" title="New event booking" description="Take the details while you are with the customer. The calendar is checked as you type." />
        <NewEventClient slug={slug} halls={halls} packages={packages} customers={customers} timeZone={ctx.timeZone} holdDays={ctx.settings.holdDays} start={{ hallId: typeof q.hall === "string" ? q.hall : undefined, date: /^\d{4}-\d{2}-\d{2}$/.test(String(q.date)) ? q.date : undefined }} />
      </>
    );
  });
}
