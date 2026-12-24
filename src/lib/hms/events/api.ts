import { NextResponse } from "next/server";
import { ZodError, z } from "zod";
import { HOD_ACTION_LABELS, canDoWithoutApproval } from "@/lib/hms/capabilities";
import { logFailedApproval, verifyPersonalApproval } from "@/lib/hms/approvals";
import { attributionOf } from "@/lib/hms/attribution";
import { getHotelTimeZone } from "@/lib/hms/business-date";
import { isAdminLikeRole, type HmsSectionKey } from "@/lib/hms/department-access";
import { verifyManagerPin } from "@/lib/hms/folio";
import { requireHotelApiSection } from "@/lib/hms/hotel-api-auth";
import { normalizePricingSetup } from "@/lib/hms/room-pricing";
import type { EventCtx } from "@/lib/hms/events/bookings";
import { EventError, loadEventSettings } from "@/lib/hms/events/spaces";

/* What every events route shares: who is signed in, manager approval, and how a problem is answered. */

export type EventAuth = Exclude<Awaited<ReturnType<typeof requireHotelApiSection>>, { error: string }>;
export const EVENTS_DENIED = "Your role can't change event bookings. Ask the events team or a manager.";

export async function eventCtx(auth: EventAuth): Promise<EventCtx> {
  const db = auth.service;
  const tenantId = auth.tenant.id;
  const [settings, timeZone] = await Promise.all([loadEventSettings(db, tenantId), getHotelTimeZone(db, tenantId)]);
  return {
    db, tenantId, timeZone, settings,
    currency: normalizePricingSetup(auth.tenant.pricing_setup).currency,
    user: { id: auth.actor.userId, name: auth.actor.name },
    approve: async (action, pin) => {
      // Giving money back needs a manager's PIN from everyone but an owner or admin, as on a guest's bill.
      if (action === "refund") {
        if (isAdminLikeRole(auth.role)) return { id: auth.actor.userId, name: auth.actor.name };
        if (!pin?.trim()) throw new EventError("A manager has to approve giving money back. Ask them to key in their PIN.", 403, { requiresManagerApproval: true });
        if (!(await verifyManagerPin(db, tenantId, pin.trim(), auth.role))) throw new EventError("That manager PIN isn't right.", 403, { requiresManagerApproval: true });
        const by = attributionOf(db)?.approver;
        return by ? { id: by.userId, name: by.name } : { id: null, name: "Manager PIN" };
      }
      const allowed = await canDoWithoutApproval(db, { tenantId, membershipRole: auth.role, staffLevel: auth.staffLevel, departmentRole: auth.departmentRole, departmentRoles: auth.departmentRoles, action });
      if (allowed) return { id: auth.actor.userId, name: auth.actor.name };
      if (pin?.trim()) {
        const by = await verifyPersonalApproval(db, tenantId, pin.trim());
        if (by) return { id: by.userId, name: by.name };
        await logFailedApproval(db, tenantId);
        throw new EventError("That PIN was not recognised.", 403, { requiresManagerApproval: true });
      }
      throw new EventError(`${HOD_ACTION_LABELS[action].label} need your head of department. Ask them to do it or approve it with their PIN.`, 403, { requiresManagerApproval: true });
    },
  };
}

/** Signs the person in, runs the work and turns any problem into an answer they can read. */
export async function eventRoute(slug: unknown, sections: HmsSectionKey[], work: (ctx: EventCtx, auth: EventAuth) => Promise<object>): Promise<NextResponse> {
  try {
    if (typeof slug !== "string" || !slug) return NextResponse.json({ error: "slug is required." }, { status: 400 });
    const auth = await requireHotelApiSection(slug, sections, EVENTS_DENIED);
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const result = await work(await eventCtx(auth), auth);
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return eventProblem(e);
  }
}

export function eventProblem(e: unknown): NextResponse {
  if (e instanceof EventError) return NextResponse.json({ error: e.message, ...e.extra }, { status: e.status });
  if (e instanceof ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "Check what you entered." }, { status: 400 });
  console.error("[events]", e);
  return NextResponse.json({ error: "Something went wrong. Try again." }, { status: 500 });
}

/** The request's body, or an empty object when it is not JSON. */
export async function bodyOf(req: Request): Promise<Record<string, unknown>> {
  const b: unknown = await req.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}

export const EVENT_PHOTO_BUCKET = "hms-event-photos";
/** Only pictures this hotel uploaded itself. */
export function ownPhotos(ctx: EventCtx, urls: string[]): string[] {
  if (urls.some((u) => !/^https?:\/\//.test(u) || !u.includes(`/${EVENT_PHOTO_BUCKET}/${ctx.tenantId}/`))) throw new EventError("One of the photos could not be used. Add it again.");
  return urls;
}

/** A PNG drawn on the signature pad, or null. */
export const zSignature = z.string().max(600_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, "Sign again.").nullable().default(null);
export const zText = (max: number) => z.string().trim().max(max, `Keep it under ${max} characters.`).default("");
export const zName = (what: string, max = 120) => z.string({ message: `Enter ${what}.` }).trim().min(1, `Enter ${what}.`).max(max, `Keep it under ${max} characters.`);
export const zMoney = z.number({ message: "Enter an amount." }).min(0, "An amount can't be below zero.").max(999_999_999_999);
export const zPaid = z.number({ message: "Enter an amount." }).positive("Enter an amount above zero.").max(999_999_999_999);
export const zId = z.string().uuid("Not found.");
export const zDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
export const zStamp = z.string().datetime({ offset: true, message: "Choose a date and time." });
export const zPin = z.string().trim().max(12).optional();
export const zCount = z.number({ message: "Enter a number." }).int("Enter a whole number.").min(0).max(100_000);
