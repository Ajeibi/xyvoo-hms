import { NextResponse } from "next/server";
import { z } from "zod";
import { holdForManager } from "@/lib/hms/manager/spend";
import { cashOut } from "@/lib/hms/manager/cash-out";
import { requireHotelApiMember } from "@/lib/hms/hotel-api-auth";
import { getAccountsCapabilities } from "@/lib/hms/accounts-rbac";
import { ACCOUNTS_DEPARTMENTS, listJournalEntries, postJournalEntry } from "@/lib/hms/journal-entries";
import { offlineMetaSchema, runOfflineAction } from "@/lib/hms/offline-contract";
import { closedPeriodRefusal, isClosedBooksError, periodClosedRefusal } from "@/lib/hms/offline-clash";

const LineSchema = z.object({
  accountId: z.string().uuid(),
  department: z.enum(ACCOUNTS_DEPARTMENTS).nullable().optional(),
  description: z.string().max(240).nullable().optional(),
  debit: z.number().min(0),
  credit: z.number().min(0),
});

const PostBody = offlineMetaSchema.extend({
  slug: z.string().min(1),
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date."),
  memo: z.string().min(1).max(240),
  reference: z.string().max(120).nullable().optional(),
  lines: z.array(LineSchema).min(2),
});

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const slug = url.searchParams.get("slug");
    if (!slug) return NextResponse.json({ error: "slug required" }, { status: 400 });

    const auth = await requireHotelApiMember(slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getAccountsCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canAccess) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    const entries = await listJournalEntries(auth.service, auth.tenant.id, { limit: 200 });
    return NextResponse.json({ entries });
  } catch (e) {
    console.error("[journal-entries GET]", e);
    return NextResponse.json({ error: "Failed to load journal entries." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = PostBody.parse(await req.json());
    const auth = await requireHotelApiMember(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const caps = getAccountsCapabilities({ membershipRole: auth.role, departmentRoles: auth.departmentRoles });
    if (!caps.canPostJournalEntry) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

    // Plan section 6 (OF-9): a journal made offline into a month closed since lands in Needs attention, not the books.
    const out = await runOfflineAction({
      service: auth.service,
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      kind: "accounts-journal",
      endpoint: "/api/hotel/accounts/journal-entries",
      meta: body,
      handler: async (ctx) => {
        const closed = await closedPeriodRefusal(auth.service, auth.tenant.id, body.entryDate);
        if (closed) return closed;
        const { amount, detail } = await cashOut(auth.service, auth.tenant.id, body.lines);
        if (amount > 0) {
          const { entryDate, memo, reference = null, lines } = body;
          const held = await holdForManager(auth, {
            kind: "cash_journal",
            title: memo,
            amount,
            detail: [...detail, { label: "Date", value: entryDate }],
            payload: { entryDate, memo, reference, lines },
            // One request per action, so a second send of the same one isn't asked for twice.
            subject: body.clientRef ?? null,
          });
          if (held) return held.ok ? { ok: true, entityType: "spend_request", entityId: held.id, result: { held: true, notice: held.message } } : { refused: held.error, status: 409 };
        }
        const result = await postJournalEntry(auth.service, {
          // A stable id only for an action with a reference: a second send hits the primary key.
          ...(body.clientRef ? { id: ctx.entityId } : {}),
          tenantId: auth.tenant.id,
          entryDate: body.entryDate,
          memo: body.memo,
          reference: body.reference ?? null,
          createdBy: auth.user.id,
          lines: body.lines.map((l) => ({
            accountId: l.accountId,
            department: l.department ?? null,
            description: l.description ?? null,
            debit: l.debit,
            credit: l.credit,
          })),
        });
        if (!result.ok) {
          if (isClosedBooksError(result.error)) return periodClosedRefusal(body.entryDate);
          if (/duplicate key|journal_entries_pkey/i.test(result.error)) return { duplicate: true, result: { id: ctx.entityId } };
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
    console.error("[journal-entries POST]", e);
    return NextResponse.json({ error: "Failed to post journal entry." }, { status: 500 });
  }
}
