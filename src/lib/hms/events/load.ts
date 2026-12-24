import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_EVENT_SETTINGS, check, hotelDb } from "@/lib/hms/events/spaces";
import {
  billTotals,
  billedGuests,
  eventCode,
  paymentTotals,
  stageStates,
  type BillLine,
  type BillTotals,
  type CancelStep,
  type EventCharges,
  type EventContact,
  type EventLineKind,
  type EventStage,
  type EventVendor,
  type Layout,
  type MenuItem,
  type PaymentStage,
  type PriceKind,
  type StageRule,
} from "@/lib/hms/events/shared";

/* Reading events: one loader for the calendar, the booking screen, reports and the timed checks. */

export type EventTerms = {
  charges: EventCharges;
  cancellationSteps: CancelStep[];
  paymentStages: StageRule[];
  cautionFee: number;
  finalNumbersDays: number;
  text: string;
};

export type EventSession = {
  id: string; spaceId: string; hallName: string; title: string; startsAt: string; endsAt: string;
  setupMinutes: number; cleanupMinutes: number; layout: Layout; priceKind: PriceKind;
};
export type EventLine = BillLine & {
  id: string; sessionId: string | null; kind: EventLineKind; description: string; unit: string; itemId: string | null; packageId: string | null;
  priceNote: string | null; addedOnDay: boolean; approvedName: string | null; signature: string | null; photos: string[]; createdByName: string | null; createdAt: string;
};
export type QuoteSnapshot = {
  title: string; eventType: string; customerName: string; company: string | null; phone: string | null; email: string | null; guests: number;
  sessions: { hallName: string; title: string; startsAt: string; endsAt: string; layout: Layout }[];
  lines: (BillLine & { description: string; unit: string; priceNote: string | null })[];
  charges: EventCharges; totals: BillTotals; stages: PaymentStage[]; cancellationSteps: CancelStep[]; cautionFee: number; terms: string; fingerprint: string;
};
export type EventQuote = {
  id: string; version: number; status: "sent" | "accepted" | "replaced" | "declined"; snapshot: QuoteSnapshot; total: number; validUntil: string;
  createdByName: string | null; createdAt: string; acceptedAt: string | null; acceptedName: string | null; acceptedHow: "staff" | "online" | null; signature: string | null;
};
export type EventPayment = {
  id: string; kind: "bill" | "caution"; direction: "in" | "out" | "kept"; method: "cash" | "pos" | "transfer" | null; amount: number; taxPosted: number;
  reference: string | null; status: "recorded" | "rejected" | "reversed"; receiptNumber: number | null; reason: string | null; photos: string[];
  approvedName: string | null; journalEntryId: string | null; recordedBy: string; recordedByName: string | null; recordedAt: string;
};
export type EventTask = { id: string; department: string; title: string; dueAt: string | null; assignedName: string | null; workOrderId: string | null; doneAt: string | null; doneByName: string | null };
export type EventCost = { id: string; kind: string; description: string; amount: number; createdByName: string | null; createdAt: string };
export type EventLogEntry = { id: string; at: string; userName: string | null; approvedName: string | null; action: string; detail: string | null; departments: string[]; sheetVersion: number | null };

export type EventRecord = {
  id: string; number: number; code: string; title: string; eventType: string; stage: EventStage; source: "staff" | "website";
  customerId: string | null; customerName: string; company: string | null; phone: string | null; email: string | null;
  guestsExpected: number; guestsFinal: number | null; guestsFinalAt: string | null; guestsActual: number | null;
  ownerUserId: string | null; ownerName: string | null; terms: EventTerms; notes: string | null; menu: MenuItem[]; dietaryNotes: string | null;
  contacts: EventContact[]; vendors: EventVendor[]; startsAt: string | null; endsAt: string | null;
  holdExpiresAt: string | null; holdExtensions: number; holdBy: string | null; holdWarnedAt: string | null; holdReleasedAt: string | null; waitingSince: string | null;
  confirmedAt: string | null; confirmedHow: "deposit" | "manager" | null; sheetVersion: number; sheetIssuedAt: string | null; startedAt: string | null; finishedAt: string | null;
  inspection: EventInspection | null; lostReason: string | null; cancelledAt: string | null; cancelReason: string | null; cancelFee: number | null;
  closedAt: string | null; closeTotals: (BillTotals & { guests: number; paid: number; owed: number; /** Cancelled events only: what was kept, and the tax in it. */ kept?: number; taxKept?: number }) | null; closeJournalId: string | null; invoiceId: string | null;
  roomGroupId: string | null; roomsPaidBy: "organiser" | "some" | "guests"; organiserRoomIds: string[]; roomsDecision: string | null;
  repeatsYearly: boolean; followUpOn: string | null; followUpNote: string | null; feedback: { rating: number; comment: string; at: string } | null; createdAt: string;
  sessions: EventSession[]; lines: EventLine[]; payments: EventPayment[]; stages: (PaymentStage & { id: string; remindedAt: string | null; lateAlertedAt: string | null })[];
};
export type EventInspection = { state: "good" | "damaged"; note: string; before: string[]; after: string[]; byName: string; at: string };
export type EventDetail = EventRecord & { quotes: EventQuote[]; tasks: EventTask[]; costs: EventCost[]; log: EventLogEntry[]; seen: { department: string; version: number; byName: string | null; at: string }[] };

/* eslint-disable @typescript-eslint/no-explicit-any -- rows come from tables that are not in the generated types */
type Page = PromiseLike<{ data: any[] | null; error: any }>;
/** Every row of a query, past the database's 1,000-row page. */
export async function allRows(page: (from: number, to: number) => Page): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    check(error, "The events couldn't be loaded.");
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) return out;
  }
}
const chunks = <T,>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

export function mapPayment(r: any): EventPayment {
  return {
    id: r.id, kind: r.kind, direction: r.direction, method: r.method, amount: Number(r.amount), taxPosted: Number(r.tax_posted ?? 0), reference: r.reference, status: r.status,
    receiptNumber: r.receipt_number, reason: r.reason, photos: r.photos ?? [], approvedName: r.approved_name, journalEntryId: r.journal_entry_id,
    recordedBy: r.recorded_by, recordedByName: r.recorded_by_name, recordedAt: r.recorded_at,
  };
}

function mapEvent(r: any): Omit<EventRecord, "sessions" | "lines" | "payments" | "stages"> {
  const t = r.terms ?? {};
  const d = DEFAULT_EVENT_SETTINGS;
  return {
    id: r.id, number: r.number, code: eventCode(r.number), title: r.title, eventType: r.event_type, stage: r.stage, source: r.source,
    customerId: r.customer_id, customerName: r.customer_name, company: r.company, phone: r.phone, email: r.email,
    guestsExpected: r.guests_expected, guestsFinal: r.guests_final, guestsFinalAt: r.guests_final_at, guestsActual: r.guests_actual,
    ownerUserId: r.owner_user_id, ownerName: r.owner_name,
    terms: {
      charges: t.charges ?? d.charges, cancellationSteps: t.cancellationSteps ?? d.cancellationSteps, paymentStages: t.paymentStages ?? d.paymentStages,
      cautionFee: Number(t.cautionFee ?? 0), finalNumbersDays: Number(t.finalNumbersDays ?? d.finalNumbersDays), text: t.text ?? "",
    },
    notes: r.notes, menu: r.menu ?? [], dietaryNotes: r.dietary_notes, contacts: r.contacts ?? [], vendors: r.vendors ?? [],
    startsAt: r.starts_at, endsAt: r.ends_at, holdExpiresAt: r.hold_expires_at, holdExtensions: r.hold_extensions, holdBy: r.hold_by, holdWarnedAt: r.hold_warned_at,
    holdReleasedAt: r.hold_released_at, waitingSince: r.waiting_since, confirmedAt: r.confirmed_at, confirmedHow: r.confirmed_how,
    sheetVersion: r.sheet_version, sheetIssuedAt: r.sheet_issued_at, startedAt: r.started_at, finishedAt: r.finished_at, inspection: r.inspection,
    lostReason: r.lost_reason, cancelledAt: r.cancelled_at, cancelReason: r.cancel_reason, cancelFee: r.cancel_fee == null ? null : Number(r.cancel_fee),
    closedAt: r.closed_at, closeTotals: r.close_totals, closeJournalId: r.close_journal_id, invoiceId: r.invoice_id,
    roomGroupId: r.room_group_id, roomsPaidBy: r.rooms_paid_by, organiserRoomIds: r.organiser_room_ids ?? [], roomsDecision: r.rooms_decision,
    repeatsYearly: r.repeats_yearly, followUpOn: r.follow_up_on, followUpNote: r.follow_up_note, feedback: r.feedback, createdAt: r.created_at,
  };
}

export type EventFilter = {
  ids?: string[];
  stages?: EventStage[];
  /** Events with any part inside this time. */
  from?: string;
  until?: string;
  search?: string;
  limit?: number;
  waiting?: boolean;
  createdFrom?: string;
  createdUntil?: string;
};

export async function loadEvents(db: SupabaseClient, tenantId: string, f: EventFilter = {}): Promise<EventRecord[]> {
  const h = hotelDb(db);
  const query = (from: number, to: number) => {
    let q = h.from("events").select("*").eq("tenant_id", tenantId);
    if (f.ids) q = q.in("id", f.ids);
    if (f.stages) q = q.in("stage", f.stages);
    if (f.from) q = q.gt("ends_at", f.from);
    if (f.until) q = q.lt("starts_at", f.until);
    if (f.createdFrom) q = q.gte("created_at", f.createdFrom);
    if (f.createdUntil) q = q.lt("created_at", f.createdUntil);
    if (f.waiting) q = q.not("waiting_since", "is", null);
    if (f.search) {
      // Commas, brackets and quotes would break out of the filter text.
      const s = f.search.replace(/[,()"\\%*]/g, " ").trim();
      const n = Number(s.replace(/^ev-?/i, ""));
      if (s) q = q.or([`title.ilike.%${s}%`, `customer_name.ilike.%${s}%`, `company.ilike.%${s}%`, `phone.ilike.%${s}%`, ...(Number.isInteger(n) && n > 0 && n < 1e9 ? [`number.eq.${n}`] : [])].join(","));
    }
    return q.order("created_at", { ascending: false }).order("id").range(from, to) as unknown as Page;
  };
  let rows: any[];
  if (f.limit) {
    const { data, error } = await query(0, f.limit - 1);
    check(error, "The events couldn't be loaded.");
    rows = data ?? [];
  } else rows = await allRows(query);
  if (!rows.length) return [];

  const children = async (table: string, columns = "*", order = "id") =>
    (await Promise.all(
      chunks(rows.map((r) => r.id as string), 80).map((ids) =>
        allRows((from, to) => {
          let q = h.from(table).select(columns).eq("tenant_id", tenantId).in("event_id", ids);
          if (table === "event_lines") q = q.is("voided_at", null);
          q = q.order(order);
          return (order === "id" ? q : q.order("id")).range(from, to) as unknown as Page;
        }),
      ),
    )).flat();
  const [sessions, lines, payments, stages, halls] = await Promise.all([
    children("event_sessions", "*", "starts_at"),
    children("event_lines", "*", "created_at"),
    children("event_payments", "*", "recorded_at"),
    children("event_payment_stages", "*", "position"),
    h.from("event_spaces").select("id,name").eq("tenant_id", tenantId),
  ]);
  check(halls.error, "The halls couldn't be loaded.");
  const hallName = new Map(((halls.data ?? []) as any[]).map((x) => [x.id, x.name]));
  const group = (list: any[]) => {
    const m = new Map<string, any[]>();
    for (const x of list) m.set(x.event_id, [...(m.get(x.event_id) ?? []), x]);
    return m;
  };
  const [bySession, byLine, byPayment, byStage] = [sessions, lines, payments, stages].map(group);
  return rows.map((r) => ({
    ...mapEvent(r),
    sessions: (bySession!.get(r.id) ?? []).map((s) => ({
      id: s.id, spaceId: s.space_id, hallName: hallName.get(s.space_id) ?? "Hall", title: s.title ?? "", startsAt: s.starts_at, endsAt: s.ends_at,
      setupMinutes: s.setup_minutes, cleanupMinutes: s.cleanup_minutes, layout: s.layout, priceKind: s.price_kind,
    })),
    lines: (byLine!.get(r.id) ?? []).map((l) => ({
      id: l.id, sessionId: l.session_id, kind: l.kind, revenue: l.revenue, foodPercent: Number(l.food_percent), description: l.description, unit: l.unit,
      quantity: Number(l.quantity), perGuest: l.per_guest, minQuantity: l.min_quantity == null ? null : Number(l.min_quantity), unitPrice: Number(l.unit_price),
      itemId: l.item_id, packageId: l.package_id, priceNote: l.price_note, addedOnDay: l.added_on_day, approvedName: l.approved_name, signature: l.signature,
      photos: l.photos ?? [], createdByName: l.created_by_name, createdAt: l.created_at,
    })),
    payments: (byPayment!.get(r.id) ?? []).map(mapPayment),
    stages: (byStage!.get(r.id) ?? []).map((s) => ({ id: s.id, label: s.label, percent: Number(s.percent), dueOn: s.due_on, remindedAt: s.reminded_at, lateAlertedAt: s.late_alerted_at })),
  }));
}

export async function loadEvent(db: SupabaseClient, tenantId: string, id: string): Promise<EventDetail | null> {
  const h = hotelDb(db);
  const [[event], quotes, tasks, costs, log, seen] = await Promise.all([
    loadEvents(db, tenantId, { ids: [id] }),
    h.from("event_quotes").select("*").eq("tenant_id", tenantId).eq("event_id", id).order("version", { ascending: false }),
    h.from("event_tasks").select("*").eq("tenant_id", tenantId).eq("event_id", id).order("due_at"),
    h.from("event_costs").select("*").eq("tenant_id", tenantId).eq("event_id", id).order("created_at"),
    h.from("event_log").select("*").eq("tenant_id", tenantId).eq("event_id", id).order("at", { ascending: false }).limit(200),
    h.from("event_sheet_seen").select("*").eq("tenant_id", tenantId).eq("event_id", id),
  ]);
  if (!event) return null;
  check(quotes.error ?? tasks.error ?? costs.error ?? log.error ?? seen.error, "The event couldn't be loaded.");
  return {
    ...event,
    quotes: ((quotes.data ?? []) as any[]).map((q) => ({
      id: q.id, version: q.version, status: q.status, snapshot: q.snapshot, total: Number(q.total), validUntil: q.valid_until, createdByName: q.created_by_name,
      createdAt: q.created_at, acceptedAt: q.accepted_at, acceptedName: q.accepted_name, acceptedHow: q.accepted_how, signature: q.signature,
    })),
    tasks: ((tasks.data ?? []) as any[]).map((t) => ({ id: t.id, department: t.department, title: t.title, dueAt: t.due_at, assignedName: t.assigned_name, workOrderId: t.work_order_id, doneAt: t.done_at, doneByName: t.done_by_name })),
    costs: ((costs.data ?? []) as any[]).map((c) => ({ id: c.id, kind: c.kind, description: c.description, amount: Number(c.amount), createdByName: c.created_by_name, createdAt: c.created_at })),
    log: ((log.data ?? []) as any[]).map((l) => ({ id: l.id, at: l.at, userName: l.user_name, approvedName: l.approved_name, action: l.action, detail: l.detail, departments: l.departments ?? [], sheetVersion: l.sheet_version })),
    seen: ((seen.data ?? []) as any[]).map((s) => ({ department: s.department, version: s.version, byName: s.seen_by_name, at: s.seen_at })),
  };
}

export type EventMoney = ReturnType<typeof eventMoney>;
/** The bill and what has been paid, worked out from an event. Safe in the browser. */
export function eventMoney(e: Pick<EventRecord, "lines" | "payments" | "stages" | "terms" | "guestsExpected" | "guestsFinal" | "guestsActual" | "stage" | "cancelFee">, today: string) {
  const guests = billedGuests(e);
  const totals = billTotals(e.lines, guests, e.terms.charges);
  const paid = paymentTotals(e.payments);
  // A cancelled event owes its fee, not its bill. A lost one owes nothing.
  const total = e.stage === "cancelled" ? (e.cancelFee ?? 0) : e.stage === "lost" ? 0 : totals.total;
  return { guests, totals, ...paid, total, owed: Math.round(Math.max(0, total - paid.paid) * 100) / 100, credit: Math.round(Math.max(0, paid.paid - total) * 100) / 100, stages: stageStates(e.stages, totals.total, paid.paid, today) };
}
