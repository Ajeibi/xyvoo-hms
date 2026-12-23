import { NextResponse } from "next/server";
import { z } from "zod";
import { tellManager } from "@/lib/hms/manager/notices";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { verifyManagerPin } from "@/lib/hms/folio";
import { EXTRA_NIGHT_REF_PREFIX } from "@/lib/hms/folio-extra-nights";
import { DISCOUNT_REF_PREFIX } from "@/lib/hms/folio-discounts";
import { offlineMetaSchema, runOfflineAction } from "@/lib/hms/offline-contract";
import { AFTER_CHECKOUT_STATUSES, balanceAfterCheckoutMessage } from "@/lib/hms/offline-money";
import { loadFolioPayload } from "../../_lib";

const BodySchema = offlineMetaSchema.extend({
  slug: z.string().min(1),
  lineId: z.string().uuid(),
  reason: z.string().min(1).max(300),
  managerPin: z.string().optional(),
});

/** POST so the folio screen can queue a void made offline; PATCH is kept for older callers. */
export async function POST(req: Request) {
  return voidLine(req);
}

export async function PATCH(req: Request) {
  return voidLine(req);
}

async function voidLine(req: Request) {
  try {
    const body = BodySchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "folio-void",
      endpoint: "/api/hotel/folio/lines/void",
      meta: body,
      handler: async (ctx) => {
        const allowed = await verifyManagerPin(auth.service, auth.tenant.id, body.managerPin, auth.role);
        if (!allowed) return { refused: "Manager PIN required.", code: "requires_pin", status: 403 };

        const { data: line } = await auth.service
          .schema("hotel")
          .from("folio_transactions")
          .select("id,reservation_id,kind,voided_at,reference,amount,description")
          .eq("id", body.lineId)
          .eq("tenant_id", auth.tenant.id)
          .maybeSingle();

        if (!line) return { refused: "Line not found.", status: 404 };
        // Already voided (by someone else while this waited): nothing more to do.
        if (line.voided_at) {
          return ctx.tookOffline
            ? { adjusted: "That line had already been voided by someone else.", entityType: "folio_transaction", entityId: body.lineId, result: { reservationId: line.reservation_id } }
            : { refused: "Line not found or already voided.", status: 404 };
        }
        if (line.kind === "payment") return { refused: "Void payments via refund instead.", status: 400 };

        // Voiding the main line of a group (an extra night's room, or a discount) voids its taxes too.
        const reference = line.reference as string | null;
        const isGroupMain =
          (reference?.startsWith(EXTRA_NIGHT_REF_PREFIX) && reference.endsWith(":room")) ||
          (reference?.startsWith(DISCOUNT_REF_PREFIX) && (reference.endsWith(":room") || reference.endsWith(":bill")));
        const nightPrefix = isGroupMain && reference ? reference.slice(0, reference.lastIndexOf(":") + 1) : null;

        let voidQuery = auth.service
          .schema("hotel")
          .from("folio_transactions")
          .update({
            voided_at: new Date().toISOString(),
            voided_by: auth.user.id,
            void_reason: body.reason,
          })
          .eq("tenant_id", auth.tenant.id);
        voidQuery = nightPrefix
          ? voidQuery
              .eq("reservation_id", line.reservation_id as string)
              .like("reference", `${nightPrefix}%`)
              .is("voided_at", null)
          : voidQuery.eq("id", body.lineId);
        const { error } = await voidQuery;
        if (error) return { refused: "Could not void line.", status: 500 };

        await writeAuditLog({
          tenantId: auth.tenant.id,
          actorUserId: auth.user.id,
          action: "folio_line_voided",
          entityType: "folio_transaction",
          entityId: body.lineId,
          after: { reason: body.reason, ...(nightPrefix ? { group: nightPrefix.slice(0, -1) } : {}), ...(ctx.tookOffline && ctx.offlineAt ? { takenOfflineAt: ctx.offlineAt.toISOString() } : {}) },
        });

        await tellManager(auth, { type: "charge_voided", what: `"${line.description ?? "A charge"}" cancelled on a guest's bill`, amount: Math.abs(Number(line.amount) || 0), reason: body.reason, entityType: "reservation", entityId: line.reservation_id as string });
        const saved = { entityType: "folio_transaction", entityId: body.lineId, result: { reservationId: line.reservation_id } };
        if (ctx.tookOffline) {
          const { data: res } = await auth.service.schema("hotel").from("reservations").select("status,folio_number").eq("tenant_id", auth.tenant.id).eq("id", line.reservation_id as string).maybeSingle();
          if (res && AFTER_CHECKOUT_STATUSES.includes(res.status as string)) {
            return { needsAttention: balanceAfterCheckoutMessage(`A void of "${line.description ?? "a line"}"`, (res.folio_number as string | null) ?? null), ...saved };
          }
        }
        return { ok: true, ...saved };
      },
    });

    if (out.status === 200 && out.body.ok !== false && typeof out.body.reservationId === "string") {
      const payload = await loadFolioPayload(auth, out.body.reservationId);
      return NextResponse.json({ ...out.body, folio: payload?.folio });
    }
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
