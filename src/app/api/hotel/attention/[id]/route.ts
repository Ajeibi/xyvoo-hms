import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { closeAttention, getAttention } from "@/lib/hms/attention";
import { attentionActions, canSeeAttention, type AttentionViewer } from "@/lib/hms/attention-rules";

const Body = z.object({
  slug: z.string().min(1),
  /** resolve: checked and sorted (price difference accepted, redone by hand). discard: not wanted. */
  action: z.enum(["resolve", "discard"]),
  note: z.string().trim().max(500).optional(),
});

/**
 * POST /api/hotel/attention/[id] — closes a "Needs attention" item with one tap and an audit line. Approving
 * an action held for its age is not here: the manager's screen sends the action again to its own route with
 * the item's id (approvalId), and the offline contract closes the item once it is saved.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = Body.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const viewer: AttentionViewer = {
      userId: auth.user.id,
      role: auth.role,
      departmentRole: auth.departmentRole,
      departmentRoles: auth.departmentRoles,
      staffLevel: auth.staffLevel,
    };
    const item = await getAttention(auth.service, auth.tenant.id, id);
    if (!item || !canSeeAttention(viewer, item)) return NextResponse.json({ error: "That item isn't there." }, { status: 404 });
    const allowed = attentionActions(viewer, item);
    if (!allowed[body.action]) return NextResponse.json({ error: "This item is already closed." }, { status: 409 });

    const plain =
      body.action === "discard"
        ? "Discarded: the change is not wanted."
        : item.reason === "needs_attention"
          ? "Checked and accepted as saved."
          : "Checked and sorted by hand.";
    const done = await closeAttention(auth.service, auth.tenant.id, item, {
      status: body.action === "discard" ? "discarded" : "resolved",
      resolution: body.note ? `${plain} ${body.note}` : plain,
      by: { userId: auth.actor.userId, name: auth.actor.name },
    });
    if (!done) return NextResponse.json({ error: "Someone closed this item first." }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check the details." }, { status: 400 });
    console.error("[attention POST]", e);
    return NextResponse.json({ error: "Could not update the item." }, { status: 500 });
  }
}
