import type { SupabaseClient } from "@supabase/supabase-js";
import { sendAlert } from "@/lib/hms/alerts";
import { recordAudit } from "@/lib/hms/audit";
import { addDaysToDate, getHotelTimeZone, hotelLocalDate, hotelLocalHour } from "@/lib/hms/business-date";
import { getLowStockLevels } from "@/lib/hms/inventory-stock";
import { outletKey } from "@/lib/hms/outlet-keys";
import { loadOutlets } from "@/lib/hms/outlets";
import { hotelDayStart } from "@/lib/hms/reports/dates";
import { money } from "@/lib/hms/manager/rules";
import { loadManagerSettings, missingTable, personName, type Spender } from "@/lib/hms/manager/spend";

/*
 * One report per department per day for the general manager. The figures are worked out here; the head of
 * department adds a note and sends it. At the hour the manager set, the ones not sent go on their own, marked as
 * sent without a note. Figures are brought up to date once the day is over.
 */

export type Figure = { label: string; value: string; n: number; /** Worth the manager's attention. */ watch?: boolean; /** As at the moment of the report, so it is never worked out again later. */ now?: boolean };
export type ReportDepartment = { key: string; label: string; roles: readonly string[] };
export type DepartmentReport = { department: string; label: string; date: string; figures: Figure[]; note: string | null; sentByName: string | null; sentAt: string; auto: boolean };

const DEPARTMENTS: readonly ReportDepartment[] = [
  { key: "frontdesk", label: "Front Desk", roles: ["Front Desk"] },
  { key: "cashier", label: "Cashier", roles: ["Cashier"] },
  { key: "fb", label: "Food & Beverage", roles: ["F&B Staff"] },
  { key: "kitchen", label: "Kitchen", roles: ["Kitchen"] },
  { key: "housekeeping", label: "Housekeeping", roles: ["Housekeeping", "Housekeeping Inspector"] },
  { key: "maintenance", label: "Maintenance", roles: ["Maintenance"] },
  { key: "store", label: "Store", roles: ["Store / Inventory"] },
  { key: "procurement", label: "Procurement", roles: ["Procurement"] },
  { key: "events", label: "Events", roles: ["Events"] },
  { key: "accounts", label: "Accounts", roles: ["Accounts"] },
  { key: "hr", label: "HR", roles: ["HR Manager"] },
];

/** Every department that reports: the hotel's own and each point of sale. */
export async function reportDepartments(service: SupabaseClient, tenantId: string): Promise<ReportDepartment[]> {
  const outlets = await loadOutlets(tenantId, service);
  return [...DEPARTMENTS, ...outlets.filter((o) => o.status === "active").map((o) => ({ key: outletKey(o.id), label: o.name, roles: [outletKey(o.id)] }))];
}

export const departmentsOf = (all: readonly ReportDepartment[], departmentRoles: readonly string[]) => all.filter((d) => d.roles.some((r) => departmentRoles.includes(r)));

const count = (label: string, n: number, watch = false): Figure => ({ label, value: n.toLocaleString("en-NG"), n, ...(watch && n > 0 ? { watch: true } : {}) });
const asAt = (f: Figure): Figure => ({ ...f, now: true });
const cash = (label: string, n: number, watch = false): Figure => ({ label, value: money(Math.round(n * 100) / 100), n, ...(watch && Math.abs(n) > 0.005 ? { watch: true } : {}) });

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Reads every row, a page at a time, so a busy day is never cut short. A failed read must not pass for a zero. */
async function rows(query: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: { message: string } | null }>): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) return out;
  }
}
async function total(q: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const { count: n, error } = await q;
  if (error) throw new Error(error.message);
  return n ?? 0;
}
const sum = (list: any[], pick: (r: any) => unknown) => list.reduce((s, r) => s + (Number(pick(r)) || 0), 0);

/** A department's figures for one hotel day. "Now" figures (still open, unpaid) are as at the moment it is worked out. */
export async function departmentFigures(service: SupabaseClient, tenantId: string, department: string, date: string, timeZone: string): Promise<Figure[]> {
  const from = hotelDayStart(date, timeZone);
  const to = hotelDayStart(addDaysToDate(date, 1), timeZone);
  const h = service.schema("hotel");
  const head = { count: "exact" as const, head: true };
  const on = (table: string, columns: string, at = "created_at") => rows((a, b) => h.from(table).select(columns).eq("tenant_id", tenantId).gte(at, from).lt(at, to).order("id").range(a, b));
  const inDay = (table: string, at: string) => h.from(table).select("id", head).eq("tenant_id", tenantId).gte(at, from).lt(at, to);
  const now = (table: string) => h.from(table).select("id", head).eq("tenant_id", tenantId);

  switch (department) {
    case "frontdesk": {
      const [arrived, left, inHouse, lines] = await Promise.all([
        total(inDay("reservations", "checked_in_at")),
        total(inDay("reservations", "checked_out_at")),
        total(now("reservations").eq("status", "checked_in")),
        on("folio_transactions", "id, kind, amount, voided_at"),
      ]);
      const live = lines.filter((l) => !l.voided_at);
      const of = (kind: string) => sum(live.filter((l) => l.kind === kind), (l) => Math.abs(l.amount));
      return [
        count("Checked in", arrived),
        count("Checked out", left),
        asAt(count("Rooms in use", inHouse)),
        cash("Payments taken", of("payment")),
        cash("Discounts given", of("discount"), true),
        cash("Refunds given", of("refund"), true),
        count("Charges cancelled", lines.filter((l) => l.voided_at && l.kind === "charge").length, true),
      ];
    }
    case "cashier": {
      const [receipts, shifts, paidOut] = await Promise.all([
        on("cashier_receipts", "id, amount, voided_at", "issued_at"),
        on("cash_float_sessions", "id, variance", "closed_at"),
        on("cashier_shift_events", "id, kind, amount"),
      ]);
      return [
        cash("Receipts issued", sum(receipts.filter((r) => !r.voided_at), (r) => r.amount)),
        count("Receipts cancelled", receipts.filter((r) => r.voided_at).length, true),
        count("Drawers closed", shifts.length),
        cash("Drawer differences", sum(shifts, (s) => s.variance), true),
        cash("Cash paid out of drawers", sum(paidOut.filter((e) => e.kind === "paid_out"), (e) => e.amount), true),
      ];
    }
    case "events": {
      const [confirmed, enquiries, money, finished, open] = await Promise.all([
        total(inDay("events", "confirmed_at")),
        total(inDay("events", "created_at")),
        on("event_payments", "id, direction, amount, status", "recorded_at"),
        total(inDay("events", "finished_at")),
        total(now("events").eq("stage", "finished")),
      ]);
      const live = money.filter((m) => m.status === "recorded");
      return [
        count("New bookings and enquiries", enquiries),
        count("Events confirmed", confirmed),
        count("Events finished", finished),
        cash("Money taken", sum(live.filter((m) => m.direction === "in"), (m) => m.amount)),
        cash("Money given back", sum(live.filter((m) => m.direction === "out"), (m) => m.amount), true),
        asAt(count("Finished but bill not closed", open, true)),
      ];
    }
    case "fb": {
      const [closed, voided, open] = await Promise.all([
        on("fb_orders", "id, subtotal", "closed_at"),
        on("fb_orders", "id, subtotal", "voided_at"),
        total(now("fb_orders").in("status", ["open", "sent_to_kitchen", "ready"])),
      ]);
      return [
        count("Bills settled", closed.length),
        cash("Sales", sum(closed, (o) => o.subtotal)),
        count("Orders cancelled", voided.length, true),
        cash("Value of cancelled orders", sum(voided, (o) => o.subtotal), true),
        asAt(count("Bills still open", open)),
      ];
    }
    case "kitchen": {
      const [cooked, waiting] = await Promise.all([on("fb_orders", "id, sent_to_kitchen_at, kitchen_ready_at", "kitchen_ready_at"), total(now("fb_orders").eq("status", "sent_to_kitchen"))]);
      const times = cooked.filter((o) => o.sent_to_kitchen_at).map((o) => (Date.parse(o.kitchen_ready_at) - Date.parse(o.sent_to_kitchen_at)) / 60_000);
      const average = times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : 0;
      return [count("Orders cooked", cooked.length), { label: "Average time to cook", value: times.length ? `${average} min` : "–", n: average }, asAt(count("Orders still cooking", waiting))];
    }
    case "housekeeping": {
      const [cleaned, inspected, waiting] = await Promise.all([
        total(inDay("housekeeping_tasks", "completed_at")),
        on("housekeeping_tasks", "id, inspection_result", "inspected_at"),
        total(now("housekeeping_tasks").in("status", ["dirty", "cleaning_in_progress"])),
      ]);
      return [count("Rooms cleaned", cleaned), count("Rooms inspected", inspected.length), count("Failed inspection", inspected.filter((t) => t.inspection_result === "fail").length, true), asAt(count("Still to clean", waiting))];
    }
    case "maintenance": {
      const [opened, done, open, urgent, parts] = await Promise.all([
        total(inDay("maintenance_work_orders", "created_at")),
        total(inDay("maintenance_work_orders", "completed_at")),
        total(now("maintenance_work_orders").in("status", ["open", "assigned", "in_progress", "on_hold"])),
        total(now("maintenance_work_orders").in("status", ["open", "assigned", "in_progress", "on_hold"]).lt("sla_due_at", new Date().toISOString())),
        on("maintenance_work_order_parts", "id, qty, unit_cost, bought"),
      ]);
      const value = (list: any[]) => sum(list, (p) => Number(p.qty) * Number(p.unit_cost));
      return [
        count("Faults reported", opened),
        count("Faults fixed", done),
        asAt(count("Still open", open)),
        asAt(count("Past their due time", urgent, true)),
        cash("Parts bought", value(parts.filter((p) => p.bought)), true),
        cash("Parts used from the store", value(parts.filter((p) => !p.bought))),
      ];
    }
    case "store": {
      const [moves, low, waiting] = await Promise.all([
        on("inventory_stock_movements", "id, movement_type, qty, unit_cost_at_movement"),
        getLowStockLevels(service, tenantId),
        total(now("inventory_requisitions").eq("status", "pending")),
      ]);
      const value = (...types: string[]) => sum(moves.filter((m) => types.includes(m.movement_type)), (m) => Math.abs(Number(m.qty)) * (Number(m.unit_cost_at_movement) || 0));
      return [
        cash("Stock received", value("receipt")),
        cash("Stock issued", value("issue")),
        cash("Wasted", value("waste"), true),
        asAt(count("Items running low", low.length, true)),
        asAt(count("Stock requests waiting", waiting)),
      ];
    }
    case "procurement": {
      const [raised, waiting, due] = await Promise.all([
        on("purchase_orders", "id, total, fx_rate, status"),
        total(now("purchase_orders").eq("status", "pending_approval")),
        total(now("purchase_orders").in("status", ["approved", "ordered", "partially_received"])),
      ]);
      return [
        count("Orders raised", raised.length),
        cash("Value of orders raised", sum(raised.filter((o) => o.status !== "cancelled" && o.status !== "rejected"), (o) => Number(o.total) * (Number(o.fx_rate) || 1))),
        asAt(count("Orders waiting for approval", waiting, true)),
        asAt(count("Orders waiting for delivery", due)),
      ];
    }
    case "accounts": {
      const [paid, bills, unpaid] = await Promise.all([
        on("vendor_bill_payments", "id, total"),
        on("vendor_bills", "id, total, fx_rate, status"),
        rows((a, b) => h.from("vendor_bills").select("id, total, fx_rate, due_date").eq("tenant_id", tenantId).eq("status", "approved").order("id").range(a, b)),
      ]);
      const base = (list: any[]) => sum(list, (b) => Number(b.total) * (Number(b.fx_rate) || 1));
      return [
        cash("Paid to suppliers", sum(paid, (p) => p.total), true),
        cash("Supplier bills entered", base(bills.filter((b) => b.status !== "rejected" && b.status !== "cancelled"))),
        asAt(count("Bills not fully paid", unpaid.length)),
        asAt(count("Bills past their due date", unpaid.filter((b) => b.due_date && b.due_date < date).length, true)),
      ];
    }
    case "hr": {
      const [worked, onLeave, waiting] = await Promise.all([
        on("hr_time_entries", "id, employee_id", "clock_in"),
        total(now("hr_leave_requests").eq("status", "approved").lte("start_date", date).gte("end_date", date)),
        total(now("hr_leave_requests").eq("status", "pending")),
      ]);
      return [count("Staff who clocked in", new Set(worked.map((w) => w.employee_id)).size), count("Staff on leave", onLeave), asAt(count("Leave requests waiting", waiting, true))];
    }
    default: {
      const id = department.slice("outlet:".length);
      const sales = await rows((a, b) => h.from("outlet_sales").select("id, total, discount, voided_at").eq("tenant_id", tenantId).eq("outlet_id", id).gte("created_at", from).lt("created_at", to).order("id").range(a, b));
      const live = sales.filter((s) => !s.voided_at);
      return [count("Sales made", live.length), cash("Money from sales", sum(live, (s) => s.total)), cash("Discounts given", sum(live, (s) => s.discount), true), count("Sales cancelled", sales.length - live.length, true)];
    }
  }
}

/** The reports for one day, in the departments' own order. */
export async function listReports(service: SupabaseClient, tenantId: string, date: string, all: readonly ReportDepartment[]): Promise<DepartmentReport[]> {
  const { data } = await service.schema("hotel").from("department_reports").select("department, figures, note, sent_by, sent_by_name, sent_at").eq("tenant_id", tenantId).eq("report_date", date);
  const byKey = new Map((data ?? []).map((r) => [r.department as string, r]));
  return all.flatMap((d) => {
    const r = byKey.get(d.key);
    if (!r) return [];
    return [{ department: d.key, label: d.label, date, figures: (r.figures ?? []) as Figure[], note: r.note as string | null, sentByName: r.sent_by_name as string | null, sentAt: r.sent_at as string, auto: !r.sent_by }];
  });
}

/** The head of department sends today's report (or adds a note to one already sent). */
export async function sendReport(auth: Spender, department: ReportDepartment, note: string | null): Promise<{ error: string | null }> {
  const timeZone = await getHotelTimeZone(auth.service, auth.tenant.id).catch(() => "UTC");
  const date = hotelLocalDate(new Date(), timeZone);
  const figures = await departmentFigures(auth.service, auth.tenant.id, department.key, date, timeZone);
  const name = await personName(auth.service, auth.tenant.id, auth.user.id);
  const { error } = await auth.service
    .schema("hotel")
    .from("department_reports")
    .upsert(
      { tenant_id: auth.tenant.id, department: department.key, report_date: date, figures, note, final: false, sent_by: auth.user.id, sent_by_name: name, sent_at: new Date().toISOString() },
      { onConflict: "tenant_id,department,report_date" },
    );
  if (missingTable(error)) return { error: "Department reports aren't switched on for this hotel yet." };
  if (error) return { error: "Couldn't send the report. Try again." };
  await recordAudit(auth.service, { tenantId: auth.tenant.id, action: "department_report_sent", entityType: "department_report", after: { department: department.label, date, note } });
  await sendAlert({
    tenantId: auth.tenant.id,
    type: "department_report_sent",
    title: `${department.label}: today's report`,
    body: note ? `${name}: ${note}` : `${name} sent the ${department.label} report.`,
    severity: "info",
    metadata: { department: department.key, date },
  });
  return { error: null };
}

/** The day's final figures: the day's own counts brought up to date, the "as at" ones left as they were sent. */
export function closeFigures(sent: readonly Figure[], latest: readonly Figure[]): Figure[] {
  return latest.map((f) => (f.now ? (sent.find((s) => s.label === f.label) ?? f) : f));
}

const lastSweep = new Map<string, number>();
/** The sweep below, at most every ten minutes per hotel: run while a manager is looking, as the timer runs only once a day. */
export async function sweepNowAndThen(service: SupabaseClient, tenantId: string): Promise<void> {
  if (Date.now() - (lastSweep.get(tenantId) ?? 0) < 600_000) return;
  lastSweep.set(tenantId, Date.now());
  await sweepDepartmentReports(service, tenantId).catch((e) => console.warn("[department reports]", e));
}

/**
 * Sends the reports nobody sent, once their hour has come, and brings yesterday's figures up to date. Safe to run
 * any number of times: one row per department per day. Returns how many were sent.
 */
export async function sweepDepartmentReports(service: SupabaseClient, tenantId: string, now = new Date()): Promise<number> {
  const settings = await loadManagerSettings(service, tenantId);
  if (!settings.ready) return 0;
  const timeZone = await getHotelTimeZone(service, tenantId).catch(() => "UTC");
  const today = hotelLocalDate(now, timeZone);
  const yesterday = addDaysToDate(today, -1);
  const dates = hotelLocalHour(now, timeZone) >= settings.reportHour ? [yesterday, today] : [yesterday];

  const h = service.schema("hotel");
  const { data: existing, error } = await h.from("department_reports").select("department, report_date, final, figures").eq("tenant_id", tenantId).in("report_date", dates);
  if (error) return 0;
  const have = new Map((existing ?? []).map((r) => [`${r.department}|${r.report_date}`, Boolean(r.final)]));
  const before = new Map((existing ?? []).map((r) => [`${r.department}|${r.report_date}`, (r.figures ?? []) as Figure[]]));
  const all = await reportDepartments(service, tenantId);
  const { data: members } = await h.from("memberships").select("department_role").eq("tenant_id", tenantId);
  const staffed = new Set((members ?? []).map((m) => m.department_role as string | null));

  let sent = 0;
  for (const date of dates) {
    const over = date !== today;
    const missing: string[] = [];
    await Promise.all(
      all.map(async (d) => {
        const known = have.get(`${d.key}|${date}`);
        if (known === true || (known === false && !over)) return;
        try {
          const figures = await departmentFigures(service, tenantId, d.key, date, timeZone);
          if (known === false) {
            await h.from("department_reports").update({ figures: closeFigures(before.get(`${d.key}|${date}`) ?? [], figures), final: true }).eq("tenant_id", tenantId).eq("department", d.key).eq("report_date", date);
            return;
          }
          // A department the hotel doesn't run: nobody works in it and nothing happened.
          if (!d.roles.some((r) => staffed.has(r)) && figures.every((f) => f.n === 0)) return;
          const { data: made } = await h
            .from("department_reports")
            .upsert({ tenant_id: tenantId, department: d.key, report_date: date, figures, final: over }, { onConflict: "tenant_id,department,report_date", ignoreDuplicates: true })
            .select("id");
          if (made?.length) missing.push(d.label);
        } catch (e) {
          console.warn("[department report]", d.key, e);
        }
      }),
    );
    if (missing.length) {
      sent += missing.length;
      await sendAlert({
        tenantId,
        type: "department_reports_in",
        title: `Department reports for ${new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}`,
        body: `Sent without a note from the head of department: ${missing.join(", ")}.`,
        severity: "info",
        metadata: { date },
      });
    }
  }
  return sent;
}
