import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export const LIVE_AREAS = ["frontdesk", "inventory"] as const;
export type LiveArea = (typeof LIVE_AREAS)[number];

type Look = { table: string; columns: string; newest: string; rows: number };

/**
 * What each area looks at. Where a table keeps the time of its last change, its newest rows are enough. Bookings,
 * rooms and cleaning tasks don't, so the parts staff see change are compared instead.
 */
const LOOKS: Record<LiveArea, Look[]> = {
  frontdesk: [
    { table: "room_units", columns: "id,status,notes", newest: "id", rows: 1000 },
    { table: "housekeeping_tasks", columns: "id,status,assigned_staff_id,started_at,completed_at,inspected_at,inspection_result,notes,assigned_note,priority_level,due_by", newest: "created_at", rows: 300 },
    { table: "audit_logs", columns: "id", newest: "created_at", rows: 1 },
    { table: "notifications", columns: "id", newest: "created_at", rows: 1 },
    { table: "folio_transactions", columns: "id", newest: "created_at", rows: 1 },
    { table: "shift_notes", columns: "id,resolved_at", newest: "created_at", rows: 50 },
    { table: "guest_requests", columns: "id,status,assigned_user_id,updated_at", newest: "updated_at", rows: 100 },
    { table: "guest_request_notes", columns: "id", newest: "created_at", rows: 1 },
    { table: "room_incidents", columns: "id,status,updated_at", newest: "updated_at", rows: 50 },
    { table: "room_blocks", columns: "id,active,start_at,end_at,updated_at", newest: "created_at", rows: 200 },
    { table: "room_unit_notes", columns: "id,updated_at", newest: "updated_at", rows: 20 },
    { table: "lost_found_items", columns: "id,status,resolved_at", newest: "created_at", rows: 100 },
    { table: "fb_orders", columns: "id,updated_at", newest: "updated_at", rows: 1 },
  ],
  inventory: [
    { table: "inventory_stock_levels", columns: "id,updated_at", newest: "updated_at", rows: 5 },
    { table: "inventory_stock_movements", columns: "id", newest: "created_at", rows: 1 },
    { table: "inventory_requisitions", columns: "id,status,updated_at", newest: "updated_at", rows: 50 },
    { table: "inventory_transfers", columns: "id,status,updated_at", newest: "updated_at", rows: 50 },
    { table: "inventory_stock_counts", columns: "id,status,updated_at", newest: "updated_at", rows: 50 },
    { table: "inventory_stock_count_lines", columns: "id,counted_qty,review_status", newest: "created_at", rows: 500 },
    { table: "inventory_offline_drafts", columns: "id,status", newest: "created_at", rows: 50 },
    { table: "inventory_items", columns: "id,updated_at", newest: "updated_at", rows: 5 },
  ],
};

/** Bookings that ended before this many days ago no longer show on these screens, unless the guest is still in. */
const PAST_BOOKING_DAYS = 2;
const BOOKING_COLUMNS: string = "id,status,room_unit_id,arrival_at,departure_at,checked_in_at,vip_flag";

/**
 * A short code that changes when something on the area's screens has changed. It says nothing about what changed.
 * Null when the database couldn't be read properly: "don't know" must not look like a change.
 */
export async function liveStamp(service: SupabaseClient, tenantId: string, area: LiveArea): Promise<string | null> {
  const db = service.schema("hotel");
  const asks = LOOKS[area].map(({ table, columns, newest, rows }) =>
    db.from(table).select(columns).eq("tenant_id", tenantId).order(newest, { ascending: false }).order("id").limit(rows),
  );
  if (area === "frontdesk") {
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    since.setUTCDate(since.getUTCDate() - PAST_BOOKING_DAYS);
    asks.push(
      db
        .from("reservations")
        .select(BOOKING_COLUMNS)
        .eq("tenant_id", tenantId)
        .or(`departure_at.gte.${since.toISOString()},status.eq.checked_in`)
        .order("created_at", { ascending: false })
        .order("id")
        .limit(1000),
    );
  }
  const answers = await Promise.all(asks);
  if (answers.some((a) => a.error)) return null;
  return createHash("sha256").update(JSON.stringify(answers.map((a) => a.data))).digest("base64url").slice(0, 22);
}
