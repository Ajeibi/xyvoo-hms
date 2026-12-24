import { z } from "zod";
import { EVENT_DEPARTMENTS, LAYOUTS, PRICE_KINDS } from "@/lib/hms/events/shared";
import { zCount, zId, zMoney, zName, zStamp, zText } from "@/lib/hms/events/api";

export const SessionSchema = z.object({
  id: zId.optional(), spaceId: zId, title: zText(120), startsAt: zStamp, endsAt: zStamp,
  setupMinutes: z.number().int().min(0).max(2880).optional(), cleanupMinutes: z.number().int().min(0).max(2880).optional(),
  layout: z.enum(LAYOUTS), priceKind: z.enum(PRICE_KINDS).default("auto"),
});
export const SessionsSchema = z.array(SessionSchema).max(60, "Split this into more than one booking.");

export const DetailsSchema = z.object({
  title: zName("a name for the event"), eventType: zName("the type of event", 40), customerId: zId.nullable().default(null), customerName: zName("the customer's name"),
  company: zText(120), phone: zText(40), email: z.union([z.literal(""), z.string().trim().email("Check the email address.")]).default(""), notes: zText(4000),
});
export const NewEventSchema = DetailsSchema.extend({
  guests: zCount.min(1, "Enter the number of guests."), sessions: SessionsSchema.default([]), packageId: zId.nullable().default(null), dates: z.enum(["hold", "wait", "none"]).default("none"),
});

const rate = z.object({ hourly: zMoney.nullish(), halfDay: zMoney.nullish(), fullDay: zMoney.nullish(), extraHour: zMoney.nullish() });
export const HallSchema = z.object({
  id: zId.optional(), name: zName("the hall's name"), area: zText(120), description: zText(2000), status: z.enum(["active", "paused"]).default("active"),
  prices: z.object({ normal: rate.optional(), weekend: rate.optional(), holiday: rate.optional() }).default({}),
  minHours: z.number().min(0).max(24).default(0).transform((v) => v || 1), setupMinutes: z.number().int().min(0).max(2880).default(0), cleanupMinutes: z.number().int().min(0).max(2880).default(0),
  photos: z.array(z.string().max(500)).max(12).default([]),
  layouts: z.array(z.object({ layout: z.enum(LAYOUTS), capacity: z.number().int().positive("Enter how many people fit.").max(100_000) })).max(LAYOUTS.length).default([]),
  partIds: z.array(zId).max(20).default([]),
});
export const ItemSchema = z.object({
  id: zId.optional(), name: zName("a name"), unit: zText(30), price: zMoney, revenue: z.enum(["hall", "food"]), perGuest: z.boolean().default(false),
  hotelOwned: z.boolean().default(false), ownedQuantity: z.number().min(0).max(1_000_000).nullable().default(null), active: z.boolean().default(true),
});
export const PackageSchema = z.object({
  id: zId.optional(), name: zName("a name"), eventType: z.string().max(40).nullable().default(null), description: zText(2000), priceKind: z.enum(["per_guest", "fixed"]), price: zMoney,
  minGuests: zCount.default(0).transform((v) => v || 1), foodPercent: z.number().min(0).max(100), includesHall: z.boolean().default(false), active: z.boolean().default(true),
  items: z.array(z.object({ itemId: zId.nullable(), description: zName("what is included", 200), quantity: z.number().positive().max(1_000_000), perGuest: z.boolean() })).max(80).default([]),
});
const percent = z.number().min(0, "A percentage can't be below 0.").max(100, "A percentage can't be above 100.");
const scope = z.enum(["all", "hall", "food", "none"]);
export const SettingsSchema = z.object({
  holdDays: z.number().int().min(1).max(60), paymentStages: z.array(z.object({ label: zName("a name for each payment", 60), percent, daysBefore: z.number().int().min(0).max(730).nullable() })).min(1).max(8),
  cancellationSteps: z.array(z.object({ minDays: z.number().int().min(0).max(730), keepPercent: percent })).max(8), cautionFee: zMoney, discountLimitPercent: percent,
  finalNumbersDays: z.number().int().min(0).max(60), quoteValidDays: z.number().int().min(1).max(180, "A quote can stay open for 180 days at most."), halfDayHours: z.number().positive().max(24), fullDayHours: z.number().positive().max(24),
  weekendDays: z.array(z.number().int().min(0).max(6)).max(7), holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(200),
  charges: z.object({ vatPercent: percent, vatOn: scope, servicePercent: percent, serviceOn: scope, levyPercent: percent, levyOn: scope, taxTiming: z.enum(["close", "payment"]) }),
  outsideVendorsAllowed: z.boolean(), terms: zText(8000),
  taskLists: z.record(z.string().max(40), z.array(z.object({ department: z.enum(EVENT_DEPARTMENTS), title: zName("the task", 200), hoursBefore: z.number().min(-720).max(8760) })).max(60)),
  websiteEnquiries: z.boolean(),
}).refine((s) => s.halfDayHours < s.fullDayHours, "A half day must be shorter than a full day.");
