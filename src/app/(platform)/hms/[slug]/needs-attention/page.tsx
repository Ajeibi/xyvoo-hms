import HMSLayout from "@/components/hms/HMSLayout";
import { HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { NeedsAttentionClient } from "@/components/hms/attention/NeedsAttentionClient";
import { getHmsAccessContext } from "@/lib/hms/access";
import { listAttention } from "@/lib/hms/attention";
import { attentionActions, type AttentionViewer } from "@/lib/hms/attention-rules";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * Needs attention (offline plan OF-5): changes made without a connection that the server saved with a note,
 * or refused because someone changed the record first or because they waited too long. Each shows what was
 * done, what the server found, and one-tap fixes. Staff see their own, heads of department their
 * department's, managers everything.
 */
export default async function NeedsAttentionPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [tenant, access] = await Promise.all([getHotelTenantBySlug(slug), getHmsAccessContext(slug)]);
  const viewer: AttentionViewer = {
    userId: access.userId ?? "",
    role: access.role,
    departmentRole: access.departmentRole,
    departmentRoles: access.departmentRoles,
    staffLevel: access.staffLevel ?? null,
  };
  const list = tenant ? await listAttention(createServerSupabaseClient(), tenant.id, viewer) : { items: [], open: 0, ready: false };
  const items = list.items.map((item) => ({ ...item, can: attentionActions(viewer, item) }));

  return (
    <HMSLayout slug={slug} requiredSection="notifications">
      <HmsPage>
        <HmsPageHeader
          eyebrow="Notifications"
          meaning="attention"
          title="Needs attention"
          description="Changes made without a connection that the hotel couldn't save as they were. Check each one and sort it out."
        />
        <NeedsAttentionClient slug={slug} initialItems={items} ready={list.ready} />
      </HmsPage>
    </HMSLayout>
  );
}
