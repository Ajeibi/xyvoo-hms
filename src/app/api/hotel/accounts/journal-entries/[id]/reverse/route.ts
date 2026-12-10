import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getAccountsCapabilities } from "@/lib/hms/accounts-rbac";
import { reverseJournalEntry } from "@/lib/hms/journal-entries";
import { offlineMetaSchema, runOfflineAction } from "@/lib/hms/offline-contract";
import { closedPeriodRefusal, isClosedBooksError, periodClosedRefusal } from "@/lib/hms/offline-clash";

const BodySchema = offlineMetaSchema.extend({ slug: z.string().min(1), memo: z.string().max(240).optional() });

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = BodySchema.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getAccountsCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canReverseJournalEntry) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "accounts-journal-reverse",
      endpoint: `/api/hotel/accounts/journal-entries/${id}/reverse`,
      meta: body,
      handler: async (ctx) => {
        // The reversal is dated today, so a month closed today refuses it the same way as a new entry.
        const today = new Date().toISOString().slice(0, 10);
        const closed = await closedPeriodRefusal(auth.service, auth.tenant.id, today);
        if (closed) return { ...closed, record: { type: "journal_entry", ref: id } };
        const result = await reverseJournalEntry(auth.service, {
          tenantId: auth.tenant.id,
          journalEntryId: id,
          actorUserId: auth.user.id,
          memo: body.memo,
          ...(body.clientRef ? { id: ctx.entityId } : {}),
        });
        if (!result.ok) {
          if (isClosedBooksError(result.error)) return { ...periodClosedRefusal(today), record: { type: "journal_entry", ref: id } };
          if (/duplicate key|journal_entries_pkey/i.test(result.error)) return { duplicate: true, result: { id: ctx.entityId } };
          // Reversed by someone else in the meantime: a clash, filed for the head of accounts if it waited offline.
          if (/already been reversed/i.test(result.error)) {
            return { refused: "Someone else already reversed this entry, so it wasn't reversed a second time.", code: "conflict", status: 409, record: { type: "journal_entry", ref: id } };
          }
          return { refused: result.error, status: 400 };
        }
        return { ok: true, entityType: "journal_entry", entityId: result.id, result: { id: result.id } };
      },
    });
    return NextResponse.json(out.body, { status: out.status });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    console.error("[journal-entries/[id]/reverse POST]", e);
    return NextResponse.json({ error: "Failed to reverse journal entry." }, { status: 500 });
  }
}
