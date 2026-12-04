import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";
import { postingDate } from "@/lib/hms/business-date";
import { createAccount, getAccountIdByCode } from "@/lib/hms/chart-of-accounts";
import { postJournalEntry } from "@/lib/hms/journal-entries";
import { loadOutlet, type OutletRow } from "@/lib/hms/outlets";
import {
  EXTRA_HOTEL_ACCOUNTS,
  HOTEL_CODES,
  balanceHotelLines,
  balanceLedgerLines,
  balanceTotals,
  booksModeOn,
  deliveryHotelLines,
  deliveryLedgerLines,
  hotelDeliveryHotelLines,
  hotelDeliveryLedgerLines,
  ledgerBalances,
  ledgerProfit,
  manualLedgerLines,
  netEffect,
  openingHotelLines,
  openingLedgerLines,
  reverseLines,
  saleHotelLines,
  saleLedgerLines,
  saleRoomHotelLines,
  settlementProblem,
  shiftHotelLines,
  shiftLedgerLines,
  stockLossHotelLines,
  stockLossLedgerLines,
  sumLines,
  type BalanceDirection,
  type BalanceTotals,
  type BooksInfo,
  type BooksMode,
  type HotelCode,
  type HotelLine,
  type LedgerAccount,
  type LedgerBalances,
  type LedgerLine,
  LEDGER_MANUAL_KINDS,
} from "@/lib/hms/outlet-accounting-rules";

/*
 * Booking the money of a point of sale (migration 20270102100000). Every sale, void, shift close, delivery, opening
 * stock, waste and approved count is an "event". Booking an event writes it once, to the hotel journal (lines tagged
 * with the outlet) or to a separate-books outlet's own ledger, and records that in outlet_postings so it is never
 * booked twice. Booking never makes the till or the stock fail: a problem is kept on the posting row (with the reason)
 * and the outlet's Books page offers "Book again". Callers have already checked the person holds the outlet.
 *
 * Which books an event goes to depends on its business date and the outlet's books switch (booksModeOn): a switch
 * counts from the next business day, and what was already posted stays where it was posted.
 */

type Svc = SupabaseClient;
type Result<T> = { ok: true; value: T } | { ok: false; error: string; status?: number };
const num = (v: unknown) => (v == null ? 0 : Number(v));
const round2 = (n: number) => Math.round(n * 100) / 100;
const missingTable = (e: { code?: string; message?: string } | null) => Boolean(e && /does not exist|could not find|PGRST205|42P01|42703/i.test(`${e.code} ${e.message}`));

export async function accountingAvailable(service: Svc): Promise<boolean> {
  const { error } = await service.schema("hotel").from("outlet_postings").select("id", { head: true, count: "exact" }).limit(1);
  return !missingTable(error);
}

export async function loadBooksInfo(service: Svc, tenantId: string, outletId: string): Promise<BooksInfo | null> {
  const { data, error } = await service
    .schema("hotel")
    .from("outlets")
    .select("books_mode, books_mode_from, books_mode_before, accounting_from")
    .eq("tenant_id", tenantId)
    .eq("id", outletId)
    .maybeSingle();
  if (error || !data) return null;
  const mode = (v: unknown): BooksMode | null => (v === "hotel" || v === "separate" ? v : null);
  return {
    booksMode: mode(data.books_mode) ?? "hotel",
    booksModeFrom: typeof data.books_mode_from === "string" ? data.books_mode_from : null,
    booksModeBefore: mode(data.books_mode_before),
    accountingFrom: typeof data.accounting_from === "string" ? data.accounting_from : null,
  };
}

// --- hotel accounts -----------------------------------------------------------------------------------------

type Accounts = Record<HotelCode, string>;

/** Ids of every hotel account the postings use; "Due from / to Outlets" are added to the chart when missing. */
async function hotelAccounts(service: Svc, tenantId: string): Promise<Result<Accounts>> {
  for (const extra of EXTRA_HOTEL_ACCOUNTS) {
    if (!(await getAccountIdByCode(service, tenantId, extra.code))) await createAccount(service, { tenantId, code: extra.code, name: extra.name, type: extra.type });
  }
  const codes = Object.values(HOTEL_CODES);
  const ids = await Promise.all(codes.map((c) => getAccountIdByCode(service, tenantId, c)));
  const missing = codes.filter((_, i) => !ids[i]);
  if (missing.length) return { ok: false, error: `Missing accounts in the chart of accounts: ${missing.join(", ")}.` };
  return { ok: true, value: Object.fromEntries(codes.map((c, i) => [c, ids[i] as string])) as Accounts };
}

// --- writing entries ----------------------------------------------------------------------------------------

type Ctx = { service: Svc; tenantId: string; outlet: OutletRow; info: BooksInfo; actor: { userId: string; name: string }; accounts: Accounts | null };

async function ensureAccounts(ctx: Ctx): Promise<Result<Accounts>> {
  if (ctx.accounts) return { ok: true, value: ctx.accounts };
  const a = await hotelAccounts(ctx.service, ctx.tenantId);
  if (a.ok) ctx.accounts = a.value;
  return a;
}

async function postHotel(ctx: Ctx, p: { date: string; memo: string; ref: string; lines: HotelLine[] }): Promise<Result<string>> {
  if (!p.lines.length) return { ok: false, error: "Nothing to book." };
  const a = await ensureAccounts(ctx);
  if (!a.ok) return a;
  const posted = await postJournalEntry(ctx.service, {
    tenantId: ctx.tenantId,
    entryDate: p.date,
    memo: p.memo,
    reference: p.ref,
    createdBy: ctx.actor.userId,
    lines: p.lines.map((l) => ({
      accountId: a.value[l.code],
      department: "Other",
      description: l.description ?? null,
      debit: l.debit,
      credit: l.credit,
      outletId: l.outlet ? ctx.outlet.id : null,
    })),
  });
  return posted.ok ? { ok: true, value: posted.id } : { ok: false, error: posted.error };
}

async function writeLedger(
  ctx: Ctx,
  p: { date: string; memo: string; kind: string; refType?: string; refId?: string; lines: LedgerLine[] },
): Promise<Result<string>> {
  const t = sumLines(p.lines);
  if (!p.lines.length || t.debit !== t.credit) return { ok: false, error: "The outlet's ledger entry does not balance." };
  const { data, error } = await ctx.service
    .schema("hotel")
    .from("outlet_ledger_entries")
    .insert({
      tenant_id: ctx.tenantId,
      outlet_id: ctx.outlet.id,
      entry_date: p.date,
      memo: p.memo,
      kind: p.kind,
      ref_type: p.refType ?? null,
      ref_id: p.refId ?? null,
      created_by: ctx.actor.userId,
      created_by_name: ctx.actor.name,
    })
    .select("id")
    .single();
  if (error || !data) return { ok: false, error: error?.message ?? "Unable to write the ledger entry." };
  const id = String(data.id);
  const { error: linesError } = await ctx.service
    .schema("hotel")
    .from("outlet_ledger_lines")
    .insert(p.lines.map((l, i) => ({ entry_id: id, tenant_id: ctx.tenantId, outlet_id: ctx.outlet.id, line_no: i, account: l.account, debit: l.debit, credit: l.credit })));
  if (linesError) {
    await ctx.service.schema("hotel").from("outlet_ledger_entries").delete().eq("id", id);
    return { ok: false, error: linesError.message };
  }
  return { ok: true, value: id };
}

async function writeBalance(
  ctx: Ctx,
  p: { date: string; direction: BalanceDirection; amount: number; isReversal?: boolean; method?: "cash" | "bank" | null; note?: string | null; side?: "hotel" | "outlet"; refType?: string; refId?: string; ledgerId?: string | null; journalId?: string | null },
): Promise<Result<string>> {
  const { data, error } = await ctx.service
    .schema("hotel")
    .from("outlet_hotel_balance_entries")
    .insert({
      tenant_id: ctx.tenantId,
      outlet_id: ctx.outlet.id,
      entry_date: p.date,
      direction: p.direction,
      amount: p.amount,
      is_reversal: p.isReversal ?? false,
      method: p.method ?? null,
      note: p.note ?? null,
      recorded_by_side: p.side ?? "hotel",
      ref_type: p.refType ?? null,
      ref_id: p.refId ?? null,
      ledger_entry_id: p.ledgerId ?? null,
      journal_entry_id: p.journalId ?? null,
      created_by: ctx.actor.userId,
      created_by_name: ctx.actor.name,
    })
    .select("id")
    .single();
  return error || !data ? { ok: false, error: error?.message ?? "Unable to write the balance entry." } : { ok: true, value: String(data.id) };
}

// --- postings (what has been booked) -------------------------------------------------------------------------

type PostingKind = "sale" | "sale_void" | "shift" | "delivery" | "hotel_delivery" | "opening" | "waste" | "count";
type PostingRow = { id: string; books: BooksMode; journalEntryId: string | null; ledgerEntryId: string | null; status: string };

const toPosting = (r: Record<string, unknown>): PostingRow => ({
  id: String(r.id),
  books: r.books === "separate" ? "separate" : "hotel",
  journalEntryId: (r.journal_entry_id as string | null) ?? null,
  ledgerEntryId: (r.ledger_entry_id as string | null) ?? null,
  status: String(r.status),
});

/** Takes the right to book one event. Null when it is booked already or someone else is booking it right now. */
async function claim(ctx: Ctx, kind: PostingKind, refId: string, books: BooksMode, date: string): Promise<PostingRow | null> {
  const { data, error } = await ctx.service
    .schema("hotel")
    .from("outlet_postings")
    .insert({ tenant_id: ctx.tenantId, outlet_id: ctx.outlet.id, kind, ref_id: refId, books, entry_date: date })
    .select("*")
    .single();
  if (!error && data) return toPosting(data);
  if (error?.code !== "23505") return null;
  const stale = new Date(Date.now() - 3 * 60_000).toISOString();
  const { data: again } = await ctx.service
    .schema("hotel")
    .from("outlet_postings")
    .update({ status: "booking", error: null, updated_at: new Date().toISOString() })
    .eq("kind", kind)
    .eq("ref_id", refId)
    .or(`status.eq.failed,and(status.eq.booking,updated_at.lt.${stale})`)
    .select("*")
    .maybeSingle();
  return again ? toPosting(again) : null;
}

async function saveParts(ctx: Ctx, postingId: string, parts: { journalEntryId?: string; ledgerEntryId?: string }) {
  await ctx.service
    .schema("hotel")
    .from("outlet_postings")
    .update({ ...(parts.journalEntryId ? { journal_entry_id: parts.journalEntryId } : {}), ...(parts.ledgerEntryId ? { ledger_entry_id: parts.ledgerEntryId } : {}), updated_at: new Date().toISOString() })
    .eq("id", postingId);
}

async function finish(ctx: Ctx, postingId: string, status: "booked" | "nothing" | "failed", error?: string) {
  await ctx.service
    .schema("hotel")
    .from("outlet_postings")
    .update({ status, error: error ?? null, updated_at: new Date().toISOString() })
    .eq("id", postingId);
}

/** Runs one booking and records how it went. `run` writes whatever is missing (the posting row says what already exists). */
async function book(ctx: Ctx, kind: PostingKind, refId: string, date: string, run: (books: BooksMode, posting: PostingRow) => Promise<Result<null | "nothing">>, forceBooks?: BooksMode): Promise<boolean> {
  const books = forceBooks ?? booksModeOn(ctx.info, date);
  const posting = await claim(ctx, kind, refId, books, date);
  if (!posting) return false;
  try {
    const r = await run(posting.books, posting);
    if (!r.ok) {
      await finish(ctx, posting.id, "failed", r.error);
      return false;
    }
    await finish(ctx, posting.id, r.value === "nothing" ? "nothing" : "booked");
    return true;
  } catch (e) {
    await finish(ctx, posting.id, "failed", e instanceof Error ? e.message : "Unable to book.");
    return false;
  }
}

// --- the events ---------------------------------------------------------------------------------------------

type SaleRow = { id: string; number: number; status: string; total: number; cost_total: number; business_date: string; voided_at: string | null; payments: { method: string; amount: number }[] };

function saleFacts(s: SaleRow) {
  const by = { cash: 0, pos: 0, transfer: 0, room: 0 };
  for (const p of s.payments) if (p.method in by) by[p.method as keyof typeof by] += num(p.amount);
  return { total: round2(num(s.total)), costTotal: round2(num(s.cost_total)), cash: round2(by.cash), pos: round2(by.pos), transfer: round2(by.transfer), room: round2(by.room) };
}

const receipt = (ctx: Ctx, n: number) => `${ctx.outlet.name} receipt #${String(n).padStart(4, "0")}`;
const saleRef = (ctx: Ctx, n: number) => `OUTLET-${ctx.outlet.code}-${n}`;

/** Writes the parts of an event that don't exist yet (hotel journal and/or outlet ledger), keeping each id as soon as it exists. */
async function writeParts(
  ctx: Ctx,
  posting: PostingRow,
  p: { date: string; memo: string; ref: string; kind: string; refType: string; refId: string; hotel: HotelLine[]; ledger: LedgerLine[] },
): Promise<Result<null | "nothing">> {
  const wantHotel = p.hotel.length > 0;
  const wantLedger = posting.books === "separate" && p.ledger.length > 0;
  if (!wantHotel && !wantLedger) return { ok: true, value: "nothing" };
  let ledgerId = posting.ledgerEntryId;
  if (wantHotel && !posting.journalEntryId) {
    const j = await postHotel(ctx, { date: p.date, memo: p.memo, ref: p.ref, lines: p.hotel });
    if (!j.ok) return j;
    posting.journalEntryId = j.value;
    await saveParts(ctx, posting.id, { journalEntryId: j.value });
  }
  if (wantLedger && !ledgerId) {
    const l = await writeLedger(ctx, { date: p.date, memo: p.memo, kind: p.kind, refType: p.refType, refId: p.refId, lines: p.ledger });
    if (!l.ok) return l;
    ledgerId = l.value;
    posting.ledgerEntryId = l.value;
    await saveParts(ctx, posting.id, { ledgerEntryId: l.value });
  }
  return { ok: true, value: null };
}

async function bookSale(ctx: Ctx, s: SaleRow): Promise<boolean> {
  const f = saleFacts(s);
  return book(ctx, "sale", s.id, s.business_date, async (books, posting) => {
    const hotel = books === "hotel" ? saleHotelLines(f) : saleRoomHotelLines(f.room);
    const ledger = books === "separate" ? saleLedgerLines(f) : [];
    const r = await writeParts(ctx, posting, { date: s.business_date, memo: receipt(ctx, s.number), ref: saleRef(ctx, s.number), kind: "sale", refType: "outlet_sale", refId: s.id, hotel, ledger });
    if (!r.ok) return r;
    if (books === "separate" && f.room > 0) {
      const { data: have } = await ctx.service.schema("hotel").from("outlet_hotel_balance_entries").select("id").eq("ref_type", "outlet_sale").eq("ref_id", s.id).eq("is_reversal", false).limit(1);
      if (!have?.length) {
        const b = await writeBalance(ctx, { date: s.business_date, direction: "hotel_owes_outlet", amount: f.room, note: `${receipt(ctx, s.number)} charged to a room`, refType: "outlet_sale", refId: s.id, ledgerId: posting.ledgerEntryId, journalId: posting.journalEntryId });
        if (!b.ok) return b;
      }
    }
    return r;
  });
}

async function bookSaleVoid(ctx: Ctx, s: SaleRow): Promise<boolean> {
  // The void reverses what the sale booked, in the books the sale went to.
  const { data: original } = await ctx.service.schema("hotel").from("outlet_postings").select("*").eq("kind", "sale").eq("ref_id", s.id).maybeSingle();
  if (!original || (original.status !== "booked" && original.status !== "nothing")) return false;
  const orig = toPosting(original);
  const date = await postingDate(ctx.service, ctx.tenantId);
  const f = saleFacts(s);
  return book(
    ctx,
    "sale_void",
    s.id,
    date,
    async (books, posting) => {
      const hotel = reverseLines(books === "hotel" ? saleHotelLines(f) : saleRoomHotelLines(f.room));
      const ledger = books === "separate" ? reverseLines(saleLedgerLines(f)) : [];
      const r = await writeParts(ctx, posting, { date, memo: `${receipt(ctx, s.number)} voided`, ref: `${saleRef(ctx, s.number)}-VOID`, kind: "void", refType: "outlet_sale", refId: s.id, hotel: orig.journalEntryId ? hotel : [], ledger: orig.ledgerEntryId ? ledger : [] });
      if (!r.ok) return r;
      if (books === "separate" && f.room > 0) {
        const { data: have } = await ctx.service.schema("hotel").from("outlet_hotel_balance_entries").select("id").eq("ref_type", "outlet_sale").eq("ref_id", s.id).eq("is_reversal", true).limit(1);
        if (!have?.length) {
          const b = await writeBalance(ctx, { date, direction: "hotel_owes_outlet", amount: f.room, isReversal: true, note: `${receipt(ctx, s.number)} voided`, refType: "outlet_sale", refId: s.id, ledgerId: posting.ledgerEntryId, journalId: posting.journalEntryId });
          if (!b.ok) return b;
        }
      }
      return r;
    },
    orig.books,
  );
}

async function bookShift(ctx: Ctx, shift: { id: string; over_short: number | null; opened_at: string }): Promise<boolean> {
  const date = await postingDate(ctx.service, ctx.tenantId);
  const diff = round2(num(shift.over_short));
  return book(ctx, "shift", shift.id, date, (books, posting) =>
    writeParts(ctx, posting, {
      date,
      memo: `${ctx.outlet.name} shift cash ${diff < 0 ? "short" : "over"}`,
      ref: `OUTLET-SHIFT-${shift.id.slice(0, 8)}`,
      kind: "shift",
      refType: "outlet_shift",
      refId: shift.id,
      hotel: books === "hotel" && diff !== 0 ? shiftHotelLines(diff) : [],
      ledger: diff !== 0 ? shiftLedgerLines(diff) : [],
    }),
  );
}

type StockEvent = { kind: "delivery" | "hotel_delivery" | "opening" | "waste" | "count"; refId: string; date: string; value: number; memo: string };

/** A delivery the hotel's purchasing bought for the outlet (Phase 6): moves the vendor bill's stock to the outlet. */
async function bookHotelDelivery(ctx: Ctx, e: StockEvent): Promise<boolean> {
  return book(ctx, "hotel_delivery", e.refId, e.date, async (books, posting) => {
    const r = await writeParts(ctx, posting, {
      date: e.date,
      memo: `${ctx.outlet.name}: ${e.memo}`,
      ref: `OUTLET-${ctx.outlet.code}-hotel-delivery-${e.refId.slice(0, 8)}`,
      kind: "hotel_delivery",
      refType: "hotel_po_receipt",
      refId: e.refId,
      hotel: hotelDeliveryHotelLines(e.value, books),
      ledger: books === "separate" ? hotelDeliveryLedgerLines(e.value) : [],
    });
    if (!r.ok || books !== "separate" || e.value <= 0) return r;
    const { data: have } = await ctx.service.schema("hotel").from("outlet_hotel_balance_entries").select("id").eq("ref_type", "hotel_po_receipt").eq("ref_id", e.refId).limit(1);
    if (!have?.length) {
      const b = await writeBalance(ctx, { date: e.date, direction: "outlet_owes_hotel", amount: e.value, note: "Stock bought by hotel purchasing", refType: "hotel_po_receipt", refId: e.refId, ledgerId: posting.ledgerEntryId, journalId: posting.journalEntryId });
      if (!b.ok) return b;
    }
    return r;
  });
}

async function bookStockEvent(ctx: Ctx, e: StockEvent): Promise<boolean> {
  if (e.kind === "hotel_delivery") return bookHotelDelivery(ctx, e);
  return book(ctx, e.kind, e.refId, e.date, (books, posting) => {
    let hotel: HotelLine[] = [];
    let ledger: LedgerLine[] = [];
    if (e.kind === "delivery") [hotel, ledger] = [deliveryHotelLines(e.value), deliveryLedgerLines(e.value)];
    else if (e.kind === "opening") [hotel, ledger] = [openingHotelLines(e.value), openingLedgerLines(e.value)];
    else [hotel, ledger] = [stockLossHotelLines(e.value), stockLossLedgerLines(e.value)];
    return writeParts(ctx, posting, {
      date: e.date,
      memo: `${ctx.outlet.name}: ${e.memo}`,
      ref: `OUTLET-${ctx.outlet.code}-${e.kind}-${e.refId.slice(0, 8)}`,
      kind: e.kind,
      refType: "outlet_" + e.kind,
      refId: e.refId,
      hotel: books === "hotel" ? hotel : [],
      ledger,
    });
  });
}

// --- the sweep ----------------------------------------------------------------------------------------------

const LIMIT = 300;

/**
 * Books whatever happened at the outlet since the last time: new sales, voids, closed shifts, deliveries received,
 * opening stock, waste and approved counts. Safe to call after any action, as often as wanted. Never throws.
 * Finding what is new is one round of parallel reads plus one read of the postings, so a sweep with nothing to book
 * stays cheap.
 */
export async function bookOutletEvents(service: Svc, tenantId: string, outletId: string, actor: { userId: string; name: string }): Promise<{ booked: number; failed: number }> {
  const out = { booked: 0, failed: 0 };
  try {
    // loadBooksInfo is null until the outlet accounting update has run (it reads that update's columns).
    const [outlet, info] = await Promise.all([loadOutlet(tenantId, outletId, service), loadBooksInfo(service, tenantId, outletId)]);
    if (!outlet || !info || outlet.template === "fnb") return out; // Bar / food outlets keep their books through F&B (Phase 9).
    const ctx: Ctx = { service, tenantId, outlet, info, actor, accounts: null };
    const since = info.accountingFrom ?? "1970-01-01";
    const db = service.schema("hotel");

    const [sales, shifts, moves] = await Promise.all([
      db
        .from("outlet_sales")
        .select("id, number, status, total, cost_total, business_date, voided_at, created_at, outlet_sale_payments(method, amount)")
        .eq("tenant_id", tenantId)
        .eq("outlet_id", outlet.id)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(LIMIT),
      db.from("outlet_shifts").select("id, over_short, opened_at, closed_at").eq("tenant_id", tenantId).eq("outlet_id", outlet.id).eq("status", "closed").gte("closed_at", since).order("closed_at", { ascending: false }).limit(LIMIT),
      db
        .from("outlet_stock_movements")
        .select("id, qty, type, unit_cost, ref_type, ref_id, note, business_date, created_at")
        .eq("tenant_id", tenantId)
        .eq("outlet_id", outlet.id)
        .in("type", ["opening", "receipt", "waste", "count_adjust"])
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(LIMIT * 5),
    ]);
    const saleRows: SaleRow[] = (sales.data ?? []).map((s) => ({ ...(s as unknown as SaleRow), payments: ((s as { outlet_sale_payments?: { method: string; amount: number }[] }).outlet_sale_payments ?? []) }));

    // What is booked already: a posting is always written after its event, so postings since the oldest event read are enough.
    const times = [
      ...(sales.data ?? []).map((s) => String(s.created_at)),
      ...(shifts.data ?? []).map((s) => String(s.closed_at)),
      ...(moves.data ?? []).map((m) => String(m.created_at)),
    ].sort();
    if (!times.length) return out;
    const { data: posted } = await db.from("outlet_postings").select("kind, ref_id").eq("outlet_id", outlet.id).in("status", ["booked", "nothing"]).gte("created_at", times[0]).limit(20000);
    const done = new Set((posted ?? []).map((p) => `${p.kind}:${p.ref_id}`));
    const isNew = (kind: PostingKind, id: string) => !done.has(`${kind}:${id}`);
    const count = (ok: boolean) => (ok ? (out.booked += 1) : null);

    // Oldest first, and sales before voids, so a sale is always booked before its void.
    for (const s of [...saleRows].reverse()) if (isNew("sale", s.id)) count(await bookSale(ctx, s));
    for (const s of saleRows) if (s.status === "voided" && isNew("sale_void", s.id)) count(await bookSaleVoid(ctx, s));
    for (const s of shifts.data ?? []) if (isNew("shift", String(s.id))) count(await bookShift(ctx, s as { id: string; over_short: number | null; opened_at: string }));

    // Deliveries and counts are valued from the stock movements they made; opening stock and waste are one movement each.
    const events: StockEvent[] = [];
    const grouped = new Map<string, StockEvent>();
    for (const m of moves.data ?? []) {
      const value = round2(num(m.qty) * num(m.unit_cost));
      if (m.type === "opening" || m.type === "waste") {
        events.push({ kind: m.type, refId: String(m.id), date: String(m.business_date), value, memo: m.type === "opening" ? "opening stock" : `waste${m.note ? ` (${m.note})` : ""}` });
      } else if (m.ref_id) {
        // A receipt from a hotel purchase order (Phase 6) is the hotel's purchase, already billed by Procurement.
        const kind = m.type === "receipt" ? (m.ref_type === "hotel_po_receipt" ? "hotel_delivery" : "delivery") : "count";
        const key = `${kind}:${m.ref_id}`;
        const memo = kind === "delivery" ? "delivery received" : kind === "hotel_delivery" ? `delivery bought by hotel purchasing${m.note ? ` (${m.note})` : ""}` : "stock count";
        const g = grouped.get(key) ?? { kind, refId: String(m.ref_id), date: String(m.business_date), value: 0, memo };
        g.value = round2(g.value + value);
        grouped.set(key, g);
      }
    }
    events.push(...grouped.values());
    for (const e of events.reverse()) if (isNew(e.kind, e.refId)) count(await bookStockEvent(ctx, e));
    out.failed = await countFailed(service, outlet.id);
  } catch (e) {
    console.error("[outlet accounting]", e);
  }
  return out;
}

/**
 * For the till and stock actions: books once the response has gone, so the person at the counter never waits for
 * the accounts. Outside a request (scripts, tests) it books straight away.
 */
export async function bookOutletEventsSoon(service: Svc, tenantId: string, outletId: string, actor: { userId: string; name: string }): Promise<void> {
  try {
    after(() => bookOutletEvents(service, tenantId, outletId, actor).then(() => undefined));
  } catch {
    await bookOutletEvents(service, tenantId, outletId, actor);
  }
}

async function countFailed(service: Svc, outletId: string): Promise<number> {
  const { count } = await service.schema("hotel").from("outlet_postings").select("id", { head: true, count: "exact" }).eq("outlet_id", outletId).eq("status", "failed");
  return count ?? 0;
}

// --- what the Books page shows --------------------------------------------------------------------------------

export type BalanceStatementRow = {
  id: string;
  date: string;
  direction: BalanceDirection;
  amount: number;
  isReversal: boolean;
  note: string | null;
  method: "cash" | "bank" | null;
  side: "hotel" | "outlet";
  by: string | null;
  /** Net balance after this row: positive = the hotel owes the outlet. */
  running: number;
};

export type LedgerEntryView = { id: string; date: string; memo: string; kind: string; by: string | null; lines: { account: LedgerAccount; debit: number; credit: number }[] };
export type PostingIssue = { id: string; kind: string; date: string; error: string | null; attempts: number };

export type BooksOverview = {
  booksMode: BooksMode;
  booksModeFrom: string | null;
  /** The books today's events go to (a switch counts from the next business day). */
  currentMode: BooksMode;
  balance: BalanceTotals;
  statement: BalanceStatementRow[];
  ledger: { balances: LedgerBalances; profit: number; entries: LedgerEntryView[] } | null;
  issues: PostingIssue[];
  booked: number;
};

export async function loadBooksOverview(service: Svc, tenantId: string, outlet: OutletRow, today: string): Promise<BooksOverview | null> {
  const info = await loadBooksInfo(service, tenantId, outlet.id);
  if (!info || !(await accountingAvailable(service))) return null;
  const db = service.schema("hotel");
  const [balances, entries, lines, issues, booked] = await Promise.all([
    db.from("outlet_hotel_balance_entries").select("id, entry_date, direction, amount, is_reversal, note, method, recorded_by_side, created_by_name, created_at").eq("tenant_id", tenantId).eq("outlet_id", outlet.id).order("created_at", { ascending: true }).limit(2000),
    db.from("outlet_ledger_entries").select("id, entry_date, memo, kind, created_by_name, created_at, outlet_ledger_lines(account, debit, credit, line_no)").eq("tenant_id", tenantId).eq("outlet_id", outlet.id).order("created_at", { ascending: false }).limit(60),
    db.from("outlet_ledger_lines").select("account, debit, credit").eq("tenant_id", tenantId).eq("outlet_id", outlet.id).limit(50000),
    db.from("outlet_postings").select("id, kind, entry_date, error, attempts").eq("outlet_id", outlet.id).eq("status", "failed").order("created_at", { ascending: false }).limit(50),
    db.from("outlet_postings").select("id", { head: true, count: "exact" }).eq("outlet_id", outlet.id).eq("status", "booked"),
  ]);

  let running = 0;
  const statement: BalanceStatementRow[] = (balances.data ?? []).map((b) => {
    const e = { direction: b.direction as BalanceDirection, amount: num(b.amount), isReversal: Boolean(b.is_reversal) };
    running = round2(running + netEffect(e));
    return { id: String(b.id), date: String(b.entry_date), ...e, note: (b.note as string | null) ?? null, method: (b.method as "cash" | "bank" | null) ?? null, side: b.recorded_by_side === "outlet" ? "outlet" : "hotel", by: (b.created_by_name as string | null) ?? null, running };
  });
  const totals = balanceTotals(statement);
  const separateEver = info.booksMode === "separate" || info.booksModeBefore === "separate" || (lines.data ?? []).length > 0 || statement.length > 0;
  const ledgerLines = (lines.data ?? []).map((l) => ({ account: l.account as LedgerAccount, debit: num(l.debit), credit: num(l.credit) }));
  const bal = ledgerBalances(ledgerLines);

  return {
    booksMode: info.booksMode,
    booksModeFrom: info.booksModeFrom,
    currentMode: booksModeOn(info, today),
    balance: totals,
    statement: statement.reverse(),
    ledger: separateEver
      ? {
          balances: bal,
          profit: ledgerProfit(bal),
          entries: (entries.data ?? []).map((e) => ({
            id: String(e.id),
            date: String(e.entry_date),
            memo: String(e.memo),
            kind: String(e.kind),
            by: (e.created_by_name as string | null) ?? null,
            lines: ((e.outlet_ledger_lines ?? []) as { account: LedgerAccount; debit: number; credit: number; line_no: number }[])
              .sort((a, b) => a.line_no - b.line_no)
              .map((l) => ({ account: l.account, debit: num(l.debit), credit: num(l.credit) })),
          })),
        }
      : null,
    issues: (issues.data ?? []).map((i) => ({ id: String(i.id), kind: String(i.kind), date: String(i.entry_date), error: (i.error as string | null) ?? null, attempts: num(i.attempts) })),
    booked: booked.count ?? 0,
  };
}

// --- settlements and manual entries -----------------------------------------------------------------------------

async function currentTotals(service: Svc, tenantId: string, outletId: string): Promise<BalanceTotals> {
  const { data } = await service.schema("hotel").from("outlet_hotel_balance_entries").select("direction, amount, is_reversal").eq("tenant_id", tenantId).eq("outlet_id", outletId).limit(5000);
  return balanceTotals((data ?? []).map((b) => ({ direction: b.direction as BalanceDirection, amount: num(b.amount), isReversal: Boolean(b.is_reversal) })));
}

async function makeCtx(service: Svc, tenantId: string, outlet: OutletRow, actor: { userId: string; name: string }): Promise<Result<{ ctx: Ctx; today: string }>> {
  const info = await loadBooksInfo(service, tenantId, outlet.id);
  if (!info || !(await accountingAvailable(service))) return { ok: false, status: 409, error: "Accounting for points of sale isn't switched on yet. The database update hasn't been run." };
  return { ok: true, value: { ctx: { service, tenantId, outlet, info, actor, accounts: null }, today: await postingDate(service, tenantId) } };
}

/** A payment between the hotel and a separate-books outlet, recorded by either side. Cash or bank only; nothing is taken. */
export async function recordSettlement(
  service: Svc,
  tenantId: string,
  outlet: OutletRow,
  actor: { userId: string; name: string },
  input: { direction: "hotel_paid_outlet" | "outlet_paid_hotel"; amount: number; method: "cash" | "bank"; note?: string; side: "hotel" | "outlet" },
): Promise<Result<null>> {
  const made = await makeCtx(service, tenantId, outlet, actor);
  if (!made.ok) return made;
  const { ctx, today } = made.value;
  if (booksModeOn(ctx.info, today) !== "separate" && (await currentTotals(service, tenantId, outlet.id)).net === 0) {
    return { ok: false, status: 409, error: "This point of sale is in the hotel's books, so there is no hotel balance to settle." };
  }
  const problem = settlementProblem(input.direction, input.amount, await currentTotals(service, tenantId, outlet.id));
  if (problem) return { ok: false, status: 409, error: problem };
  const label = input.direction === "hotel_paid_outlet" ? "Hotel paid the outlet" : "Outlet paid the hotel";
  const memo = `${outlet.name}: ${label}${input.note ? ` (${input.note})` : ""}`;
  const j = await postHotel(ctx, { date: today, memo, ref: `OUTLET-${outlet.code}-SETTLE`, lines: balanceHotelLines(input.direction, input.amount, input.method) });
  if (!j.ok) return j;
  const l = await writeLedger(ctx, { date: today, memo, kind: "settlement", lines: balanceLedgerLines(input.direction, input.amount, input.method) });
  if (!l.ok) return l;
  const b = await writeBalance(ctx, { date: today, direction: input.direction, amount: input.amount, method: input.method, note: input.note ?? null, side: input.side, ledgerId: l.value, journalId: j.value });
  return b.ok ? { ok: true, value: null } : b;
}

/** The hotel paid for stock or a cost of the outlet (outside Procurement): the outlet now owes the hotel. */
export async function recordHotelPaidFor(
  service: Svc,
  tenantId: string,
  outlet: OutletRow,
  actor: { userId: string; name: string },
  input: { amount: number; what: "stock" | "expenses"; note: string; side: "hotel" | "outlet" },
): Promise<Result<null>> {
  const made = await makeCtx(service, tenantId, outlet, actor);
  if (!made.ok) return made;
  const { ctx, today } = made.value;
  if (booksModeOn(ctx.info, today) !== "separate") return { ok: false, status: 409, error: "Only a separate-books outlet has a hotel balance." };
  const memo = `${outlet.name}: hotel paid for ${input.what === "stock" ? "stock" : "a cost"} (${input.note})`;
  const j = await postHotel(ctx, { date: today, memo, ref: `OUTLET-${outlet.code}-HOTELPAID`, lines: balanceHotelLines("outlet_owes_hotel", input.amount, null) });
  if (!j.ok) return j;
  const l = await writeLedger(ctx, { date: today, memo, kind: "hotel_paid", lines: balanceLedgerLines("outlet_owes_hotel", input.amount, null, input.what) });
  if (!l.ok) return l;
  const b = await writeBalance(ctx, { date: today, direction: "outlet_owes_hotel", amount: input.amount, note: input.note, side: input.side, ledgerId: l.value, journalId: j.value });
  return b.ok ? { ok: true, value: null } : b;
}

/** An entry in a separate-books outlet's own ledger: an expense, a supplier payment, or money in or out by the owner. */
export async function recordLedgerEntry(
  service: Svc,
  tenantId: string,
  outlet: OutletRow,
  actor: { userId: string; name: string },
  input: { kind: (typeof LEDGER_MANUAL_KINDS)[number]; amount: number; method: "cash" | "bank"; memo: string },
): Promise<Result<null>> {
  const made = await makeCtx(service, tenantId, outlet, actor);
  if (!made.ok) return made;
  const { ctx, today } = made.value;
  if (booksModeOn(ctx.info, today) !== "separate") return { ok: false, status: 409, error: "Only a separate-books outlet keeps its own ledger. Hotel-books costs go through the hotel's accounts." };
  const l = await writeLedger(ctx, { date: today, memo: input.memo, kind: input.kind, lines: manualLedgerLines(input.kind, input.amount, input.method) });
  return l.ok ? { ok: true, value: null } : l;
}
