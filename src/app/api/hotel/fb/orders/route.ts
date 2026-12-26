import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createFbOrder,
  findOrderByClientRef,
  insertResolvedOrderLines,
  loadOrderById,
  loadOrders,
  recalcOrderSubtotal,
  type ResolvedOrderLine,
  resolveOrderLine,
  sendNewOrderToKitchen,
  updateOrderItemKitchenStatus,
} from "@/lib/hms/fb-orders";
import { checkFbMenuItems, checkFbOrder, checkFbOutlet, checkFbTable, inFbScope, pointOfSaleFbOutletIds, readyPointOfSaleItems } from "@/lib/hms/fb-outlet-scope";
import { FB_COURSE_MAX } from "@/lib/hms/fb-course-rules";
import { FB_ITEM_NOTE_MAX } from "@/lib/hms/fb-modifier-rules";
import type { FbOrderStatus } from "@/lib/hms/fb-types";
import { getTenantFbSettings } from "@/lib/hms/fb-settings";
import { loadPricingNow } from "@/lib/hms/fb-pricing";
import { FB_OFFLINE_MAX_AGE_HOURS } from "@/lib/hms/pwa/offline/kitchen-actions";
import { writeAuditLog } from "@/lib/hms/front-desk-ops";
import { offlineMetaSchema, runOfflineAction } from "@/lib/hms/offline-contract";
import { openShiftId } from "@/lib/hms/shifts/till-shift";
import { fbForbidden, requireFbApi } from "../_lib";

const QuerySchema = z.object({
  slug: z.string().min(1),
  status: z.string().optional(),
  reservationId: z.string().uuid().optional(),
  /** One F&B outlet only (a point of sale's own Open orders page). */
  outletId: z.string().uuid().optional(),
});

const CreateSchema = z.object({
  slug: z.string().min(1),
  outletId: z.string().uuid(),
  tableId: z.string().uuid().optional().nullable(),
  tabLabel: z.string().max(40).optional().nullable(),
  reservationId: z.string().uuid().optional().nullable(),
  notes: z.string().max(300).optional(),
  menuItemId: z.string().uuid().optional(),
  items: z
    .array(
      z.object({
        menuItemId: z.string().uuid(),
        quantity: z.coerce.number().int().min(1).max(99).default(1),
        modifierOptionIds: z.array(z.string().uuid()).max(40).optional(),
        notes: z
          .string()
          .max(FB_ITEM_NOTE_MAX, `Keep kitchen notes to ${FB_ITEM_NOTE_MAX} characters.`)
          .optional()
          .nullable(),
        course: z.coerce
          .number()
          .int()
          .min(0)
          .max(FB_COURSE_MAX, "Choose a course: straight away, starters, mains or desserts.")
          .optional()
          .nullable(),
        seat: z.coerce.number().int().min(1).max(99, "Seats go from 1 to 99.").optional().nullable(),
        /** The price per unit the till showed when the ticket was taken (kept for a ticket taken offline). */
        seenUnitPrice: z.coerce.number().min(0).max(100_000_000).optional().nullable(),
      }),
    )
    .max(100)
    .optional(),
  rush: z.boolean().optional(),
  sendToKitchen: z.boolean().optional(),
  /** first_course (default): drinks and the first course now, the rest held. */
  fireMode: z.enum(["first_course", "all", "hold"]).optional(),
  /** When a ticket taken offline was really ordered (ISO). Old till queue only; the outbox sends offlineAt. */
  orderedAt: z.string().max(40).optional(),
}).merge(offlineMetaSchema);

const MONEY_TOLERANCE = 0.005;
/** How many dishes of a ticket are checked at the same time. */
const LINES_AT_ONCE = 8;
const money = (n: number) => n.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const query = QuerySchema.parse({
      slug: url.searchParams.get("slug"),
      status: url.searchParams.get("status") ?? undefined,
      reservationId: url.searchParams.get("reservationId") ?? undefined,
      outletId: url.searchParams.get("outletId") ?? undefined,
    });
    const auth = await requireFbApi(query.slug, { outletAware: true });
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const statusList = query.status
      ? (query.status.split(",") as FbOrderStatus[])
      : (["open", "sent_to_kitchen", "ready"] as FbOrderStatus[]);

    const orders = await loadOrders(auth.service, auth.tenant.id, {
      status: statusList,
      reservationId: query.reservationId,
      // Never wider than the login's own outlets.
      outletIds: query.outletId
        ? inFbScope(auth.outletScope, query.outletId)
          ? [query.outletId]
          : []
        : auth.outletScope?.ids,
    });
    const fbSettings = await getTenantFbSettings(auth.service, auth.tenant.id);
    return NextResponse.json({
      orders,
      capabilities: auth.capabilities,
      kitchenOverdueMinutes: fbSettings.kitchenOverdueMinutes,
    });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}

export async function POST(req: Request) {
  try {
    const body = CreateSchema.parse(await req.json());
    const auth = await requireFbApi(body.slug, { outletAware: true });
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const denied = fbForbidden(auth.capabilities, "canUsePos");
    if (denied) return NextResponse.json({ error: denied.error }, { status: denied.status });

    // A point-of-sale login sells only from its own F&B outlet, at its own tables, from its own menu.
    const scope = auth.outletScope;
    const outside =
      checkFbOutlet(scope, body.outletId) ??
      (body.tableId ? await checkFbTable(auth.service, auth.tenant.id, scope, body.tableId) : null) ??
      (await checkFbMenuItems(
        auth.service,
        auth.tenant.id,
        scope,
        [...(body.items ?? []).map((l) => l.menuItemId), ...(body.menuItemId ? [body.menuItemId] : [])],
      ));
    if (outside) return NextResponse.json({ error: outside.error }, { status: outside.status });

    const lines =
      body.items ??
      (body.menuItemId ? [{ menuItemId: body.menuItemId, quantity: 1, seenUnitPrice: null }] : []);

    // Clash rule (offline plan section 6): a ticket taken offline keeps what the guest was told. A dish that
    // sold out, or a price that changed, before it arrived is kept at the offline price, and the difference is
    // flagged for the outlet head ("needs attention"). Online, a sold-out dish is refused as before.
    const res = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "fb-order",
      endpoint: "/api/hotel/fb/orders",
      // The old till queue sent the real order time as orderedAt; keep honouring it.
      meta: { ...body, offlineAt: body.orderedAt ?? body.offlineAt },
      maxAgeHours: FB_OFFLINE_MAX_AGE_HOURS,
      handler: async (ctx) => {
        const takenOffline = ctx.tookOffline;
        const orderedAt = ctx.offlineAt;
        // Everything the ticket needs is read at the same time; nothing is written until it is all checked.
        // One clock for the whole ticket (the same happy-hour decision); a ticket taken offline is priced
        // at the time the guest ordered.
        const pricing = loadPricingNow(auth.service, auth.tenant.id, orderedAt ?? new Date());
        const checkLines = async () => {
          const results: Awaited<ReturnType<typeof resolveOrderLine>>[] = [];
          for (let i = 0; i < lines.length; i += LINES_AT_ONCE) {
            results.push(
              ...(await Promise.all(
                lines
                  .slice(i, i + LINES_AT_ONCE)
                  .map((l) => resolveOrderLine(auth.service, auth.tenant.id, l, pricing, { allowSoldOut: takenOffline })),
              )),
            );
          }
          return results;
        };
        const [existingId, checked, settings, noKitchenOutlets, staffShiftId] = await Promise.all([
          body.clientRef ? findOrderByClientRef(auth.service, auth.tenant.id, body.clientRef) : null,
          checkLines(),
          getTenantFbSettings(auth.service, auth.tenant.id),
          body.sendToKitchen ? pointOfSaleFbOutletIds(auth.tenant.id, auth.service) : null,
          openShiftId(auth.service, auth.tenant.id, auth.user.id),
          pricing,
        ]);

        // Sent before the shared outbox kept answers (or by the old till queue): return that order.
        if (existingId) {
          if (await checkFbOrder(auth.service, auth.tenant.id, scope, existingId, false)) {
            return { refused: "That ticket reference is already in use.", status: 409 };
          }
          const existing = await loadOrderById(auth.service, auth.tenant.id, existingId);
          return { duplicate: true, result: { order: existing } };
        }

        // Every line is checked and priced first, so a bad choice never leaves a half-made order behind.
        const resolved: ResolvedOrderLine[] = [];
        const flags: string[] = [];
        for (const [index, input] of lines.entries()) {
          const result = checked[index];
          if (!result.line) return { refused: result.error ?? "Menu item unavailable.", status: 400 };
          let line = result.line;
          if (result.soldOut) flags.push(`${line.name} was sold out when the ticket arrived`);
          const seen = input.seenUnitPrice;
          if (takenOffline && seen != null && Math.abs(seen - line.unitPrice) > MONEY_TOLERANCE) {
            flags.push(`${line.name} kept at ${money(seen)} (now ${money(line.unitPrice)})`);
            line = { ...line, unitPrice: seen, listPrice: line.listPrice != null && line.listPrice > seen ? line.listPrice : null };
          }
          for (let i = 0; i < input.quantity; i += 1) resolved.push(line);
        }

        const created = await createFbOrder(auth.service, {
          tenantId: auth.tenant.id,
          outletId: body.outletId,
          tableId: body.tableId,
          tabLabel: body.tabLabel,
          reservationId: body.reservationId,
          placedBy: auth.user.id,
          settings,
          staffShiftId,
          notes: body.notes,
          rush: body.rush,
          clientRef: body.clientRef,
          offlineOrderedAt: takenOffline && orderedAt ? orderedAt.toISOString() : null,
        });
        if (created.duplicateOf) {
          const existing = await loadOrderById(auth.service, auth.tenant.id, created.duplicateOf);
          return { duplicate: true, result: { order: existing } };
        }
        if (created.error || !created.order) return { refused: created.error ?? "Could not create order.", status: 400 };

        const order = created.order;
        if (resolved.length) {
          const added = await insertResolvedOrderLines(auth.service, auth.tenant.id, order.id, resolved);
          if (added.error) {
            await recalcOrderSubtotal(auth.service, order.id, auth.tenant.id);
            return { refused: added.error, status: 400 };
          }
          // The bill is added up while the kitchen gets the ticket.
          const [, sent] = await Promise.all([
            recalcOrderSubtotal(auth.service, order.id, auth.tenant.id),
            body.sendToKitchen
              ? sendNewOrderToKitchen(auth.service, auth.tenant.id, order.id, added.items, body.fireMode)
              : null,
          ]);
          if (sent?.error) return { refused: sent.error, status: 400 };
        } else if (body.sendToKitchen) {
          const sent = await sendNewOrderToKitchen(auth.service, auth.tenant.id, order.id, [], body.fireMode);
          if (sent.error) return { refused: sent.error, status: 400 };
        }
        // A pool bar makes it on the spot: no kitchen screen, so it is ready at once.
        if (noKitchenOutlets?.has(body.outletId)) {
          await readyPointOfSaleItems(auth.service, auth.tenant.id, order.id, (itemId) =>
            updateOrderItemKitchenStatus(auth.service, auth.tenant.id, itemId, "ready"),
          );
        }

        if (takenOffline && orderedAt) {
          await writeAuditLog({
            tenantId: auth.tenant.id,
            actorUserId: auth.user.id,
            action: "fb_offline_ticket_sent",
            entityType: "fb_order",
            entityId: order.id,
            after: {
              order_number: order.order_number,
              ordered_at: orderedAt.toISOString(),
              client_ref: body.clientRef ?? null,
              ...(flags.length ? { flagged: flags } : {}),
            },
          });
        }

        const full = (await loadOrderById(auth.service, auth.tenant.id, order.id)) ?? { ...order, items: [] };
        const saved = { entityType: "fb_order", entityId: order.id as string, result: { order: full } };
        if (flags.length) {
          return {
            ...saved,
            needsAttention: `Ticket #${order.order_number} was taken offline: ${flags.join("; ")}. Kept at the offline price and flagged for the outlet head.`,
          };
        }
        return { ok: true as const, ...saved };
      },
    });
    return NextResponse.json(res.body, { status: res.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
