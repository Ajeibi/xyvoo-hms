import { NextResponse } from "next/server";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { canWorkOrder, getMaintenanceCapabilities, type MaintenanceCapabilities } from "@/lib/hms/maintenance-rbac";
import { technicianIdForUser } from "@/lib/hms/maintenance-settings";
import type { Actor } from "@/lib/hms/maintenance-orders";

type Member = Exclude<Awaited<ReturnType<typeof requireHotelApiMember>>, { error: string }>;

export type MaintenanceAuth = { auth: Member; caps: MaintenanceCapabilities; actor: Actor };

/** Signs the caller in to a hotel's Maintenance routes. Reporting is open to every member; the rest needs `need`. */
export async function authMaintenance(
  slug: string | null,
  need: keyof MaintenanceCapabilities = "canReport",
): Promise<MaintenanceAuth | NextResponse> {
  if (!slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
  const auth = await requireHotelApiMember(slug);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const caps = getMaintenanceCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles, staffLevel: auth.staffLevel });
  if (!caps[need]) {
    const staff = caps.canWorkOwn && !caps.canManage;
    return NextResponse.json(
      { error: staff ? "Only the head of Maintenance or a manager can do this." : "Your role can't do this in Maintenance. Ask a manager." },
      { status: 403 },
    );
  }
  const meta = (auth.user.user_metadata ?? {}) as Record<string, unknown>;
  const name =
    (typeof meta.full_name === "string" && meta.full_name) ||
    (typeof meta.name === "string" && meta.name) ||
    auth.user.email ||
    null;
  return { auth, caps, actor: { userId: auth.user.id, name } };
}

/**
 * MX-5: refuses (403) unless the caller may work this order: a manager always, a Maintenance Staff login only
 * when the order is given to the technician it is linked to. Returns null when allowed. Call after
 * authMaintenance(slug, "canWorkOwn"). The order and the link are read here, never taken from the request.
 */
export async function requireOrderWork(a: MaintenanceAuth, workOrderId: string): Promise<NextResponse | null> {
  const check = await orderWorkCheck(a, workOrderId);
  if (check === "ok") return null;
  if (check === "missing") return fail("Work order not found.", 404);
  return fail(
    check === "not_yours"
      ? "This order isn't given to you. Only its technician or the head of Maintenance can work it."
      : "Your login isn't linked to a technician yet. Ask the head of Maintenance to link it in Maintenance settings.",
    403,
  );
}

/** The same check as a plain answer, for queued actions: "not_yours" there means it was given to someone else meanwhile. */
export async function orderWorkCheck(a: MaintenanceAuth, workOrderId: string): Promise<"ok" | "missing" | "not_yours" | "not_linked"> {
  if (a.caps.canManage) return "ok";
  const db = a.auth.service;
  const tenantId = a.auth.tenant.id;
  const [{ data: wo }, mine] = await Promise.all([
    db.schema("hotel").from("maintenance_work_orders").select("technician_id").eq("tenant_id", tenantId).eq("id", workOrderId).maybeSingle(),
    technicianIdForUser(db, tenantId, a.auth.user.id),
  ]);
  if (!wo) return "missing";
  if (canWorkOrder(a.caps, (wo.technician_id as string | null) ?? null, mine)) return "ok";
  return mine ? "not_yours" : "not_linked";
}

export function isFailure(v: MaintenanceAuth | NextResponse): v is NextResponse {
  return v instanceof NextResponse;
}

export function fail(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}
