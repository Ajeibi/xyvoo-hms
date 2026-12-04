import { NextResponse } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/hms/audit";
import { postingDate } from "@/lib/hms/business-date";
import { hasFullHotelAccess } from "@/lib/hms/department-access";
import { requireOutletApi } from "@/lib/hms/outlet-access";
import { addLogEntry, deleteLogEntry, loadLogEntry, updateLogEntry } from "@/lib/hms/outlet-daily-log";
import { DailyLogSchema, canEditLogEntry } from "@/lib/hms/outlet-report-rules";

/*
 * The daily log of a point of sale (outlets plan, Phase 10). Anyone holding the outlet writes an entry for today's
 * business date. Its author changes it the same day; the HOD or an owner/admin changes or removes any entry, and
 * may write one for an earlier day. A paused outlet's HOD still writes (Phase 0: reports and log stay open).
 */

type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({ slug: z.string().min(1), action: z.enum(["add", "update", "delete"]).default("add"), entry: z.unknown() });

export async function POST(req: Request, { params }: Ctx) {
  try {
    const { id } = await params;
    const body = Body.parse(await req.json());
    const auth = await requireOutletApi(body.slug, id);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const { service, tenant, outlet } = auth;
    const manages = hasFullHotelAccess(auth.role, auth.departmentRole) || auth.staffLevel === "hod";
    const today = await postingDate(service, tenant.id);
    const actor = { userId: auth.actor.userId, name: auth.actor.name };

    if (body.action === "delete") {
      const entryId = z.object({ id: z.string().uuid() }).parse(body.entry).id;
      if (!manages) return NextResponse.json({ error: "Only the head of this point of sale can remove an entry." }, { status: 403 });
      const found = await loadLogEntry(service, tenant.id, outlet.id, entryId);
      if (!found) return NextResponse.json({ error: "That entry isn't there any more." }, { status: 404 });
      const r = await deleteLogEntry(service, tenant.id, outlet.id, entryId);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
      await recordAudit(service, {
        tenantId: tenant.id,
        action: "outlet_log_entry_removed",
        entityType: "outlet",
        entityId: outlet.id,
        before: { outlet: outlet.name, date: found.businessDate, author: found.authorName },
      });
      return NextResponse.json({ ok: true });
    }

    const entry = DailyLogSchema.parse(body.entry);
    const text = { notes: entry.notes, incidents: entry.incidents, handover: entry.handover };

    if (body.action === "update") {
      if (!entry.id) return NextResponse.json({ error: "Which entry?" }, { status: 400 });
      const found = await loadLogEntry(service, tenant.id, outlet.id, entry.id);
      if (!found) return NextResponse.json({ error: "That entry isn't there any more." }, { status: 404 });
      if (!canEditLogEntry(found, { userId: actor.userId, manages }, today)) {
        return NextResponse.json({ error: "You can change your own entry on the day you wrote it. Ask the head of this point of sale to change it." }, { status: 403 });
      }
      const r = await updateLogEntry(service, tenant.id, outlet.id, entry.id, text);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
      return NextResponse.json({ ok: true, entry: r.value });
    }

    const date = entry.businessDate ?? today;
    if (date > today) return NextResponse.json({ error: "You can't write the log for a day that hasn't started." }, { status: 400 });
    if (date !== today && !manages) return NextResponse.json({ error: "Only the head of this point of sale can write for an earlier day." }, { status: 403 });
    const r = await addLogEntry(service, tenant.id, outlet.id, actor, date, text);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
    if (entry.incidents) {
      await recordAudit(service, {
        tenantId: tenant.id,
        action: "outlet_log_incident",
        entityType: "outlet",
        entityId: outlet.id,
        after: { outlet: outlet.name, date, incident: entry.incidents.slice(0, 300) },
      });
    }
    return NextResponse.json({ ok: true, entry: r.value });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || "Invalid input." }, { status: 400 });
    console.error("[outlet log]", error);
    return NextResponse.json({ error: "Unable to save." }, { status: 500 });
  }
}
