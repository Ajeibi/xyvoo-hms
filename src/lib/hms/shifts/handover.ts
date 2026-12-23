import type { SupabaseClient } from "@supabase/supabase-js";

/*
 * Handover notes per department (hotel.shift_notes with a department): notes the shift leaves for the next one,
 * open until someone resolves them. The front desk's notes are the "frontdesk" department's.
 */

export type DepartmentNote = {
  id: string;
  department: string;
  body: string;
  priority: string;
  authorName: string;
  shiftDate: string;
  resolved: boolean;
  createdAt: string;
};

export const NOTE_PRIORITIES = ["low", "normal", "high", "urgent"] as const;

/** A department's notes (or several departments'), newest first. `openOnly` leaves out resolved notes. */
export async function listDepartmentNotes(
  service: SupabaseClient,
  tenantId: string,
  opts: { departments: string[]; openOnly?: boolean; sinceDays?: number; limit?: number },
): Promise<DepartmentNote[]> {
  if (!opts.departments.length) return [];
  let q = service
    .schema("hotel")
    .from("shift_notes")
    .select("id, department, body, priority, author_user_id, author_name, shift_date, resolved_at, created_at")
    .eq("tenant_id", tenantId)
    .in("department", opts.departments)
    .order("created_at", { ascending: false })
    .limit(opts.limit ?? 40);
  if (opts.openOnly) q = q.is("resolved_at", null);
  if (opts.sinceDays) q = q.gte("created_at", new Date(Date.now() - opts.sinceDays * 86_400_000).toISOString());
  const { data, error } = await q;
  if (error) return [];
  return (data ?? []).map((n) => ({
    id: n.id as string,
    department: (n.department as string) ?? "frontdesk",
    body: n.body as string,
    priority: (n.priority as string) ?? "normal",
    authorName: (n.author_name as string | null) ?? "Staff",
    shiftDate: n.shift_date as string,
    resolved: Boolean(n.resolved_at),
    createdAt: n.created_at as string,
  }));
}
