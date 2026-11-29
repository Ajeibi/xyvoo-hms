import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiSection, FRONT_DESK_ACTION_DENIED } from "@/lib/hms/hotel-api-auth";
import { FRONT_DESK_GUEST_SECTIONS } from "@/lib/hms/department-access";
import { getGuestServicesCapabilities } from "@/lib/hms/guest-services-rbac";
import { sendGuestRequestToMaintenance } from "@/lib/hms/guest-request-work-orders";

const Body = z.object({ slug: z.string().min(1) });

/** MX-4 "Send to Maintenance": an older repair request becomes a work order. A second press returns the same order. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = Body.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug, FRONT_DESK_GUEST_SECTIONS, FRONT_DESK_ACTION_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getGuestServicesCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canUpdate || caps.readOnly) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    const meta = (auth.user.user_metadata ?? {}) as Record<string, unknown>;
    const name = (typeof meta.full_name === "string" && meta.full_name) || auth.user.email || null;
    const sent = await sendGuestRequestToMaintenance(auth.service, auth.tenant.id, id, { userId: auth.user.id, name });
    if (sent.error && !sent.workOrderId) return NextResponse.json({ error: sent.error }, { status: 400 });
    return NextResponse.json({ ok: true, workOrderId: sent.workOrderId, woNumber: sent.woNumber, existing: sent.existing, warning: sent.error });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    console.error("[guest-services work-order POST]", e);
    return NextResponse.json({ error: "Could not send this to Maintenance." }, { status: 500 });
  }
}
