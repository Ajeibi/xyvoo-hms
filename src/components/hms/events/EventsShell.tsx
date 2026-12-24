import { CalendarDays } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsAlert, HmsEmptyState, HmsPage } from "@/components/hms/hms-ui";
import type { HmsSectionKey } from "@/lib/hms/department-access";
import { loadEventsPage, type EventsPage } from "@/lib/hms/events/page";
import { EventError } from "@/lib/hms/events/spaces";

/** The frame every events page sits in: who may see it, and a plain message when it can't be shown. */
export async function eventsShell(slug: string, sections: HmsSectionKey[], body: (page: EventsPage) => Promise<React.ReactNode>) {
  let content: React.ReactNode;
  try {
    const page = await loadEventsPage(slug, sections);
    content = page ? await body(page) : <HmsEmptyState icon={CalendarDays} meaning="neutral" title="Not available" description="Your role can't open this page. Ask a manager if you need it." />;
  } catch (e) {
    if (!(e instanceof EventError)) throw e;
    content = <HmsAlert message={e.message} />;
  }
  return (
    <HMSLayout slug={slug}>
      <HmsPage wide>{content}</HmsPage>
    </HMSLayout>
  );
}
