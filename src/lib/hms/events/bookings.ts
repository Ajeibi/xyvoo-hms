import type { SupabaseClient } from "@supabase/supabase-js";
import type { HodAction } from "@/lib/hms/capabilities";
import { sendAlert } from "@/lib/hms/alerts";
import { recordAudit } from "@/lib/hms/audit";
import { EventError, check, hotelDb, loadHalls, loadEventItems, loadPackages, occupiedHalls, pricingRules, type EventSettings, type Hall } from "@/lib/hms/events/spaces";
import { eventMoney, loadEvent, loadEvents, type EventDetail, type EventRecord, type EventSession, type QuoteSnapshot } from "@/lib/hms/events/load";
import {
  EVENT_DEPARTMENT_LABEL,
  LAYOUT_LABEL,
  addDays,
  billTotals,
  billedGuests,
  canChangeBill,
  discountPercent,
  equipmentShortages,
  eventCode,
  extraHourPrice,
  formatWhen,
  hallPrice,
  isLiveStage,
  isOpenStage,
  lineQuantity,
  localParts,
  nairaEvent,
  quoteFingerprint,
  quoteState,
  roundMoney,
  stagesFor,
  stageRulesError,
  type EquipmentShortage,
  type EventContact,
  type EventDepartment,
  type EventStage,
  type EventVendor,
  type Layout,
  type MenuItem,
  type PriceKind,
  type StageRule,
} from "@/lib/hms/events/shared";

/* Making and changing a booking: dates, holds, the bill, quotes and stages. Money is in money.ts. */

export type EventCtx = {
  db: SupabaseClient;
  tenantId: string;
  timeZone: string;
  currency: string;
  /** Null for the customer's own quote link and the timed checks. */
  user: { id: string; name: string } | null;
  settings: EventSettings;
  /** Lets the person do it if they may, or checks the PIN given. Throws when neither. */
  approve: (action: HodAction, pin?: string) => Promise<{ id: string | null; name: string }>;
};

export const todayFor = (ctx: Pick<EventCtx, "timeZone">) => localParts(new Date(), ctx.timeZone).date;
export const eventDate = (ctx: Pick<EventCtx, "timeZone">, e: Pick<EventRecord, "startsAt">) => (e.startsAt ? localParts(e.startsAt, ctx.timeZone).date : null);

export async function getEvent(ctx: EventCtx, id: string): Promise<EventDetail> {
  const e = await loadEvent(ctx.db, ctx.tenantId, id);
  if (!e) throw new EventError("That event was not found.", 404);
  return e;
}

/** Alerts are only narrowed for these staff groups; the rest see hotel-wide alerts. */
export const ALERT_SCOPE: Partial<Record<EventDepartment, string>> = { housekeeping: "housekeeping", maintenance: "maintenance", kitchen: "food_beverage", fb: "food_beverage" };

/** One line in the event's history. With departments, once confirmed, it also makes a new sheet version and alerts them. */
export async function logEvent(
  ctx: EventCtx,
  e: Pick<EventRecord, "id" | "code" | "title" | "stage">,
  entry: { action: string; detail?: string; departments?: EventDepartment[]; approvedName?: string | null; before?: unknown; after?: unknown },
): Promise<void> {
  const h = hotelDb(ctx.db);
  const departments = isLiveStage(e.stage) || e.stage === "cancelled" ? (entry.departments ?? []) : [];
  let sheetVersion: number | null = null;
  if (departments.length) {
    // Two changes at once must not get the same version, so the write only counts if nobody moved it first.
    for (let i = 0; i < 6 && sheetVersion == null; i += 1) {
      const { data } = await h.from("events").select("sheet_version").eq("id", e.id).single();
      const now = Number((data as { sheet_version: number } | null)?.sheet_version ?? 0);
      const { data: moved } = await h.from("events").update({ sheet_version: now + 1, sheet_issued_at: new Date().toISOString() }).eq("id", e.id).eq("sheet_version", now).select("id");
      if (moved?.length) sheetVersion = now + 1;
    }
  }
  const saveLine = async () => {
    const { error } = await h.from("event_log").insert({
      tenant_id: ctx.tenantId, event_id: e.id, user_id: ctx.user?.id ?? null, user_name: ctx.user?.name ?? "Customer", approved_name: entry.approvedName ?? null,
      action: entry.action, detail: entry.detail ?? null, departments, sheet_version: sheetVersion, before: entry.before ?? null, after: entry.after ?? null,
    });
    if (error) console.error("[events] log", error.message);
  };
  await Promise.all([
    saveLine(),
    recordAudit(ctx.db, {
      tenantId: ctx.tenantId, action: `event_${entry.action}`, entityType: "event", entityId: e.id,
      before: entry.before == null ? null : { value: entry.before }, after: { event: e.code, detail: entry.detail, approvedBy: entry.approvedName ?? undefined, value: entry.after },
    }),
  ]);
  if (departments.length && entry.action !== "confirmed" && entry.action !== "cancelled") {
    const scopes = [...new Set(departments.map((d) => ALERT_SCOPE[d] ?? null))];
    await Promise.all(
      scopes.map((department) =>
        sendAlert({
          tenantId: ctx.tenantId, type: "event_sheet_changed", title: `${e.code} ${e.title} changed`,
          body: `${entry.detail ?? "The event sheet changed."} For: ${departments.filter((d) => (ALERT_SCOPE[d] ?? null) === department).map((d) => EVENT_DEPARTMENT_LABEL[d]).join(", ")}.`,
          entityType: "event", entityId: e.id, department,
        }),
      ),
    );
  }
}

/** Changes the event's own row, only while it is still in one of the stages given. */
export async function patchEvent(ctx: EventCtx, id: string, patch: Record<string, unknown>, stages?: EventStage[]): Promise<void> {
  let q = hotelDb(ctx.db).from("events").update({ ...patch, updated_at: new Date().toISOString() }).eq("tenant_id", ctx.tenantId).eq("id", id);
  if (stages) q = q.in("stage", stages);
  const { data, error } = await q.select("id");
  check(error);
  if (!data?.length) throw new EventError("Someone else has just changed this event. Reload the page and try again.", 409);
}

const mustChangeBill = (e: EventRecord) => {
  if (!canChangeBill(e.stage)) throw new EventError(`This event is ${e.stage === "closed" ? "closed" : e.stage}, so it can't be changed.`, 409);
};

// ---------------------------------------------------------------- dates and holds

export type SessionInput = { id?: string; spaceId: string; title: string; startsAt: string; endsAt: string; setupMinutes?: number; cleanupMinutes?: number; layout: Layout; priceKind: PriceKind };
type Placed = Required<SessionInput>;

export type HallClash = { hallId: string; hallName: string; code: string; title: string; state: "held" | "confirmed"; from: string; until: string; holdExpiresAt: string | null };

/** Bookings already in the way of these times, setup and clean-up included. Expired holds don't count. */
export async function findClashes(ctx: EventCtx, halls: Hall[], sessions: Pick<Placed, "spaceId" | "startsAt" | "endsAt" | "setupMinutes" | "cleanupMinutes">[], exceptEventId?: string): Promise<HallClash[]> {
  const out: HallClash[] = [];
  await Promise.all(
    sessions.map(async (s) => {
      const hall = halls.find((x) => x.id === s.spaceId);
      if (!hall) return;
      const from = new Date(Date.parse(s.startsAt) - s.setupMinutes * 60_000).toISOString();
      const until = new Date(Date.parse(s.endsAt) + s.cleanupMinutes * 60_000).toISOString();
      const { data, error } = await hotelDb(ctx.db)
        .from("event_space_blocks").select("event_id,space_id,during,state,hold_expires_at,events(number,title)")
        .eq("tenant_id", ctx.tenantId).in("space_id", occupiedHalls(hall)).overlaps("during", `[${from},${until})`);
      check(error, "The calendar couldn't be checked.");
      type Row = { event_id: string; space_id: string; during: string; state: "held" | "confirmed"; hold_expires_at: string | null; events: { number: number; title: string } | { number: number; title: string }[] | null };
      for (const b of (data ?? []) as unknown as Row[]) {
        if (b.event_id === exceptEventId) continue;
        if (b.state === "held" && b.hold_expires_at && Date.parse(b.hold_expires_at) <= Date.now()) continue;
        const ev = Array.isArray(b.events) ? b.events[0] : b.events;
        const [a = "", z = ""] = b.during.replace(/[[\]()"]/g, "").split(",");
        out.push({ hallId: s.spaceId, hallName: halls.find((x) => x.id === b.space_id)?.name ?? hall.name, code: ev ? eventCode(ev.number) : "", title: ev?.title ?? "", state: b.state, from: new Date(a).toISOString(), until: new Date(z).toISOString(), holdExpiresAt: b.hold_expires_at });
      }
    }),
  );
  return out;
}

const clashText = (ctx: EventCtx, c: HallClash | undefined) =>
  c ? `${c.hallName} is ${c.state === "held" ? "held" : "booked"} for ${c.code} ${c.title}, ${formatWhen(c.from, c.until, ctx.timeZone)} (setup and clean-up included).` : "That hall has just been taken for this time.";

/** Halls free for a time and guest number, for the first phone call. */
export async function suggestHalls(ctx: EventCtx, p: { startsAt: string; endsAt: string; guests: number; layout: Layout; exceptEventId?: string; halls?: Hall[] }) {
  const halls = (p.halls ?? (await loadHalls(ctx.db, ctx.tenantId))).filter((h) => h.status === "active");
  const clashes = await findClashes(ctx, halls, halls.map((h) => ({ spaceId: h.id, startsAt: p.startsAt, endsAt: p.endsAt, setupMinutes: h.setupMinutes, cleanupMinutes: h.cleanupMinutes })), p.exceptEventId);
  return halls
    .map((h) => {
      const capacity = h.layouts.find((l) => l.layout === p.layout)?.capacity ?? null;
      const price = hallPrice(h, { startsAt: p.startsAt, endsAt: p.endsAt, priceKind: "auto" }, pricingRules(ctx.settings), ctx.timeZone);
      const clash = clashes.find((c) => c.hallId === h.id) ?? null;
      return {
        id: h.id, name: h.name, capacity, free: !clash, clash: clash ? clashText(ctx, clash) : null, held: clash?.state === "held",
        fits: capacity == null ? h.layouts.length === 0 : capacity >= p.guests, price: price.ok ? price.amount : null, note: price.ok ? price.note : price.error,
      };
    })
    .sort((a, b) => Number(b.free && b.fits) - Number(a.free && a.fits) || Number(b.free) - Number(a.free) || (a.capacity ?? 1e9) - (b.capacity ?? 1e9));
}

function checkSessions(halls: Hall[], sessions: SessionInput[], guests: number, before: EventSession[]): Placed[] {
  if (!sessions.length) throw new EventError("Add at least one hall and time.");
  return sessions.map((s) => {
    const hall = halls.find((h) => h.id === s.spaceId);
    if (!hall) throw new EventError("Choose a hall from the list.");
    const old = before.find((b) => b.id === s.id);
    if (s.id && !old) throw new EventError("One of the halls was changed by someone else. Reload the page and try again.", 409);
    if (hall.status !== "active" && old?.spaceId !== hall.id) throw new EventError(`${hall.name} is paused, so it can't be booked.`);
    if (!(Date.parse(s.endsAt) > Date.parse(s.startsAt))) throw new EventError(`${hall.name}: the end time must be after the start time.`);
    if (Date.parse(s.endsAt) - Date.parse(s.startsAt) > 7 * 86_400_000) throw new EventError(`${hall.name}: add each day of a long event as its own time.`);
    if (hall.layouts.length) {
      const fits = hall.layouts.find((l) => l.layout === s.layout);
      if (!fits) throw new EventError(`${hall.name} is not set up for the ${LAYOUT_LABEL[s.layout].toLowerCase()} layout.`);
      if (guests > fits.capacity) throw new EventError(`${hall.name} holds ${fits.capacity} people in the ${LAYOUT_LABEL[s.layout].toLowerCase()} layout. This event has ${guests}.`);
    }
    return { ...s, id: s.id ?? crypto.randomUUID(), title: s.title ?? "", setupMinutes: s.setupMinutes ?? hall.setupMinutes, cleanupMinutes: s.cleanupMinutes ?? hall.cleanupMinutes };
  });
}

const sameSlot = (a: Pick<EventSession, "spaceId" | "startsAt" | "endsAt" | "priceKind">, b: Pick<Placed, "spaceId" | "startsAt" | "endsAt" | "priceKind">) =>
  a.spaceId === b.spaceId && Date.parse(a.startsAt) === Date.parse(b.startsAt) && Date.parse(a.endsAt) === Date.parse(b.endsAt) && a.priceKind === b.priceKind;

/** The only way hall times are saved. The database refuses a double booking even when two people save at once. */
async function place(ctx: EventCtx, eventId: string, sessions: Placed[], state: "held" | "confirmed" | null, holdExpiresAt: string | null, halls: Hall[]): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    const { error } = await hotelDb(ctx.db).rpc("event_place_sessions", { p_tenant_id: ctx.tenantId, p_event_id: eventId, p_sessions: sessions, p_state: state, p_hold_expires_at: holdExpiresAt });
    if (!error) return;
    // Two saves waiting on each other: the database stopped one, so try it again.
    if (error.code === "40P01" && attempt < 3) continue;
    if (error.code === "23P01") {
      const inTheWay = await findClashes(ctx, halls, sessions, eventId);
      // Two times in this same booking can clash with each other as well.
      const message = inTheWay.length ? clashText(ctx, inTheWay[0]) : "Two of the times in this booking overlap in the same hall, once setup and clean-up are counted.";
      throw new EventError(message, 409, { code: "hall_taken", canWait: inTheWay.length > 0 });
    }
    check(error);
  }
}

const holdUntil = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
/** The event has the hall now: confirmed, or held and not run out. */
export const hasHall = (e: Pick<EventRecord, "stage" | "holdExpiresAt">) => isLiveStage(e.stage) || Boolean(e.holdExpiresAt && Date.parse(e.holdExpiresAt) > Date.now());

/** Sets the hall lines on the bill from the times. A time that did not change keeps the price it was sold at. */
async function syncHallLines(ctx: EventCtx, e: EventRecord, sessions: Placed[], halls: Hall[], included: boolean, repriceAll = false): Promise<void> {
  const h = hotelDb(ctx.db);
  const lines = e.lines.filter((l) => l.kind === "hall");
  const drop: string[] = [];
  const add: Record<string, unknown>[] = [];
  for (const s of sessions) {
    const mine = lines.filter((l) => l.sessionId === s.id);
    const old = e.sessions.find((x) => x.id === s.id);
    if (mine.length && old && sameSlot(old, s) && !repriceAll) continue;
    const hall = halls.find((x) => x.id === s.spaceId)!;
    const price = included ? { ok: true as const, amount: 0, note: "Included in the package" } : hallPrice(hall, s, pricingRules(ctx.settings), ctx.timeZone);
    if (!price.ok) throw new EventError(price.error);
    drop.push(...mine.map((l) => l.id));
    add.push({ tenant_id: ctx.tenantId, event_id: e.id, session_id: s.id, kind: "hall", revenue: "hall", description: s.title ? `${hall.name}: ${s.title}` : hall.name, unit: "booking", quantity: 1, unit_price: price.amount, price_note: price.note, created_by: ctx.user?.id ?? null, created_by_name: ctx.user?.name ?? null });
  }
  drop.push(...lines.filter((l) => !sessions.some((s) => s.id === l.sessionId)).map((l) => l.id));
  if (add.length) check((await h.from("event_lines").insert(add)).error);
  if (drop.length) await voidLines(ctx, [...new Set(drop)], "The hall or time changed");
}

/** Checks prices before anything is saved, so a hall with no price is refused while nothing has changed yet. */
function mustHavePrices(ctx: EventCtx, e: Pick<EventRecord, "sessions"> | null, sessions: Placed[], halls: Hall[], included: boolean) {
  if (included) return;
  for (const s of sessions) {
    const old = e?.sessions.find((x) => x.id === s.id);
    if (old && sameSlot(old, s)) continue;
    const price = hallPrice(halls.find((x) => x.id === s.spaceId)!, s, pricingRules(ctx.settings), ctx.timeZone);
    if (!price.ok) throw new EventError(price.error);
  }
}

async function voidLines(ctx: EventCtx, ids: string[], reason: string): Promise<void> {
  check((await hotelDb(ctx.db).from("event_lines").update({ voided_at: new Date().toISOString(), voided_by: ctx.user?.id ?? null, void_reason: reason }).eq("tenant_id", ctx.tenantId).in("id", ids).is("voided_at", null)).error);
}

const includesHall = async (ctx: EventCtx, e: EventRecord) => {
  const line = e.lines.find((l) => l.kind === "package");
  return line ? e.lines.some((l) => l.kind === "hall" && l.priceNote === "Included in the package") || Boolean((await loadPackages(ctx.db, ctx.tenantId)).find((p) => p.id === line.packageId)?.includesHall) : false;
};

/** Payment stage dates, worked out again from the event date. What is already due stays due. */
async function syncStages(ctx: EventCtx, eventId: string, rules: StageRule[], date: string | null): Promise<void> {
  const h = hotelDb(ctx.db);
  const { data: old, error } = await h.from("event_payment_stages").select("id,due_on,position").eq("tenant_id", ctx.tenantId).eq("event_id", eventId);
  check(error);
  const rows = stagesFor(rules, date, todayFor(ctx)).map((s, position) => {
    const before = (old ?? []).find((o) => o.position === position) as { due_on: string | null } | undefined;
    return { tenant_id: ctx.tenantId, event_id: eventId, label: s.label, percent: s.percent, position, due_on: rules[position]!.daysBefore == null && before?.due_on ? before.due_on : s.dueOn };
  });
  check((await h.from("event_payment_stages").insert(rows)).error);
  if (old?.length) check((await h.from("event_payment_stages").delete().in("id", old.map((o) => o.id as string))).error);
}

export type EventDetailsInput = { title: string; eventType: string; customerId: string | null; customerName: string; company: string; phone: string; email: string; notes: string };
export type NewEventInput = EventDetailsInput & { guests: number; sessions: SessionInput[]; packageId: string | null; dates: "hold" | "wait" | "none"; source?: "staff" | "website" };

const detailsRow = (d: EventDetailsInput) => ({
  title: d.title.trim(), event_type: d.eventType, customer_id: d.customerId, customer_name: d.customerName.trim(), company: d.company.trim() || null,
  phone: d.phone.trim() || null, email: d.email.trim() || null, notes: d.notes.trim() || null,
});

async function checkCustomer(ctx: EventCtx, id: string | null) {
  if (!id) return;
  const { data } = await hotelDb(ctx.db).from("ar_customers").select("id").eq("tenant_id", ctx.tenantId).eq("id", id).maybeSingle();
  if (!data) throw new EventError("That company was not found.");
}

export async function createEvent(ctx: EventCtx, input: NewEventInput): Promise<string> {
  const h = hotelDb(ctx.db);
  const [halls, packs] = await Promise.all([
    loadHalls(ctx.db, ctx.tenantId),
    input.packageId ? loadPackages(ctx.db, ctx.tenantId) : [],
    checkCustomer(ctx, input.customerId),
  ]);
  const pack = input.packageId ? packs.find((p) => p.id === input.packageId && p.active) : null;
  if (input.packageId && !pack) throw new EventError("That package is not on sale.");
  const sessions = input.sessions.length ? checkSessions(halls, input.sessions, input.guests, []) : [];
  if (input.dates !== "none" && !sessions.length) throw new EventError("Add the hall and time first.");
  if (input.dates === "hold" && sessions.some((s) => Date.parse(s.endsAt) < Date.now())) throw new EventError("That date has already passed.");
  mustHavePrices(ctx, null, sessions, halls, Boolean(pack?.includesHall));

  const s = ctx.settings;
  const { data: number, error: numberError } = await h.rpc("event_next_number", { p_tenant_id: ctx.tenantId, p_kind: "event" });
  check(numberError);
  const { data, error } = await h.from("events").insert({
    tenant_id: ctx.tenantId, number, ...detailsRow(input), guests_expected: input.guests, source: input.source ?? "staff",
    owner_user_id: ctx.user?.id ?? null, owner_name: ctx.user?.name ?? null, created_by: ctx.user?.id ?? null, hold_by: input.dates === "hold" ? ctx.user?.id ?? null : null,
    waiting_since: input.dates === "wait" ? new Date().toISOString() : null,
    terms: { charges: s.charges, cancellationSteps: s.cancellationSteps, paymentStages: s.paymentStages, cautionFee: s.cautionFee, finalNumbersDays: s.finalNumbersDays, text: s.terms },
  }).select("id").single();
  check(error);
  const id = (data as { id: string }).id;
  try {
    if (sessions.length) await place(ctx, id, sessions, input.dates === "hold" ? "held" : null, input.dates === "hold" ? holdUntil(s.holdDays) : null, halls);
    const e = await getEvent(ctx, id);
    // All of them finish before a failure is passed on, so nothing is still being saved when the booking is taken back.
    const parts = await Promise.allSettled([
      sessions.length ? syncHallLines(ctx, { ...e, sessions: [] }, sessions, halls, Boolean(pack?.includesHall)) : null,
      pack ? insertPackage(ctx, id, pack) : null,
      syncStages(ctx, id, s.paymentStages, eventDate(ctx, e)),
    ]);
    const failed = parts.find((p) => p.status === "rejected");
    if (failed) throw failed.reason;
    await logEvent(ctx, e, { action: "created", detail: input.dates === "hold" ? `Booking made and the date held for ${s.holdDays} days.` : input.dates === "wait" ? "Booking made. The customer is waiting for the date." : "Enquiry saved. No date is held." });
  } catch (err) {
    await h.from("events").delete().eq("tenant_id", ctx.tenantId).eq("id", id);
    throw err;
  }
  return id;
}

export async function updateDetails(ctx: EventCtx, id: string, input: EventDetailsInput): Promise<void> {
  const e = await getEvent(ctx, id);
  if (e.stage === "closed" || e.stage === "lost" || e.stage === "cancelled") throw new EventError("This event has ended, so its details can't be changed.", 409);
  await checkCustomer(ctx, input.customerId);
  await patchEvent(ctx, id, detailsRow(input));
  const titleChanged = e.title !== input.title.trim() || (e.notes ?? "") !== input.notes.trim();
  await logEvent(ctx, e, { action: "details_changed", detail: titleChanged ? "The event's name or notes changed." : "The customer's details changed.", departments: titleChanged ? ["events", "housekeeping", "frontdesk"] : [] });
}

export async function setSessions(ctx: EventCtx, id: string, input: SessionInput[], opts: { hold: boolean }): Promise<void> {
  const e = await getEvent(ctx, id);
  if (!isOpenStage(e.stage) && e.stage !== "confirmed" && e.stage !== "in_progress") throw new EventError("The halls and times can't change at this stage.", 409);
  const halls = await loadHalls(ctx.db, ctx.tenantId);
  const sessions = checkSessions(halls, input, billedGuests(e), e.sessions);
  const included = await includesHall(ctx, e);
  mustHavePrices(ctx, e, sessions, halls, included);
  const holding = hasHall(e);
  const state = isLiveStage(e.stage) ? "confirmed" : holding || opts.hold ? "held" : null;
  if (state && e.stage !== "in_progress" && sessions.some((s) => Date.parse(s.endsAt) < Date.now())) throw new EventError("One of these dates has already passed.");
  await place(ctx, id, sessions, state, state === "held" ? (holding ? e.holdExpiresAt : holdUntil(ctx.settings.holdDays)) : null, halls);
  if (state === "held" && !holding) await patchEvent(ctx, id, { hold_by: ctx.user?.id ?? null, hold_warned_at: null, hold_extensions: 0 });
  await syncHallLines(ctx, e, sessions, halls, included);
  const now = await getEvent(ctx, id);
  if (eventDate(ctx, now) !== eventDate(ctx, e)) await syncStages(ctx, id, e.terms.paymentStages, eventDate(ctx, now));
  const text = (list: { spaceId: string; startsAt: string; endsAt: string }[]) => list.map((s) => `${halls.find((x) => x.id === s.spaceId)?.name}, ${formatWhen(s.startsAt, s.endsAt, ctx.timeZone)}`).join("; ");
  await logEvent(ctx, now, { action: "times_changed", detail: `Halls and times are now: ${text(sessions)}.`, departments: ["events", "housekeeping", "maintenance", "kitchen", "store", "frontdesk", "fb"], before: text(e.sessions), after: text(sessions) });
  await tellWaiting(ctx);
}

export async function holdDate(ctx: EventCtx, id: string): Promise<void> {
  const e = await getEvent(ctx, id);
  if (!isOpenStage(e.stage)) throw new EventError("Only an enquiry or a quote can hold a date.", 409);
  if (hasHall(e)) throw new EventError("The date is already held.", 409);
  await setSessions(ctx, id, e.sessions, { hold: true });
}

export async function extendHold(ctx: EventCtx, id: string, pin?: string): Promise<void> {
  const e = await getEvent(ctx, id);
  if (!isOpenStage(e.stage) || !hasHall(e)) throw new EventError("There is no hold to extend.", 409);
  const by = e.holdExtensions >= 1 ? await ctx.approve("rate_change", pin) : null;
  const until = new Date(Math.max(Date.now(), Date.parse(e.holdExpiresAt!)) + ctx.settings.holdDays * 86_400_000).toISOString();
  const { data, error } = await hotelDb(ctx.db).from("event_space_blocks").update({ hold_expires_at: until }).eq("tenant_id", ctx.tenantId).eq("event_id", id).eq("state", "held").select("id");
  check(error);
  if (!data?.length) throw new EventError("The hold has just run out. Hold the date again.", 409);
  await patchEvent(ctx, id, { hold_expires_at: until, hold_extensions: e.holdExtensions + 1, hold_warned_at: null });
  await logEvent(ctx, e, { action: "hold_extended", detail: `Hold extended to ${localParts(until, ctx.timeZone).date}.`, approvedName: by?.name });
}

/** Gives the hall back. The times stay on the booking so the date can be held again. */
export async function releaseHall(ctx: EventCtx, id: string): Promise<void> {
  check((await hotelDb(ctx.db).from("event_space_blocks").delete().eq("tenant_id", ctx.tenantId).eq("event_id", id)).error);
  await patchEvent(ctx, id, { hold_expires_at: null });
}

export async function dropHold(ctx: EventCtx, id: string): Promise<void> {
  const e = await getEvent(ctx, id);
  if (!isOpenStage(e.stage)) throw new EventError("Only an enquiry or a quote has a hold.", 409);
  await releaseHall(ctx, id);
  await logEvent(ctx, e, { action: "hold_dropped", detail: "The date was given back." });
  await tellWaiting(ctx);
}

export async function setWaiting(ctx: EventCtx, id: string, waiting: boolean): Promise<void> {
  const e = await getEvent(ctx, id);
  if (!isOpenStage(e.stage) || (waiting && (hasHall(e) || !e.sessions.length))) throw new EventError("Only a booking with a date it does not hold can wait.", 409);
  await patchEvent(ctx, id, { waiting_since: waiting ? new Date().toISOString() : null });
  await logEvent(ctx, e, { action: waiting ? "waiting" : "stopped_waiting", detail: waiting ? "Waiting for the date to be free." : "No longer waiting for the date." });
}

/** Tells staff when a date somebody waits for is free. Nobody gets the date by themselves. */
export async function tellWaiting(ctx: EventCtx): Promise<void> {
  const waiting = (await loadEvents(ctx.db, ctx.tenantId, { waiting: true, stages: ["enquiry", "quoted"] })).filter((e) => e.sessions.length && e.startsAt && Date.parse(e.startsAt) > Date.now());
  if (!waiting.length) return;
  const halls = await loadHalls(ctx.db, ctx.tenantId);
  for (const e of waiting) {
    if ((await findClashes(ctx, halls, e.sessions, e.id)).length) continue;
    await sendAlert({
      tenantId: ctx.tenantId, type: "event_date_free", title: `The date for ${e.code} is free`, body: `${e.customerName} is waiting for ${e.sessions[0]!.hallName}, ${formatWhen(e.startsAt!, e.endsAt!, ctx.timeZone)}. Call them and hold the date.`,
      entityType: "event", entityId: e.id, dedupeHours: 24, toUserId: e.ownerUserId,
    });
  }
}

// ---------------------------------------------------------------- the bill

export type ExtraInput = { itemId: string | null; description: string; unit: string; quantity: number; perGuest: boolean; unitPrice: number; revenue: "hall" | "food"; approvedName: string; signature: string | null };

const departmentsFor = (l: { kind: string; revenue: string }): EventDepartment[] =>
  l.revenue === "food" ? ["events", "kitchen", "fb", "store"] : l.kind === "package" || l.kind === "included" ? ["events", "kitchen", "fb", "store", "housekeeping", "maintenance"] : ["events", "store", "housekeeping", "maintenance"];
const onTheDay = (e: Pick<EventRecord, "stage">) => e.stage === "in_progress" || e.stage === "finished";

/** A price lower than the price list needs approval once it passes the hotel's discount limit. */
async function checkPrice(ctx: EventCtx, listPrice: number | null, price: number, pin?: string) {
  if (listPrice == null || price >= listPrice || listPrice <= 0) return null;
  return ((listPrice - price) / listPrice) * 100 > ctx.settings.discountLimitPercent ? ctx.approve("discount_over_limit", pin) : null;
}

export async function addExtra(ctx: EventCtx, id: string, input: ExtraInput, pin?: string): Promise<void> {
  const e = await getEvent(ctx, id);
  mustChangeBill(e);
  const item = input.itemId ? (await loadEventItems(ctx.db, ctx.tenantId)).find((i) => i.id === input.itemId && i.active) : null;
  if (input.itemId && !item) throw new EventError("That item is not on the price list.");
  if (onTheDay(e) && !input.approvedName.trim()) throw new EventError("Write the name of the organiser who asked for this.");
  const by = await checkPrice(ctx, item?.price ?? null, input.unitPrice, pin);
  const row = {
    kind: "extra", revenue: item?.revenue ?? input.revenue, food_percent: 0, description: item?.name ?? input.description.trim(), unit: item?.unit ?? (input.unit.trim() || "each"),
    quantity: input.quantity, per_guest: input.perGuest, unit_price: input.unitPrice, item_id: item?.id ?? null,
  };
  if (!row.description) throw new EventError("Say what this is for.");
  check((await hotelDb(ctx.db).from("event_lines").insert({
    ...row, tenant_id: ctx.tenantId, event_id: id, added_on_day: onTheDay(e), approved_name: input.approvedName.trim() || null, signature: input.signature, approved_by: by?.id ?? null,
    created_by: ctx.user?.id ?? null, created_by_name: ctx.user?.name ?? null,
  })).error);
  await logEvent(ctx, e, { action: "extra_added", detail: `Added: ${row.description}, ${input.quantity} ${row.unit}${row.per_guest ? " for each guest" : ""}.`, departments: departmentsFor(row), approvedName: by?.name, after: nairaEvent(input.unitPrice) });
}

export async function changeLine(ctx: EventCtx, id: string, lineId: string, input: { description: string; quantity: number; unitPrice: number }, pin?: string): Promise<void> {
  const e = await getEvent(ctx, id);
  mustChangeBill(e);
  const line = e.lines.find((l) => l.id === lineId);
  if (!line || line.kind === "discount" || line.kind === "damage") throw new EventError("That line can't be changed. Remove it and add it again.", 404);
  if (line.kind === "included" && input.unitPrice !== 0) throw new EventError("This is included in the package. Add it as an extra to charge for it.");
  if (line.kind === "hall" && input.quantity !== 1) throw new EventError("Change the hall's time instead.");
  // Less money than was agreed: the discount limit applies to the line, whether by price or by number.
  const before = lineQuantity(line, 1) * line.unitPrice;
  const after = lineQuantity({ ...line, quantity: input.quantity }, 1) * input.unitPrice;
  const by = onTheDay(e) && after < before ? await ctx.approve("void", pin) : await checkPrice(ctx, line.unitPrice, input.unitPrice, pin);
  check((await hotelDb(ctx.db).from("event_lines").update({ description: input.description.trim() || line.description, quantity: input.quantity, unit_price: input.unitPrice, approved_by: by?.id ?? null }).eq("tenant_id", ctx.tenantId).eq("id", lineId).is("voided_at", null)).error);
  const changedWork = input.quantity !== line.quantity || (input.description.trim() && input.description.trim() !== line.description);
  await logEvent(ctx, e, {
    action: "line_changed", detail: changedWork ? `Changed: ${line.description}, from ${line.quantity} to ${input.quantity} ${line.unit}.` : "A price changed.", departments: changedWork ? departmentsFor(line) : [], approvedName: by?.name,
    before: { quantity: line.quantity, price: line.unitPrice }, after: { quantity: input.quantity, price: input.unitPrice },
  });
}

export async function removeLine(ctx: EventCtx, id: string, lineId: string, reason: string, pin?: string): Promise<void> {
  const e = await getEvent(ctx, id);
  mustChangeBill(e);
  const line = e.lines.find((l) => l.id === lineId);
  if (!line) throw new EventError("That line was not found.", 404);
  if (line.kind === "hall") throw new EventError("Change the halls and times instead.");
  const by = isLiveStage(e.stage) && line.kind !== "discount" && line.kind !== "included" ? await ctx.approve("void", pin) : null;
  const gone = line.kind === "package" ? e.lines.filter((l) => l.kind === "included" || l.id === line.id).map((l) => l.id) : [line.id];
  await voidLines(ctx, gone, reason || "Removed");
  if (line.kind === "package" && e.sessions.length) {
    const halls = await loadHalls(ctx.db, ctx.tenantId);
    await syncHallLines(ctx, e, e.sessions, halls, false, e.lines.some((l) => l.priceNote === "Included in the package"));
  }
  await logEvent(ctx, e, { action: "line_removed", detail: `Removed: ${line.description}.${reason ? ` ${reason}` : ""}`, departments: line.kind === "discount" || line.kind === "damage" ? [] : departmentsFor(line), approvedName: by?.name });
}

type Pack = Awaited<ReturnType<typeof loadPackages>>[number];
async function insertPackage(ctx: EventCtx, eventId: string, p: Pack): Promise<void> {
  const base = { tenant_id: ctx.tenantId, event_id: eventId, package_id: p.id, created_by: ctx.user?.id ?? null, created_by_name: ctx.user?.name ?? null };
  const rows = [
    { ...base, kind: "package", revenue: "hall", food_percent: p.foodPercent, description: p.name, unit: p.priceKind === "per_guest" ? "guest" : "package", quantity: 1, per_guest: p.priceKind === "per_guest", min_quantity: p.priceKind === "per_guest" ? p.minGuests : null, unit_price: p.price, item_id: null },
    ...p.items.map((i) => ({ ...base, kind: "included", revenue: "hall", food_percent: 0, description: i.description, unit: "each", quantity: i.quantity, per_guest: i.perGuest, min_quantity: null, unit_price: 0, item_id: i.itemId })),
  ];
  check((await hotelDb(ctx.db).from("event_lines").insert(rows)).error);
}

export async function applyPackage(ctx: EventCtx, id: string, packageId: string): Promise<void> {
  const e = await getEvent(ctx, id);
  if (!isOpenStage(e.stage) && e.stage !== "confirmed") throw new EventError("The package can't change once the event has started.", 409);
  const p = (await loadPackages(ctx.db, ctx.tenantId)).find((x) => x.id === packageId && x.active);
  if (!p) throw new EventError("That package is not on sale.");
  const old = e.lines.filter((l) => l.kind === "package" || l.kind === "included").map((l) => l.id);
  const wasIncluded = e.lines.some((l) => l.priceNote === "Included in the package");
  if (e.sessions.length) await syncHallLines(ctx, e, e.sessions, await loadHalls(ctx.db, ctx.tenantId), p.includesHall, wasIncluded !== p.includesHall);
  await insertPackage(ctx, id, p);
  if (old.length) await voidLines(ctx, old, "Another package was chosen");
  await logEvent(ctx, e, { action: "package_set", detail: `Package: ${p.name}.`, departments: ["events", "kitchen", "fb", "store", "housekeeping", "maintenance"] });
}

export async function setDiscount(ctx: EventCtx, id: string, amount: number, reason: string, pin?: string): Promise<void> {
  const e = await getEvent(ctx, id);
  mustChangeBill(e);
  const old = e.lines.filter((l) => l.kind === "discount");
  let by: { id: string | null; name: string } | null = null;
  if (amount > 0) {
    if (!reason.trim()) throw new EventError("Say why the discount is given.");
    const line = { kind: "discount" as const, revenue: "hall" as const, foodPercent: 0, quantity: 1, perGuest: false, minQuantity: null, unitPrice: amount };
    const totals = billTotals([...e.lines.filter((l) => l.kind !== "discount"), line], billedGuests(e), e.terms.charges);
    if (amount > roundMoney(totals.hall + totals.food)) throw new EventError("The discount is more than the bill.");
    if (discountPercent(totals) > ctx.settings.discountLimitPercent + 1e-9) by = await ctx.approve("discount_over_limit", pin);
    check((await hotelDb(ctx.db).from("event_lines").insert({ tenant_id: ctx.tenantId, event_id: id, kind: "discount", revenue: "hall", description: `Discount: ${reason.trim()}`, unit: "each", quantity: 1, unit_price: amount, approved_by: by?.id ?? null, created_by: ctx.user?.id ?? null, created_by_name: ctx.user?.name ?? null })).error);
  }
  if (old.length) await voidLines(ctx, old.map((l) => l.id), "Discount changed");
  await logEvent(ctx, e, { action: "discount", detail: amount > 0 ? `Discount of ${nairaEvent(amount)}: ${reason.trim()}` : "Discount removed.", approvedName: by?.name });
}

export async function setGuests(ctx: EventCtx, id: string, kind: "expected" | "final" | "actual", guests: number, pin?: string): Promise<void> {
  const e = await getEvent(ctx, id);
  mustChangeBill(e);
  if (kind !== "actual") {
    const halls = await loadHalls(ctx.db, ctx.tenantId);
    checkSessions(halls, e.sessions, e.sessions.length ? guests : 0, e.sessions);
  }
  let by: { name: string } | null = null;
  const agreed = e.guestsFinal ?? e.guestsExpected;
  if (kind === "expected") {
    if (e.guestsFinal != null) throw new EventError("The final number is already agreed. Change the final number instead.", 409);
    await patchEvent(ctx, id, { guests_expected: guests });
  } else if (kind === "final") {
    if (!isLiveStage(e.stage)) throw new EventError("Confirm the event before agreeing the final number.", 409);
    const date = eventDate(ctx, e);
    const late = date ? todayFor(ctx) > addDays(date, -e.terms.finalNumbersDays) : false;
    if (guests < agreed && (late || onTheDay(e))) by = await ctx.approve("discount_over_limit", pin);
    await patchEvent(ctx, id, { guests_final: guests, guests_final_at: new Date().toISOString() });
  } else {
    if (!onTheDay(e)) throw new EventError("Start the event before writing down how many guests came.", 409);
    if (e.guestsActual != null && guests < e.guestsActual && e.guestsActual > agreed) by = await ctx.approve("void", pin);
    await patchEvent(ctx, id, { guests_actual: guests });
  }
  const before = kind === "actual" ? e.guestsActual : agreed;
  await logEvent(ctx, e, { action: "guests_changed", detail: `${kind === "expected" ? "Expected guests" : kind === "final" ? "Final guest number" : "Guests who came"}: ${before != null && before !== guests ? `from ${before} to ${guests}` : guests}.`, departments: ["events", "kitchen", "fb", "store", "housekeeping"], approvedName: by?.name, before, after: guests });
}

export async function addExtraTime(ctx: EventCtx, id: string, input: { sessionId: string; hours: number; pricePerHour: number | null; approvedName: string; signature: string | null }, pin?: string): Promise<void> {
  const e = await getEvent(ctx, id);
  if (e.stage !== "in_progress" && e.stage !== "finished") throw new EventError("Extra time is added on the day. Before that, change the hall's end time.", 409);
  const s = e.sessions.find((x) => x.id === input.sessionId);
  if (!s) throw new EventError("That hall and time was not found.", 404);
  if (!input.approvedName.trim()) throw new EventError("Write the name of the organiser who asked for this.");
  const halls = await loadHalls(ctx.db, ctx.tenantId);
  const hall = halls.find((x) => x.id === s.spaceId);
  if (!hall) throw new EventError("That hall was not found.", 404);
  const list = extraHourPrice(hall, s.startsAt, pricingRules(ctx.settings), ctx.timeZone);
  const price = input.pricePerHour ?? list;
  if (!list && input.pricePerHour == null) throw new EventError(`${hall.name} has no extra-hour price. Type the price for one hour.`);
  const by = await checkPrice(ctx, list || null, price, pin);
  const endsAt = new Date(Date.parse(s.endsAt) + input.hours * 3_600_000).toISOString();
  await place(ctx, id, e.sessions.map((x) => (x.id === s.id ? { ...x, endsAt } : x)), "confirmed", null, halls);
  check((await hotelDb(ctx.db).from("event_lines").insert({
    tenant_id: ctx.tenantId, event_id: id, session_id: s.id, kind: "extra_time", revenue: "hall", description: `Extra time: ${hall.name}`, unit: "hour", quantity: input.hours, unit_price: price, added_on_day: true,
    approved_name: input.approvedName.trim(), signature: input.signature, approved_by: by?.id ?? null, created_by: ctx.user?.id ?? null, created_by_name: ctx.user?.name ?? null,
  })).error);
  await logEvent(ctx, e, { action: "extra_time", detail: `${hall.name} now ends at ${localParts(endsAt, ctx.timeZone).time} (${input.hours} more hour${input.hours === 1 ? "" : "s"}).`, departments: ["events", "housekeeping", "maintenance", "kitchen", "fb"], approvedName: by?.name });
}

export async function setPaymentStages(ctx: EventCtx, id: string, rules: StageRule[]): Promise<void> {
  const problem = stageRulesError(rules);
  if (problem) throw new EventError(problem);
  const e = await getEvent(ctx, id);
  mustChangeBill(e);
  await patchEvent(ctx, id, { terms: { ...e.terms, paymentStages: rules } });
  await syncStages(ctx, id, rules, eventDate(ctx, e));
  await logEvent(ctx, e, { action: "stages_changed", detail: `Payment stages: ${rules.map((r) => `${r.label} ${r.percent}%`).join(", ")}.`, before: e.terms.paymentStages, after: rules });
}

// ---------------------------------------------------------------- quotes

export const fingerprintOf = (e: EventRecord) => quoteFingerprint({ guests: billedGuests(e), sessions: e.sessions, lines: e.lines, charges: e.terms.charges });

export async function sendQuote(ctx: EventCtx, id: string): Promise<number> {
  const e = await getEvent(ctx, id);
  if (!isOpenStage(e.stage) && e.stage !== "confirmed") throw new EventError("A quote can't be made at this stage.", 409);
  if (!e.sessions.length) throw new EventError("Add the hall and time first.");
  const m = eventMoney(e, todayFor(ctx));
  if (!(m.totals.total > 0)) throw new EventError("There is nothing to charge for yet.");
  const h = hotelDb(ctx.db);
  const snapshot: QuoteSnapshot = {
    title: e.title, eventType: e.eventType, customerName: e.customerName, company: e.company, phone: e.phone, email: e.email, guests: m.guests,
    sessions: e.sessions.map((s) => ({ hallName: s.hallName, title: s.title, startsAt: s.startsAt, endsAt: s.endsAt, layout: s.layout })),
    lines: e.lines.map((l) => ({ kind: l.kind, revenue: l.revenue, foodPercent: l.foodPercent, quantity: l.quantity, perGuest: l.perGuest, minQuantity: l.minQuantity, unitPrice: l.unitPrice, description: l.description, unit: l.unit, priceNote: l.priceNote })),
    charges: e.terms.charges, totals: m.totals, stages: e.stages.map((s) => ({ label: s.label, percent: s.percent, dueOn: s.dueOn })), cancellationSteps: e.terms.cancellationSteps, cautionFee: e.terms.cautionFee, terms: e.terms.text, fingerprint: fingerprintOf(e),
  };
  const version = (e.quotes[0]?.version ?? 0) + 1;
  const { data, error } = await h.from("event_quotes").insert({ tenant_id: ctx.tenantId, event_id: id, version, snapshot, total: m.totals.total, valid_until: addDays(todayFor(ctx), ctx.settings.quoteValidDays), created_by: ctx.user?.id ?? null, created_by_name: ctx.user?.name ?? null }).select("id").single();
  if (error?.code === "23505") throw new EventError("Someone else has just made a quote for this event. Reload the page.", 409);
  check(error);
  check((await h.from("event_quotes").update({ status: "replaced" }).eq("tenant_id", ctx.tenantId).eq("event_id", id).eq("status", "sent").neq("id", (data as { id: string }).id)).error);
  if (e.stage === "enquiry") await patchEvent(ctx, id, { stage: "quoted" }, ["enquiry"]);
  await logEvent(ctx, e, { action: "quote_made", detail: `Quote ${version} made for ${nairaEvent(m.totals.total)}.` });
  return version;
}

export async function acceptQuote(ctx: EventCtx, id: string, input: { quoteId: string; name: string; how: "staff" | "online"; signature: string | null }): Promise<void> {
  const e = await getEvent(ctx, id);
  if (!isOpenStage(e.stage) && e.stage !== "confirmed") throw new EventError("This quote can no longer be accepted.", 409);
  const q = e.quotes.find((x) => x.id === input.quoteId);
  if (!q) throw new EventError("That quote was not found.", 404);
  const state = quoteState({ status: q.status, validUntil: q.validUntil, fingerprint: q.snapshot.fingerprint }, { today: todayFor(ctx), fingerprint: fingerprintOf(e) });
  const why = { accepted: "This quote is already accepted.", expired: "This quote has run out. Make a new one.", changed: "The booking has changed since this quote was made. Make a new one.", replaced: "A newer quote has taken its place.", declined: "This quote was declined." };
  if (state !== "open") throw new EventError(why[state], 409);
  // The date must really be there before the customer is told yes.
  if (!hasHall(e)) await holdDate(ctx, id);
  const { data, error } = await hotelDb(ctx.db).from("event_quotes").update({ status: "accepted", accepted_at: new Date().toISOString(), accepted_name: input.name.trim(), accepted_how: input.how, accepted_by: ctx.user?.id ?? null, signature: input.signature }).eq("tenant_id", ctx.tenantId).eq("id", q.id).eq("status", "sent").select("id");
  check(error);
  if (!data?.length) throw new EventError("This quote has just been answered.", 409);
  await logEvent(ctx, e, { action: "quote_accepted", detail: `Quote ${q.version} accepted by ${input.name.trim()}${input.how === "online" ? " online" : ""}.` });
  if (input.how === "online") {
    await sendAlert({ tenantId: ctx.tenantId, type: "event_quote_accepted", title: `${e.code} quote accepted`, body: `${input.name.trim()} accepted the quote for ${e.title}, ${nairaEvent(q.total)}.${isLiveStage(e.stage) ? "" : " Collect the deposit to confirm the date."}`, entityType: "event", entityId: id, toUserId: e.ownerUserId });
  }
}

export async function declineQuote(ctx: EventCtx, id: string, quoteId: string): Promise<void> {
  const e = await getEvent(ctx, id);
  const { data, error } = await hotelDb(ctx.db).from("event_quotes").update({ status: "declined" }).eq("tenant_id", ctx.tenantId).eq("event_id", id).eq("id", quoteId).eq("status", "sent").select("version");
  check(error);
  if (!data?.length) throw new EventError("This quote has already been answered.", 409);
  await logEvent(ctx, e, { action: "quote_declined", detail: `Quote ${(data[0] as { version: number }).version} declined by the customer.` });
}

// ---------------------------------------------------------------- stages

/** Hotel-owned equipment that events on at the same time need more of than there is. */
export async function shortagesFor(ctx: EventCtx, e: EventRecord): Promise<EquipmentShortage[]> {
  if (!e.startsAt || !e.endsAt) return [];
  const [items, others] = await Promise.all([
    loadEventItems(ctx.db, ctx.tenantId),
    loadEvents(ctx.db, ctx.tenantId, { from: e.startsAt, until: e.endsAt, stages: ["enquiry", "quoted", "confirmed", "in_progress"] }),
  ]);
  const owned = items.filter((i) => i.hotelOwned && i.ownedQuantity != null);
  // Held dates count too, so two bookings are flagged before either is confirmed.
  const all = [e, ...others.filter((o) => o.id !== e.id && hasHall(o))];
  const needs = all.flatMap((o) => {
    const wanted = new Map<string, number>();
    for (const l of o.lines) if (l.itemId) wanted.set(l.itemId, (wanted.get(l.itemId) ?? 0) + lineQuantity(l, billedGuests(o)));
    return [...wanted].flatMap(([itemId, quantity]) => o.sessions.map((s) => ({ eventId: o.id, code: o.code, title: o.title, itemId, quantity, startsAt: new Date(Date.parse(s.startsAt) - s.setupMinutes * 60_000).toISOString(), endsAt: new Date(Date.parse(s.endsAt) + s.cleanupMinutes * 60_000).toISOString() })));
  });
  return equipmentShortages(needs, owned.map((i) => ({ id: i.id, name: i.name, owned: i.ownedQuantity }))).filter((x) => x.events.some((v) => v.eventId === e.id));
}

export async function markLost(ctx: EventCtx, id: string, reason: string): Promise<void> {
  const e = await getEvent(ctx, id);
  if (!isOpenStage(e.stage)) throw new EventError("A confirmed event is cancelled, not lost.", 409);
  const m = eventMoney(e, todayFor(ctx));
  if (m.paid > 0 || m.cautionHeld > 0) throw new EventError("Give the customer's money back first.", 409);
  await patchEvent(ctx, id, { stage: "lost", lost_reason: reason, waiting_since: null, follow_up_on: null }, ["enquiry", "quoted"]);
  await Promise.all([releaseHall(ctx, id), logEvent(ctx, e, { action: "lost", detail: `Lost: ${reason}` })]);
  await tellWaiting(ctx);
}

export async function reopenLost(ctx: EventCtx, id: string): Promise<void> {
  const e = await getEvent(ctx, id);
  if (e.stage !== "lost") throw new EventError("Only a lost booking can be opened again.", 409);
  await patchEvent(ctx, id, { stage: e.quotes.length ? "quoted" : "enquiry", lost_reason: null }, ["lost"]);
  await logEvent(ctx, e, { action: "reopened", detail: "The booking was opened again. No date is held." });
}

/** Locks the date. Either the first payment stage is paid, or someone allowed to approves going ahead without it. */
export async function confirmEvent(ctx: EventCtx, id: string, pin?: string): Promise<{ shortages: EquipmentShortage[] }> {
  const e = await getEvent(ctx, id);
  if (!isOpenStage(e.stage)) throw new EventError("This event is already confirmed or has ended.", 409);
  if (!e.sessions.length) throw new EventError("Add the hall and time first.");
  if (Date.parse(e.endsAt!) < Date.now()) throw new EventError("That date has already passed.");
  const m = eventMoney(e, todayFor(ctx));
  const depositPaid = m.stages.length > 0 && m.totals.total > 0 && m.stages[0]!.left <= 0;
  const by = depositPaid ? null : await ctx.approve("rate_change", pin);
  const halls = await loadHalls(ctx.db, ctx.tenantId);
  await place(ctx, id, e.sessions, "confirmed", null, halls);
  try {
    await patchEvent(ctx, id, { stage: "confirmed", confirmed_at: new Date().toISOString(), confirmed_by: ctx.user?.id ?? null, confirmed_how: depositPaid ? "deposit" : "manager", waiting_since: null }, ["enquiry", "quoted"]);
  } catch (err) {
    // Lost to someone else's change. If that ended the booking, the hall must not stay taken.
    const now = await getEvent(ctx, id);
    if (!isLiveStage(now.stage)) await releaseHall(ctx, id);
    throw err;
  }
  const now = { ...e, stage: "confirmed" as const };
  await logEvent(ctx, now, { action: "confirmed", detail: depositPaid ? "Confirmed. The deposit is paid." : "Confirmed without the deposit.", departments: ["events", "kitchen", "fb", "store", "housekeeping", "maintenance", "frontdesk", "accounts"], approvedName: by?.name });
  await sendAlert({ tenantId: ctx.tenantId, type: "event_confirmed", title: `${e.code} ${e.title} is confirmed`, body: `${e.sessions.map((s) => s.hallName).filter((x, i, a) => a.indexOf(x) === i).join(", ")}, ${formatWhen(e.startsAt!, e.endsAt!, ctx.timeZone)}, ${m.guests} guests. Open the event sheet to see what to prepare.`, entityType: "event", entityId: id });
  return { shortages: await shortagesFor(ctx, now) };
}

export async function startEvent(ctx: EventCtx, id: string): Promise<void> {
  const e = await getEvent(ctx, id);
  if (e.stage !== "confirmed") throw new EventError("Only a confirmed event can start.", 409);
  if (Date.parse(e.startsAt!) - Date.now() > 24 * 3_600_000) throw new EventError("It is too early to start this event.");
  await patchEvent(ctx, id, { stage: "in_progress", started_at: new Date().toISOString() }, ["confirmed"]);
  await logEvent(ctx, e, { action: "started", detail: "The event started." });
}

export async function finishEvent(ctx: EventCtx, id: string): Promise<void> {
  const e = await getEvent(ctx, id);
  if (e.stage !== "in_progress") throw new EventError("Only an event that has started can finish.", 409);
  if (e.guestsActual == null) throw new EventError("Write down how many guests came first.");
  await patchEvent(ctx, id, { stage: "finished", finished_at: new Date().toISOString() }, ["in_progress"]);
  await logEvent(ctx, e, { action: "finished", detail: "The event finished. The hall can be checked and cleaned." });
}

// ---------------------------------------------------------------- the sheet's own details

export async function setPlan(ctx: EventCtx, id: string, p: { menu: MenuItem[]; dietaryNotes: string; contacts: EventContact[]; vendors: EventVendor[] }): Promise<void> {
  const e = await getEvent(ctx, id);
  mustChangeBill(e);
  if (p.vendors.length && !ctx.settings.outsideVendorsAllowed && JSON.stringify(p.vendors) !== JSON.stringify(e.vendors)) throw new EventError("This hotel does not allow outside vendors. A manager can change that in Halls and prices.");
  await patchEvent(ctx, id, { menu: p.menu, dietary_notes: p.dietaryNotes.trim() || null, contacts: p.contacts, vendors: p.vendors });
  const food = JSON.stringify(p.menu) !== JSON.stringify(e.menu) || (e.dietaryNotes ?? "") !== p.dietaryNotes.trim();
  const people = JSON.stringify([p.contacts, p.vendors]) !== JSON.stringify([e.contacts, e.vendors]);
  if (!food && !people) return;
  await logEvent(ctx, e, { action: "plan_changed", detail: food ? "The menu, serving times or dietary notes changed." : "The contacts or outside vendors changed.", departments: food ? ["events", "kitchen", "fb", "store"] : ["events", "frontdesk", "housekeeping", "maintenance"], before: food ? e.menu : null, after: food ? p.menu : null });
}

export async function setFollowUp(ctx: EventCtx, id: string, p: { on: string | null; note: string; repeatsYearly: boolean }): Promise<void> {
  const e = await getEvent(ctx, id);
  await patchEvent(ctx, id, { follow_up_on: p.on, follow_up_note: p.note.trim() || null, repeats_yearly: p.repeatsYearly });
  await logEvent(ctx, e, { action: "follow_up", detail: p.on ? `Follow up on ${p.on}.` : "Follow-up cleared." });
}
