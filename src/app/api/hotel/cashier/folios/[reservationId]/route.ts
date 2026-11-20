import { NextResponse } from "next/server";
import { z } from "zod";
import { isFailure, requireCashier } from "@/lib/hms/cashier/auth";
import { loadCashierFolio } from "@/lib/hms/cashier/folios";
import { listReceipts } from "@/lib/hms/cashier/receipts";
import { listPosTerminals } from "@/lib/hms/pos-terminals";

/** GET /api/hotel/cashier/folios/{reservationId}?slug= — one bill, with only what a cashier needs: no profile, ID or contact details. */
export async function GET(req: Request, { params }: { params: Promise<{ reservationId: string }> }) {
  const { reservationId } = await params;
  if (!z.string().uuid().safeParse(reservationId).success) return NextResponse.json({ error: "That bill wasn't found." }, { status: 404 });
  const auth = await requireCashier(new URL(req.url).searchParams.get("slug"), "cashier-folios");
  if (isFailure(auth)) return auth;
  const folio = await loadCashierFolio(auth.service, auth.tenant.id, reservationId);
  if (!folio) return NextResponse.json({ error: "That bill wasn't found." }, { status: 404 });
  const receipts = (await listReceipts(auth.service, auth.tenant.id, { q: folio.folioNumber ?? undefined, limit: 50 })).filter((r) => r.reservationId === reservationId);
  // Card machines the hotel has set up: a card payment must say which one took it.
  const terminals = await listPosTerminals(auth.service, auth.tenant.id, { activeOnly: true }).catch(() => []);
  return NextResponse.json({ folio, receipts, terminals });
}
