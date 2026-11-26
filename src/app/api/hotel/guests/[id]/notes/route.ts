import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getArrivalsCapabilities } from "@/lib/hms/arrivals-rbac";
import { addGuestNote, listGuestNotes } from "@/lib/hms/guest-management";
import { runQueueableAction } from "@/lib/hms/pwa/queueable";
import { RC_MAX_ACTION_AGE_HOURS, rcMetaSchema } from "@/lib/hms/reception-offline";

const QuerySchema = z.object({ slug: z.string().min(1) });
const PostBodySchema = rcMetaSchema.extend({ slug: z.string().min(1), note: z.string().min(1).max(2000) });

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const url = new URL(req.url);
    const query = QuerySchema.parse({ slug: url.searchParams.get("slug") });
    const auth = await requireHotelApiMember(query.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const notes = await listGuestNotes(auth.service, auth.tenant.id, id);
    return NextResponse.json({ notes });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid request." }, { status: 400 });
    }
    return NextResponse.json({ error: "Could not load guest notes." }, { status: 500 });
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = PostBodySchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const capabilities = getArrivalsCapabilities(auth.role);
    if (!capabilities.canEditNotes) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    // Queueable (Reception offline): clientRef, duplicate-safe, refused when older than 12 hours, offline_at and an audit line.
    // The note's row id comes from the ref, so a second send of the same note can't add a second one.
    const out = await runQueueableAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      kind: "rc-guest-note",
      meta: body,
      maxAgeHours: RC_MAX_ACTION_AGE_HOURS,
      handler: async (ctx) => {
        const result = await addGuestNote(auth.service, {
          tenantId: auth.tenant.id,
          guestId: id,
          note: body.note,
          authorUserId: auth.user.id,
          ...(body.clientRef ? { id: ctx.entityId } : {}),
          offlineAt: ctx.tookOffline && ctx.offlineAt ? ctx.offlineAt.toISOString() : null,
        });
        if (!result.ok) {
          if (result.duplicate) return { duplicate: true };
          if (body.clientRef && result.error === "Guest not found.") {
            return { conflict: "This guest record is no longer there, so the note was not saved. Tell the front desk lead if it still matters." };
          }
          return { error: result.error, status: 400 };
        }
        return { ok: true, entityType: "guest_note", entityId: result.id };
      },
    });
    if (out.status !== 200) return NextResponse.json(out.body, { status: out.status });
    const notes = await listGuestNotes(auth.service, auth.tenant.id, id);
    return NextResponse.json({ ...out.body, notes });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message ?? "Invalid request." }, { status: 400 });
    }
    return NextResponse.json({ error: "Could not save guest note." }, { status: 500 });
  }
}
