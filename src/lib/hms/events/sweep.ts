import type { SupabaseClient } from "@supabase/supabase-js";
import { sendAlert } from "@/lib/hms/alerts";
import { getHotelTimeZone } from "@/lib/hms/business-date";
import { EventError, check, hotelDb, loadEventSettings } from "@/lib/hms/events/spaces";
import { ALERT_SCOPE, hasHall, tellWaiting, todayFor, type EventCtx } from "@/lib/hms/events/bookings";
import { eventMoney, loadEvents, type EventRecord } from "@/lib/hms/events/load";
import { EVENT_DEPARTMENT_LABEL, addDays, daysBetween, isLiveStage, isOpenStage, localParts, nairaEvent, type EventDepartment } from "@/lib/hms/events/shared";

/* What time does to events: holds run out, payments fall due, tasks and calls come round. Safe to run again and again. */

export type SweepResult = { released: number; warned: number; payments: number; numbers: number; tasks: number; followUps: number };

/** A context with nobody signed in. Anything that needs a manager is refused. */
export async function systemCtx(db: SupabaseClient, tenantId: string, currency = "NGN"): Promise<EventCtx> {
  const [settings, timeZone] = await Promise.all([loadEventSettings(db, tenantId), getHotelTimeZone(db, tenantId)]);
  return { db, tenantId, timeZone, currency, settings, user: null, approve: async () => { throw new EventError("A manager must do this.", 403); } };
}

/** Frees dates whose hold has run out and tells whoever is waiting. Also run whenever the events page opens. */
export async function releaseExpired(ctx: EventCtx): Promise<number> {
  const { data, error } = await hotelDb(ctx.db).rpc("event_release_expired", { p_tenant_id: ctx.tenantId });
  check(error);
  const ids = ((data ?? []) as unknown[]).map((r) => (typeof r === "string" ? r : String(Object.values(r as object)[0])));
  if (!ids.length) return 0;
  for (const e of await loadEvents(ctx.db, ctx.tenantId, { ids })) {
    await sendAlert({ tenantId: ctx.tenantId, type: "event_hold_released", title: `${e.code} date released`, body: `The hold for ${e.title} (${e.customerName}) ran out, so the date is free again. Hold it again if they still want it.`, severity: "warning", entityType: "event", entityId: e.id });
  }
  await tellWaiting(ctx);
  return ids.length;
}

type PaymentNotice = { label: string; dueOn: string | null; left: number; late: boolean };
/** `tellCustomer` also writes to the customer, where the hotel has a way to. */
export async function runEventSweep(db: SupabaseClient, tenantId: string, tellCustomer?: (e: EventRecord, stage: PaymentNotice) => Promise<void>): Promise<SweepResult> {
  const ctx = await systemCtx(db, tenantId);
  const h = hotelDb(db);
  const out: SweepResult = { released: await releaseExpired(ctx), warned: 0, payments: 0, numbers: 0, tasks: 0, followUps: 0 };
  const today = todayFor(ctx);
  const now = Date.now();
  const stamp = () => new Date().toISOString();
  const events = await loadEvents(db, tenantId, { stages: ["enquiry", "quoted", "confirmed", "in_progress", "finished"] });

  for (const e of events) {
    const base = { tenantId, entityType: "event", entityId: e.id } as const;
    if (e.holdExpiresAt && !e.holdWarnedAt && isOpenStage(e.stage) && hasHall(e) && Date.parse(e.holdExpiresAt) - now < 24 * 3_600_000) {
      const at = localParts(e.holdExpiresAt, ctx.timeZone);
      await sendAlert({ ...base, type: "event_hold_expiring", title: `${e.code} hold ends soon`, body: `The date for ${e.title} (${e.customerName}${e.phone ? `, ${e.phone}` : ""}) is released on ${at.date} at ${at.time} unless the deposit is paid.`, severity: "warning" });
      check((await h.from("events").update({ hold_warned_at: stamp() }).eq("tenant_id", tenantId).eq("id", e.id)).error);
      out.warned += 1;
    }

    if (isLiveStage(e.stage)) {
      const money = eventMoney(e, today);
      for (const s of money.stages) {
        const row = e.stages.find((x) => x.id === s.id);
        if (!row || s.state === "paid" || !row.dueOn) continue;
        const late = row.dueOn < today;
        if (late ? row.lateAlertedAt : row.remindedAt || daysBetween(today, row.dueOn) > 2) continue;
        await sendAlert({ ...base, type: late ? "event_payment_late" : "event_payment_due", title: late ? `${e.code} payment is late` : `${e.code} payment due`, body: `${e.customerName} ${late ? "should have paid" : "should pay"} ${nairaEvent(s.left)} (${row.label}) by ${row.dueOn} for ${e.title}.`, severity: late ? "warning" : "info" });
        check((await h.from("event_payment_stages").update(late ? { late_alerted_at: stamp() } : { reminded_at: stamp() }).eq("tenant_id", tenantId).eq("id", s.id)).error);
        await tellCustomer?.(e, { label: row.label, dueOn: row.dueOn, left: s.left, late }).catch((err) => console.error("[events] reminder", err instanceof Error ? err.message : err));
        out.payments += 1;
      }
    }

    if (e.stage === "confirmed" && e.guestsFinal == null && e.startsAt) {
      const day = localParts(e.startsAt, ctx.timeZone).date;
      if (day >= today && daysBetween(today, day) <= e.terms.finalNumbersDays) {
        const sent = await sendAlert({ ...base, type: "event_final_numbers", title: `${e.code} needs final guest numbers`, body: `${e.title} is on ${day}. Ask ${e.customerName} how many guests are coming, so the kitchen can plan.`, dedupeHours: 20 });
        if (sent.id) out.numbers += 1;
      }
    }

    if (e.followUpOn && e.followUpOn <= today) out.followUps += await followUp(e.id, `Call ${e.customerName}${e.phone ? ` on ${e.phone}` : ""} about ${e.title}.${e.followUpNote ? ` ${e.followUpNote}` : ""}`, e.code);
  }

  // Lost and finished events can also carry a call to make; a yearly one comes round two months early.
  const { data: ended, error } = await h.from("events").select("id,number,title,customer_name,phone,follow_up_on,follow_up_note,repeats_yearly,starts_at").eq("tenant_id", tenantId).in("stage", ["closed", "lost", "cancelled"]).or(`follow_up_on.lte.${today},repeats_yearly.eq.true`).limit(1000);
  check(error);
  for (const r of (ended ?? []) as { id: string; number: number; title: string; customer_name: string; phone: string | null; follow_up_on: string | null; follow_up_note: string | null; repeats_yearly: boolean; starts_at: string | null }[]) {
    const code = `EV-${String(r.number).padStart(4, "0")}`;
    const who = `${r.customer_name}${r.phone ? ` on ${r.phone}` : ""}`;
    if (r.follow_up_on && r.follow_up_on <= today) out.followUps += await followUp(r.id, `Call ${who} about ${r.title}.${r.follow_up_note ? ` ${r.follow_up_note}` : ""}`, code);
    else if (r.repeats_yearly && r.starts_at && yearlyCallDue(localParts(r.starts_at, ctx.timeZone).date, today)) out.followUps += await followUp(r.id, `${r.title} comes round again in about two months. Call ${who} before they book elsewhere.`, code, 24 * 40);
  }

  async function followUp(id: string, body: string, code: string, dedupeHours = 24 * 7) {
    const sent = await sendAlert({ tenantId, type: "event_follow_up", title: `${code} call to make`, body, entityType: "event", entityId: id, dedupeHours });
    return sent.id ? 1 : 0;
  }

  const { data: tasks, error: taskError } = await h.from("event_tasks").select("id,event_id,department,title,due_at,assigned_to").eq("tenant_id", tenantId).is("done_at", null).lte("due_at", new Date(now + 12 * 3_600_000).toISOString()).limit(1000);
  check(taskError);
  const live = new Map(events.filter((e) => isLiveStage(e.stage)).map((e) => [e.id, e]));
  const groups = new Map<string, { eventId: string; department: string; titles: string[] }>();
  for (const t of (tasks ?? []) as { event_id: string; department: string; title: string }[]) {
    if (!live.has(t.event_id)) continue;
    const key = `${t.event_id}:${t.department}`;
    const g = groups.get(key) ?? { eventId: t.event_id, department: t.department, titles: [] };
    g.titles.push(t.title);
    groups.set(key, g);
  }
  if (groups.size) {
    // One message per department a day. The alert's own check is per event, which would silence the second department.
    const { data: sent } = await h.from("notifications").select("entity_id,metadata").eq("tenant_id", tenantId).eq("type", "event_task_due").gte("created_at", new Date(now - 20 * 3_600_000).toISOString()).limit(1000);
    const already = new Set(((sent ?? []) as { entity_id: string; metadata: { eventDepartment?: string } | null }[]).map((n) => `${n.entity_id}:${n.metadata?.eventDepartment ?? ""}`));
    for (const [key, g] of groups) {
      if (already.has(key)) continue;
      const e = live.get(g.eventId)!;
      await sendAlert({ tenantId, type: "event_task_due", title: `${e.code}: ${g.titles.length} task${g.titles.length === 1 ? "" : "s"} due`, body: `${EVENT_DEPARTMENT_LABEL[g.department as EventDepartment]} for ${e.title}: ${g.titles.slice(0, 5).join("; ")}${g.titles.length > 5 ? "; and more" : ""}.`, entityType: "event", entityId: e.id, metadata: { eventDepartment: g.department }, department: ALERT_SCOPE[g.department as EventDepartment] ?? null });
      out.tasks += 1;
    }
  }
  return out;
}

/** True in the fortnight that starts 60 days before the date comes round again. */
export function yearlyCallDue(eventDay: string, today: string): boolean {
  const year = Number(today.slice(0, 4));
  return [year, year + 1].some((y) => {
    if (y <= Number(eventDay.slice(0, 4))) return false;
    // 29 February is treated as the 28th in other years.
    const next = `${y}${eventDay.slice(4) === "-02-29" ? "-02-28" : eventDay.slice(4)}`;
    return today >= addDays(next, -60) && today < addDays(next, -46);
  });
}
