import { NextResponse } from "next/server";
import { FOLIO_WINDOWS } from "@/lib/hms/folio";
import { z } from "zod";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { postFolioPayment } from "@/lib/hms/folio-payments";
import { loadFolioPayload, loadReservation } from "../_lib";

const BodySchema = z.object({
  slug: z.string().min(1),
  reservationId: z.string().uuid(),
  amount: z.coerce.number().positive(),
  method: z.enum(["cash", "pos", "direct_bill"]),
  /** Which card machine took a Card machine (POS) payment. */
  posTerminalId: z.string().uuid().nullish(),
  reference: z.string().max(120).optional(),
  splitLeg: z.enum(FOLIO_WINDOWS).optional(),
  /** Sent again with the same value, the payment is not recorded twice. */
  clientRef: z.string().min(8).max(80).optional(),
});

export async function POST(req: Request) {
  try {
    const body = BodySchema.parse(await req.json());
    const auth = await requireHotelApiSection(body.slug);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const reservation = await loadReservation(auth, body.reservationId);
    if (!reservation) return NextResponse.json({ error: "Reservation not found." }, { status: 404 });

    const result = await postFolioPayment(
      auth,
      {
        reservationId: body.reservationId,
        amount: body.amount,
        method: body.method,
        posTerminalId: body.posTerminalId,
        reference: body.reference,
        splitLeg: body.splitLeg,
        clientRef: body.clientRef,
      },
      reservation.folio_number,
    );
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

    const payload = await loadFolioPayload(auth, body.reservationId);
    return NextResponse.json({ ok: true, line: result.line, folio: payload?.folio, cashFloatAutoOpened: result.cashFloatAutoOpened });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: e.issues[0]?.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
}
