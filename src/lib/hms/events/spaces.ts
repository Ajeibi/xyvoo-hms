import type { SupabaseClient } from "@supabase/supabase-js";
import {
  stageRulesError,
  type CancelStep,
  type ChargeScope,
  type EventCharges,
  type HallPrices,
  type Layout,
  type PricingRules,
  type StageRule,
  type TaskTemplate,
} from "@/lib/hms/events/shared";

/* Halls, the price list, packages and the hotel's event rules (the "Halls and prices" screen). */

/** A problem the person can act on. Routes send its message and status back as they are. */
export class EventError extends Error {
  constructor(message: string, public status = 400, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export const hotelDb = (db: SupabaseClient) => db.schema("hotel");

type DbError = { code?: string; message?: string } | null;
/** The events tables are not there until the migration has run. */
export const eventsMissing = (e: DbError) => Boolean(e && (e.code === "42P01" || e.code === "PGRST205" || e.code === "PGRST202"));
export function check(error: DbError, message = "That couldn't be saved. Try again."): void {
  if (!error) return;
  if (eventsMissing(error)) throw new EventError("Halls and events is not set up yet. The database update for it has not been run.", 503);
  console.error("[events]", error.code, error.message);
  throw new EventError(message, 500);
}

export type EventSettings = {
  holdDays: number;
  paymentStages: StageRule[];
  cancellationSteps: CancelStep[];
  cautionFee: number;
  discountLimitPercent: number;
  finalNumbersDays: number;
  quoteValidDays: number;
  halfDayHours: number;
  fullDayHours: number;
  weekendDays: number[];
  holidays: string[];
  charges: EventCharges;
  outsideVendorsAllowed: boolean;
  terms: string;
  taskLists: Record<string, TaskTemplate[]>;
  websiteEnquiries: boolean;
};

export const DEFAULT_EVENT_SETTINGS: EventSettings = {
  holdDays: 3,
  paymentStages: [{ label: "Deposit", percent: 50, daysBefore: null }, { label: "Balance", percent: 50, daysBefore: 7 }],
  cancellationSteps: [{ minDays: 31, keepPercent: 10 }, { minDays: 8, keepPercent: 50 }, { minDays: 0, keepPercent: 100 }],
  cautionFee: 0,
  discountLimitPercent: 5,
  finalNumbersDays: 3,
  quoteValidDays: 14,
  halfDayHours: 5,
  fullDayHours: 10,
  weekendDays: [6, 0],
  holidays: [],
  charges: { vatPercent: 7.5, vatOn: "all", servicePercent: 0, serviceOn: "none", levyPercent: 0, levyOn: "none", taxTiming: "close" },
  outsideVendorsAllowed: true,
  terms: "",
  taskLists: {},
  websiteEnquiries: false,
};

/* eslint-disable @typescript-eslint/no-explicit-any -- rows come from tables that are not in the generated types */
export async function loadEventSettings(db: SupabaseClient, tenantId: string): Promise<EventSettings> {
  const { data, error } = await hotelDb(db).from("event_settings").select("*").eq("tenant_id", tenantId).maybeSingle();
  check(error, "The event rules couldn't be loaded.");
  const r = data as any;
  if (!r) return DEFAULT_EVENT_SETTINGS;
  return {
    holdDays: r.hold_days,
    paymentStages: r.payment_stages ?? [],
    cancellationSteps: r.cancellation_steps ?? [],
    cautionFee: Number(r.caution_fee),
    discountLimitPercent: Number(r.discount_limit_percent),
    finalNumbersDays: r.final_numbers_days,
    quoteValidDays: r.quote_valid_days,
    halfDayHours: Number(r.half_day_hours),
    fullDayHours: Number(r.full_day_hours),
    weekendDays: r.weekend_days ?? [],
    holidays: r.holidays ?? [],
    charges: {
      vatPercent: Number(r.vat_percent), vatOn: r.vat_on as ChargeScope,
      servicePercent: Number(r.service_percent), serviceOn: r.service_on as ChargeScope,
      levyPercent: Number(r.levy_percent), levyOn: r.levy_on as ChargeScope,
      taxTiming: r.tax_timing,
    },
    outsideVendorsAllowed: r.outside_vendors_allowed,
    terms: r.terms ?? "",
    taskLists: r.task_lists ?? {},
    websiteEnquiries: r.website_enquiries,
  };
}

export async function saveEventSettings(db: SupabaseClient, tenantId: string, s: EventSettings, userId: string): Promise<void> {
  const problem = stageRulesError(s.paymentStages);
  if (problem) throw new EventError(problem);
  if (!s.cancellationSteps.some((c) => c.minDays === 0)) throw new EventError("Say what the hotel keeps when an event is cancelled on the day (0 days before).");
  if (new Set(s.cancellationSteps.map((c) => c.minDays)).size !== s.cancellationSteps.length) throw new EventError("Two cancellation steps start on the same number of days.");
  if (s.fullDayHours < s.halfDayHours) throw new EventError("A full day can't be shorter than a half day.");
  const { error } = await hotelDb(db).from("event_settings").upsert(
    {
      tenant_id: tenantId,
      hold_days: s.holdDays,
      payment_stages: s.paymentStages,
      cancellation_steps: s.cancellationSteps,
      caution_fee: s.cautionFee,
      discount_limit_percent: s.discountLimitPercent,
      final_numbers_days: s.finalNumbersDays,
      quote_valid_days: s.quoteValidDays,
      half_day_hours: s.halfDayHours,
      full_day_hours: s.fullDayHours,
      weekend_days: s.weekendDays,
      holidays: s.holidays,
      vat_percent: s.charges.vatPercent,
      vat_on: s.charges.vatOn,
      service_percent: s.charges.servicePercent,
      service_on: s.charges.serviceOn,
      levy_percent: s.charges.levyPercent,
      levy_on: s.charges.levyOn,
      tax_timing: s.charges.taxTiming,
      outside_vendors_allowed: s.outsideVendorsAllowed,
      terms: s.terms,
      task_lists: s.taskLists,
      website_enquiries: s.websiteEnquiries,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "tenant_id" },
  );
  check(error);
}

export const pricingRules = (s: EventSettings): PricingRules => ({ halfDayHours: s.halfDayHours, fullDayHours: s.fullDayHours, weekendDays: s.weekendDays, holidays: s.holidays });

// ---------------------------------------------------------------- halls

export type Hall = {
  id: string;
  name: string;
  area: string;
  description: string;
  status: "active" | "paused";
  prices: HallPrices;
  minHours: number;
  setupMinutes: number;
  cleanupMinutes: number;
  photos: string[];
  layouts: { layout: Layout; capacity: number }[];
  /** Halls this one is made of when they are opened up together. Empty for a single hall. */
  partIds: string[];
};
export type HallInput = Omit<Hall, "id"> & { id?: string };

export async function loadHalls(db: SupabaseClient, tenantId: string): Promise<Hall[]> {
  const h = hotelDb(db);
  const [spaces, layouts, parts] = await Promise.all([
    h.from("event_spaces").select("*").eq("tenant_id", tenantId).order("position").order("name"),
    h.from("event_space_layouts").select("space_id,layout,capacity").eq("tenant_id", tenantId),
    h.from("event_space_parts").select("space_id,part_id").eq("tenant_id", tenantId),
  ]);
  check(spaces.error ?? layouts.error ?? parts.error, "The halls couldn't be loaded.");
  return ((spaces.data ?? []) as any[]).map((s) => ({
    id: s.id,
    name: s.name,
    area: s.area ?? "",
    description: s.description ?? "",
    status: s.status,
    prices: s.prices ?? {},
    minHours: Number(s.min_hours),
    setupMinutes: s.setup_minutes,
    cleanupMinutes: s.cleanup_minutes,
    photos: s.photos ?? [],
    layouts: ((layouts.data ?? []) as any[]).filter((l) => l.space_id === s.id).map((l) => ({ layout: l.layout, capacity: l.capacity })),
    partIds: ((parts.data ?? []) as any[]).filter((p) => p.space_id === s.id).map((p) => p.part_id),
  }));
}

/** The halls a booking of this one really takes: its parts when it is a joined hall, else itself. */
export const occupiedHalls = (hall: Pick<Hall, "id" | "partIds">) => (hall.partIds.length ? hall.partIds : [hall.id]);

export async function saveHall(db: SupabaseClient, tenantId: string, input: HallInput): Promise<string> {
  const h = hotelDb(db);
  const row = {
    tenant_id: tenantId,
    name: input.name.trim(),
    area: input.area.trim() || null,
    description: input.description.trim() || null,
    status: input.status,
    prices: input.prices,
    min_hours: input.minHours,
    setup_minutes: input.setupMinutes,
    cleanup_minutes: input.cleanupMinutes,
    photos: input.photos,
    updated_at: new Date().toISOString(),
  };
  const halls = await loadHalls(db, tenantId);
  const current = input.id ? halls.find((x) => x.id === input.id) : null;
  if (input.id && !current) throw new EventError("That hall was not found.", 404);
  if (input.partIds.some((p) => p === input.id || !halls.some((x) => x.id === p))) throw new EventError("Choose the halls that make up this one from the list.");
  if (input.partIds.length === 1) throw new EventError("A joined hall needs at least two halls.");

  const saved = input.id
    ? await h.from("event_spaces").update(row).eq("tenant_id", tenantId).eq("id", input.id).select("id").maybeSingle()
    : await h.from("event_spaces").insert({ ...row, position: halls.length }).select("id").single();
  if (saved.error?.code === "23505") throw new EventError("Another hall already has this name.", 409);
  check(saved.error);
  const id = (saved.data as { id: string }).id;

  try {
    const before = [...(current?.partIds ?? [])].sort().join();
    if (before !== [...input.partIds].sort().join()) {
      const gone = (current?.partIds ?? []).filter((p) => !input.partIds.includes(p));
      const added = input.partIds.filter((p) => !(current?.partIds ?? []).includes(p));
      const steps = [
        ...(gone.length ? [await h.from("event_space_parts").delete().eq("tenant_id", tenantId).eq("space_id", id).in("part_id", gone)] : []),
        ...(added.length ? [await h.from("event_space_parts").insert(added.map((part_id) => ({ tenant_id: tenantId, space_id: id, part_id })))] : []),
      ];
      const failed = steps.find((s) => s.error)?.error;
      if (failed?.message?.includes("hall_parts_locked")) throw new EventError("This hall already has bookings, so the halls it is made of can't change. Add a new joined hall instead.", 409);
      if (failed?.message?.includes("hall_parts_nested")) throw new EventError("A joined hall can only be made of single halls.");
      check(failed ?? null);
    }
    const cleared = await h.from("event_space_layouts").delete().eq("tenant_id", tenantId).eq("space_id", id);
    check(cleared.error);
    if (input.layouts.length) {
      const added = await h.from("event_space_layouts").insert(input.layouts.map((l) => ({ tenant_id: tenantId, space_id: id, layout: l.layout, capacity: l.capacity })));
      check(added.error);
    }
  } catch (e) {
    // A new hall that couldn't be finished is taken away again, so a second try is not refused for its name.
    if (!input.id) await h.from("event_spaces").delete().eq("tenant_id", tenantId).eq("id", id);
    throw e;
  }
  return id;
}

export async function deleteHall(db: SupabaseClient, tenantId: string, id: string): Promise<void> {
  const { error } = await hotelDb(db).from("event_spaces").delete().eq("tenant_id", tenantId).eq("id", id);
  if (error?.code === "23503" || error?.message?.includes("hall_parts_locked")) throw new EventError("This hall has bookings, so it can't be deleted. Pause it instead.", 409);
  check(error);
}

// ---------------------------------------------------------------- items and packages

export type EventItem = { id: string; name: string; unit: string; price: number; revenue: "hall" | "food"; perGuest: boolean; hotelOwned: boolean; ownedQuantity: number | null; active: boolean };
export type EventItemInput = Omit<EventItem, "id"> & { id?: string };

export async function loadEventItems(db: SupabaseClient, tenantId: string): Promise<EventItem[]> {
  const { data, error } = await hotelDb(db).from("event_items").select("*").eq("tenant_id", tenantId).order("name");
  check(error, "The price list couldn't be loaded.");
  return ((data ?? []) as any[]).map((r) => ({
    id: r.id, name: r.name, unit: r.unit, price: Number(r.price), revenue: r.revenue, perGuest: r.per_guest,
    hotelOwned: r.hotel_owned, ownedQuantity: r.owned_quantity == null ? null : Number(r.owned_quantity), active: r.active,
  }));
}

export async function saveEventItem(db: SupabaseClient, tenantId: string, i: EventItemInput): Promise<string> {
  const row = {
    tenant_id: tenantId, name: i.name.trim(), unit: i.unit.trim() || "each", price: i.price, revenue: i.revenue, per_guest: i.perGuest,
    hotel_owned: i.hotelOwned, owned_quantity: i.hotelOwned ? i.ownedQuantity : null, active: i.active, updated_at: new Date().toISOString(),
  };
  const t = hotelDb(db).from("event_items");
  const { data, error } = i.id
    ? await t.update(row).eq("tenant_id", tenantId).eq("id", i.id).select("id").maybeSingle()
    : await t.insert(row).select("id").single();
  check(error);
  if (!data) throw new EventError("That item was not found.", 404);
  return (data as { id: string }).id;
}

export type PackageItem = { itemId: string | null; description: string; quantity: number; perGuest: boolean };
export type EventPackage = {
  id: string; name: string; eventType: string | null; description: string; priceKind: "per_guest" | "fixed"; price: number;
  minGuests: number; foodPercent: number; includesHall: boolean; active: boolean; items: PackageItem[];
};
export type EventPackageInput = Omit<EventPackage, "id"> & { id?: string };

export async function loadPackages(db: SupabaseClient, tenantId: string): Promise<EventPackage[]> {
  const h = hotelDb(db);
  const [packs, items] = await Promise.all([
    h.from("event_packages").select("*").eq("tenant_id", tenantId).order("name"),
    h.from("event_package_items").select("*").eq("tenant_id", tenantId).order("position"),
  ]);
  check(packs.error ?? items.error, "The packages couldn't be loaded.");
  return ((packs.data ?? []) as any[]).map((p) => ({
    id: p.id, name: p.name, eventType: p.event_type, description: p.description ?? "", priceKind: p.price_kind, price: Number(p.price),
    minGuests: p.min_guests, foodPercent: Number(p.food_percent), includesHall: p.includes_hall, active: p.active,
    items: ((items.data ?? []) as any[]).filter((i) => i.package_id === p.id).map((i) => ({ itemId: i.item_id, description: i.description, quantity: Number(i.quantity), perGuest: i.per_guest })),
  }));
}

export async function savePackage(db: SupabaseClient, tenantId: string, p: EventPackageInput): Promise<string> {
  const h = hotelDb(db);
  const owned = new Set((await loadEventItems(db, tenantId)).map((i) => i.id));
  if (p.items.some((i) => i.itemId && !owned.has(i.itemId))) throw new EventError("One of the items is not on your price list.");
  const row = {
    tenant_id: tenantId, name: p.name.trim(), event_type: p.eventType, description: p.description.trim() || null, price_kind: p.priceKind, price: p.price,
    min_guests: p.minGuests, food_percent: p.foodPercent, includes_hall: p.includesHall, active: p.active, updated_at: new Date().toISOString(),
  };
  const { data, error } = p.id
    ? await h.from("event_packages").update(row).eq("tenant_id", tenantId).eq("id", p.id).select("id").maybeSingle()
    : await h.from("event_packages").insert(row).select("id").single();
  check(error);
  if (!data) throw new EventError("That package was not found.", 404);
  const id = (data as { id: string }).id;
  const { data: old, error: oldError } = await h.from("event_package_items").select("id").eq("tenant_id", tenantId).eq("package_id", id);
  check(oldError);
  // New rows first, so a failed save never leaves the package empty.
  if (p.items.length) {
    const added = await h.from("event_package_items").insert(p.items.map((i, position) => ({ tenant_id: tenantId, package_id: id, item_id: i.itemId, description: i.description.trim(), quantity: i.quantity, per_guest: i.perGuest, position })));
    check(added.error);
  }
  if (old?.length) check((await h.from("event_package_items").delete().in("id", old.map((o) => o.id as string))).error);
  return id;
}
