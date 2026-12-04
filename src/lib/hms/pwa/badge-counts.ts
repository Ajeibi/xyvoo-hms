import type { SupabaseClient } from "@supabase/supabase-js";
import { technicianIdForUser } from "@/lib/hms/maintenance-settings";

/*
 * The number on an installed department app's icon: how many things are waiting for this person.
 * Housekeeping: open tasks (a staff login's own; a head of department sees the whole team's).
 * Kitchen: dishes sent to the kitchen and not yet ready. Maintenance: open work orders (MX-6: a staff login linked
 * to a technician counts only the orders given to it).
 * Reception: open guest requests. Other apps show no number (null), so the icon never carries a count
 * that means nothing there.
 */

export type BadgeWho = { userId: string; staffLevel: "hod" | "staff"; isOwnerOrAdmin: boolean };

async function count(q: PromiseLike<{ count: number | null; error: unknown }>): Promise<number | null> {
  const { count: n, error } = await q;
  return error ? null : (n ?? 0);
}

export async function badgeCountFor(service: SupabaseClient, tenantId: string, appId: string, who: BadgeWho): Promise<number | null> {
  const hotel = () => service.schema("hotel");
  const head = { count: "exact", head: true } as const;

  if (appId === "housekeeping") {
    let q = hotel().from("housekeeping_tasks").select("id", head).eq("tenant_id", tenantId).not("status", "in", "(completed,cancelled)");
    if (who.staffLevel === "staff" && !who.isOwnerOrAdmin) q = q.eq("assigned_staff_id", who.userId);
    return count(q);
  }
  if (appId === "kitchen") {
    return count(
      hotel().from("fb_order_items").select("id", head).eq("tenant_id", tenantId).in("kitchen_status", ["pending", "preparing"]).not("fired_at", "is", null),
    );
  }
  if (appId === "maintenance") {
    let q = hotel().from("maintenance_work_orders").select("id", head).eq("tenant_id", tenantId).in("status", ["open", "assigned", "in_progress", "on_hold"]);
    if (who.staffLevel === "staff" && !who.isOwnerOrAdmin) {
      const mine = await technicianIdForUser(service, tenantId, who.userId);
      if (mine) q = q.eq("technician_id", mine);
    }
    return count(q);
  }
  if (appId === "reception") {
    return count(hotel().from("guest_requests").select("id", head).eq("tenant_id", tenantId).in("status", ["pending", "assigned", "in_progress"]));
  }
  return null;
}
