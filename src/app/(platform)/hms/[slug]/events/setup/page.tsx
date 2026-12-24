import type { Metadata } from "next";
import { HmsPageHeader } from "@/components/hms/hms-ui";
import { eventsShell } from "@/components/hms/events/EventsShell";
import { SetupClient } from "@/components/hms/events/SetupClient";
import { loadEventItems, loadHalls, loadPackages } from "@/lib/hms/events/spaces";

export const metadata: Metadata = { title: "Halls and prices" };

export default async function EventsSetupPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return eventsShell(slug, ["events-settings"], async ({ ctx, access }) => {
    const [halls, items, packages] = await Promise.all([loadHalls(ctx.db, ctx.tenantId), loadEventItems(ctx.db, ctx.tenantId), loadPackages(ctx.db, ctx.tenantId)]);
    return (
      <>
        <HmsPageHeader eyebrow={access.roleLabel} meaning="rooms" title="Halls and prices" description="The halls you let out, what they cost, the packages you sell and the rules for every event." />
        <SetupClient slug={slug} halls={halls} items={items} packages={packages} settings={ctx.settings} />
      </>
    );
  });
}
