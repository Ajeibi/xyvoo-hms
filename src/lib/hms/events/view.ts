import { getOpenShift } from "@/lib/hms/cashier/shifts";
import { fingerprintOf, getEvent, hasHall, shortagesFor } from "@/lib/hms/events/bookings";
import { eventMoney } from "@/lib/hms/events/load";
import { cancelPreview, closeProblems, refundable } from "@/lib/hms/events/money";
import { customerPicks, type EventsPage } from "@/lib/hms/events/page";
import { loadEventItems, loadHalls, loadPackages } from "@/lib/hms/events/spaces";
import { discountPercent, isLiveStage, quoteState } from "@/lib/hms/events/shared";
import { eventRooms, stockNeeds } from "@/lib/hms/events/work";
import { loadGroups } from "@/lib/hms/frontdesk-groups";

export type EventView = Awaited<ReturnType<typeof loadEventView>>;

/** Everything the booking page shows, worked out on the server so the screen only draws it. */
export async function loadEventView(page: EventsPage, id: string) {
  const { ctx, today, can } = page;
  const event = await getEvent(ctx, id);
  const edit = can("events");
  const [halls, items, packages, customers, stock, rooms, groups, dishes, shift, shortages] = await Promise.all([
    loadHalls(ctx.db, ctx.tenantId),
    loadEventItems(ctx.db, ctx.tenantId),
    loadPackages(ctx.db, ctx.tenantId),
    customerPicks(ctx),
    edit ? stockNeeds(ctx, event) : null,
    eventRooms(ctx, event),
    edit ? loadGroups(ctx.db, ctx.tenantId) : [],
    edit ? ctx.db.schema("hotel").from("fb_menu_items").select("id,name").eq("tenant_id", ctx.tenantId).order("name") : { data: [] },
    ctx.user ? getOpenShift(ctx.db, ctx.tenantId, ctx.user.id) : null,
    isLiveStage(event.stage) || event.sessions.length ? shortagesFor(ctx, event) : [],
  ]);
  const money = eventMoney(event, today);
  const fingerprint = fingerprintOf(event);
  return {
    event, money, halls, items, packages, customers, stock, rooms, shortages, today,
    timeZone: ctx.timeZone,
    groups: groups.map((g) => ({ id: g.id, name: g.name })),
    dishes: (dishes.data ?? []) as { id: string; name: string }[],
    shiftOpen: Boolean(shift),
    hasHall: hasHall(event),
    can: { edit, money: can("events-money"), settle: edit || can("accounts") },
    discountPercent: discountPercent(money.totals),
    holdDays: ctx.settings.holdDays,
    outsideVendorsAllowed: ctx.settings.outsideVendorsAllowed,
    quotes: event.quotes.map((q) => ({ id: q.id, version: q.version, total: q.total, validUntil: q.validUntil, by: q.createdByName, at: q.createdAt, acceptedAt: q.acceptedAt, acceptedName: q.acceptedName, acceptedHow: q.acceptedHow, state: quoteState({ status: q.status, validUntil: q.validUntil, fingerprint: q.snapshot.fingerprint }, { today, fingerprint }) })),
    refundable: refundable(event, today),
    cancel: event.stage === "confirmed" ? cancelPreview(ctx, event) : null,
    closeProblems: event.stage === "finished" ? closeProblems(event, today) : [],
  };
}
