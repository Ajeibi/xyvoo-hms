/*
 * Halls and events, the pure part: safe in the browser and on the server, and covered by shared.test.ts.
 * Prices, bills, payment stages, cancellation and equipment checks are worked out here and nowhere else.
 */

export const EVENT_STAGES = ["enquiry", "quoted", "confirmed", "in_progress", "finished", "closed", "lost", "cancelled"] as const;
export type EventStage = (typeof EVENT_STAGES)[number];
export const EVENT_STAGE_LABEL: Record<EventStage, string> = {
  enquiry: "Enquiry",
  quoted: "Quoted",
  confirmed: "Confirmed",
  in_progress: "In progress",
  finished: "Finished",
  closed: "Closed",
  lost: "Lost",
  cancelled: "Cancelled",
};
/** Before the date is locked. */
export const isOpenStage = (s: EventStage) => s === "enquiry" || s === "quoted";
/** The event is on, or going to be. */
export const isLiveStage = (s: EventStage) => s === "confirmed" || s === "in_progress" || s === "finished";
/** The bill can still change. */
export const canChangeBill = (s: EventStage) => isOpenStage(s) || isLiveStage(s);

export const EVENT_TYPES = ["wedding", "conference", "birthday", "meeting", "training", "church", "burial", "party", "other"] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const EVENT_TYPE_LABEL: Record<EventType, string> = {
  wedding: "Wedding",
  conference: "Conference",
  birthday: "Birthday",
  meeting: "Meeting",
  training: "Training",
  church: "Church event",
  burial: "Burial reception",
  party: "Party",
  other: "Other",
};
export const eventTypeLabel = (t: string) => EVENT_TYPE_LABEL[t as EventType] ?? t;

export const LAYOUTS = ["theatre", "classroom", "banquet", "boardroom", "cocktail"] as const;
export type Layout = (typeof LAYOUTS)[number];
export const LAYOUT_LABEL: Record<Layout, string> = {
  theatre: "Theatre",
  classroom: "Classroom",
  banquet: "Banquet",
  boardroom: "Boardroom",
  cocktail: "Cocktail (standing)",
};

export const LOST_REASONS = ["Price too high", "Date not free", "Hall too small", "Chose another place", "Event called off", "No answer from customer", "Other"] as const;

export const eventCode = (n: number) => `EV-${String(n).padStart(4, "0")}`;
export const receiptCode = (n: number) => `ER-${String(n).padStart(5, "0")}`;

export const roundMoney = (n: number) => Math.round((Number(n) || 0) * 100 + Number.EPSILON) / 100;
export function nairaEvent(n: number): string {
  const r = roundMoney(n);
  return `${r < 0 ? "-" : ""}₦${Math.abs(r).toLocaleString("en-NG", { minimumFractionDigits: Number.isInteger(r) ? 0 : 2, maximumFractionDigits: 2 })}`;
}

// ---------------------------------------------------------------- dates in the hotel's time zone

export function localParts(iso: string | Date, timeZone: string): { date: string; time: string; weekday: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  return { date, time: `${get("hour")}:${get("minute")}`, weekday: new Date(`${date}T00:00:00Z`).getUTCDay() };
}

/** "2027-05-01" and "14:00" on the hotel's clock, as a moment in time. */
export function localToIso(date: string, time: string, timeZone: string): string {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  if (!Number.isFinite(wanted)) throw new Error("Check the date and time.");
  let guess = wanted;
  // Twice, so a clock change near the time still lands right.
  for (let i = 0; i < 2; i += 1) {
    const seen = localParts(new Date(guess), timeZone);
    guess += wanted - Date.parse(`${seen.date}T${seen.time}:00Z`);
  }
  return new Date(guess).toISOString();
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** "Thu, 24 Dec 2026" from a date with no time. */
export const formatDay = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
/** "Thu, 24 Dec 2026, 14:00" in the hotel's time. */
export const formatMoment = (iso: string, timeZone: string) => {
  const p = localParts(iso, timeZone);
  return `${formatDay(p.date)}, ${p.time}`;
};
export function formatWhen(startIso: string, endIso: string, timeZone: string): string {
  const a = localParts(startIso, timeZone);
  const b = localParts(endIso, timeZone);
  const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
  return a.date === b.date ? `${day(a.date)}, ${a.time} to ${b.time}` : `${day(a.date)} ${a.time} to ${day(b.date)} ${b.time}`;
}

// ---------------------------------------------------------------- hall prices

export type RateSet = { hourly?: number | null; halfDay?: number | null; fullDay?: number | null; extraHour?: number | null };
export type HallPrices = { normal?: RateSet; weekend?: RateSet; holiday?: RateSet };
export type DayKind = "normal" | "weekend" | "holiday";
export const PRICE_KINDS = ["auto", "hourly", "half_day", "full_day"] as const;
export type PriceKind = (typeof PRICE_KINDS)[number];
export const PRICE_KIND_LABEL: Record<PriceKind, string> = { auto: "Best price", hourly: "By the hour", half_day: "Half day", full_day: "Full day" };

export type PricingRules = { halfDayHours: number; fullDayHours: number; weekendDays: number[]; holidays: string[] };

export function dayKind(startIso: string, rules: Pick<PricingRules, "weekendDays" | "holidays">, timeZone: string): DayKind {
  const p = localParts(startIso, timeZone);
  if (rules.holidays.includes(p.date)) return "holiday";
  return rules.weekendDays.includes(p.weekday) ? "weekend" : "normal";
}

export type HallPrice = { ok: true; amount: number; note: string } | { ok: false; error: string };

const set = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
const hoursText = (h: number) => `${Number(h.toFixed(2))} hour${h === 1 ? "" : "s"}`;

/** What a hall costs for a time slot. Setup and clean-up time are never charged. */
export function hallPrice(
  hall: { name: string; prices: HallPrices; minHours: number },
  slot: { startsAt: string; endsAt: string; priceKind: PriceKind },
  rules: PricingRules,
  timeZone: string,
): HallPrice {
  const hours = (Date.parse(slot.endsAt) - Date.parse(slot.startsAt)) / 3_600_000;
  if (!(hours > 0)) return { ok: false, error: "The end time must be after the start time." };
  const kind = dayKind(slot.startsAt, rules, timeZone);
  const base = hall.prices.normal ?? {};
  const special = kind === "normal" ? {} : (hall.prices[kind] ?? {});
  const pick = (k: keyof RateSet) => (set(special[k]) ? special[k] : base[k]);
  const hourly = pick("hourly");
  const extra = set(pick("extraHour")) ? pick("extraHour") : hourly;
  // Only named when the hall really has its own price for that kind of day.
  const day = (...used: (keyof RateSet)[]) => (kind !== "normal" && used.some((k) => set(special[k])) ? `, ${kind} price` : "");

  const options: Partial<Record<Exclude<PriceKind, "auto">, { amount: number; note: string }>> = {};
  if (set(hourly)) {
    const charged = Math.max(hours, hall.minHours || 0);
    options.hourly = { amount: charged * hourly, note: `${hoursText(charged)}${charged > hours ? " (minimum)" : ""}${day("hourly")}` };
  }
  const block = (key: "halfDay" | "fullDay", limit: number, name: string) => {
    const rate = pick(key);
    if (!set(rate)) return null;
    if (hours <= limit) return { amount: rate, note: `${name}${day(key)}` };
    if (!set(extra)) return null;
    const over = hours - limit;
    return { amount: rate + over * extra, note: `${name} and ${hoursText(over)} extra${day(key, "extraHour")}` };
  };
  const half = block("halfDay", rules.halfDayHours, "Half day");
  const full = block("fullDay", rules.fullDayHours, "Full day");
  if (half) options.half_day = half;
  if (full) options.full_day = full;

  if (slot.priceKind !== "auto") {
    const chosen = options[slot.priceKind];
    if (!chosen) return { ok: false, error: `${hall.name} has no ${PRICE_KIND_LABEL[slot.priceKind].toLowerCase()} price for this length of time.` };
    return { ok: true, amount: roundMoney(chosen.amount), note: chosen.note };
  }
  const best = Object.values(options).sort((a, b) => a.amount - b.amount)[0];
  if (!best) return { ok: false, error: `${hall.name} has no price for this length of time. Add one in Halls and prices.` };
  return { ok: true, amount: roundMoney(best.amount), note: best.note };
}

/** The price of one more hour, for extra time on the day. */
export function extraHourPrice(hall: { prices: HallPrices }, startsAt: string, rules: PricingRules, timeZone: string): number {
  const kind = dayKind(startsAt, rules, timeZone);
  const base = hall.prices.normal ?? {};
  const special = kind === "normal" ? {} : (hall.prices[kind] ?? {});
  for (const v of [special.extraHour, base.extraHour, special.hourly, base.hourly]) if (set(v)) return v;
  return 0;
}

// ---------------------------------------------------------------- the bill

export const CHARGE_SCOPES = ["all", "hall", "food", "none"] as const;
export type ChargeScope = (typeof CHARGE_SCOPES)[number];
export const CHARGE_SCOPE_LABEL: Record<ChargeScope, string> = { all: "Everything", hall: "Hall and extras only", food: "Food and drink only", none: "Nothing" };
export type EventCharges = {
  vatPercent: number; vatOn: ChargeScope;
  servicePercent: number; serviceOn: ChargeScope;
  levyPercent: number; levyOn: ChargeScope;
  taxTiming: "close" | "payment";
};
export const NO_CHARGES: EventCharges = { vatPercent: 0, vatOn: "none", servicePercent: 0, serviceOn: "none", levyPercent: 0, levyOn: "none", taxTiming: "close" };

export type EventLineKind = "hall" | "package" | "included" | "extra" | "extra_time" | "damage" | "discount";
export type BillLine = {
  kind: EventLineKind;
  revenue: "hall" | "food";
  foodPercent: number;
  quantity: number;
  perGuest: boolean;
  minQuantity: number | null;
  unitPrice: number;
};

export function lineQuantity(line: Pick<BillLine, "perGuest" | "quantity" | "minQuantity">, guests: number): number {
  return line.perGuest ? Math.max(guests * line.quantity, line.minQuantity ?? 0) : line.quantity;
}
export function lineAmount(line: BillLine, guests: number): number {
  const amount = roundMoney(lineQuantity(line, guests) * line.unitPrice);
  return line.kind === "discount" ? -Math.abs(amount) : amount;
}

export type BillTotals = {
  hall: number; food: number; damage: number; discount: number;
  service: number; levy: number; vat: number;
  /** Levy and VAT: owed to the government. */
  tax: number;
  /** Income for the books, discount taken off and service charge added. These two and tax add up to the total. */
  revenueHall: number; revenueFood: number;
  total: number;
};

/** Adds up a bill. Damage carries no service charge or tax: it pays for a loss, it is not a sale. */
export function billTotals(lines: BillLine[], guests: number, charges: EventCharges): BillTotals {
  let hall = 0, food = 0, damage = 0, discount = 0;
  for (const l of lines) {
    const amount = lineAmount(l, guests);
    if (l.kind === "discount") discount += -amount;
    else if (l.kind === "damage") damage += amount;
    else {
      const foodPart = l.revenue === "food" ? amount : roundMoney((amount * Math.min(100, Math.max(0, l.foodPercent))) / 100);
      food += foodPart;
      hall += amount - foodPart;
    }
  }
  hall = roundMoney(hall);
  food = roundMoney(food);
  damage = roundMoney(damage);
  const gross = roundMoney(hall + food);
  discount = Math.min(roundMoney(discount), gross);
  const foodDiscount = gross > 0 ? roundMoney((discount * food) / gross) : 0;
  const netFood = roundMoney(food - foodDiscount);
  const netHall = roundMoney(hall - (discount - foodDiscount));
  const on = (scope: ChargeScope, part: "hall" | "food") => scope === "all" || scope === part;
  const part = (net: number, p: "hall" | "food") => {
    const service = on(charges.serviceOn, p) ? roundMoney((net * charges.servicePercent) / 100) : 0;
    const levy = on(charges.levyOn, p) ? roundMoney((net * charges.levyPercent) / 100) : 0;
    const vat = on(charges.vatOn, p) ? roundMoney(((net + service + levy) * charges.vatPercent) / 100) : 0;
    return { service, levy, vat };
  };
  const h = part(netHall, "hall");
  const f = part(netFood, "food");
  const service = roundMoney(h.service + f.service);
  const levy = roundMoney(h.levy + f.levy);
  const vat = roundMoney(h.vat + f.vat);
  const tax = roundMoney(levy + vat);
  const revenueHall = roundMoney(netHall + h.service + damage);
  const revenueFood = roundMoney(netFood + f.service);
  return { hall, food, damage, discount, service, levy, vat, tax, revenueHall, revenueFood, total: roundMoney(revenueHall + revenueFood + tax) };
}

/** The guest number the bill uses: the agreed number, or the number who came once it is known and higher. */
export function billedGuests(e: { guestsExpected: number; guestsFinal: number | null; guestsActual: number | null }): number {
  const agreed = e.guestsFinal ?? e.guestsExpected;
  return e.guestsActual != null ? Math.max(agreed, e.guestsActual) : agreed;
}

/** The discount as a share of everything it can come off. */
export function discountPercent(t: Pick<BillTotals, "hall" | "food" | "discount">): number {
  const gross = t.hall + t.food;
  return gross > 0 ? (t.discount / gross) * 100 : 0;
}

/** Splits money that includes tax into tax and the rest, in the same proportion as the bill. */
export function taxPart(amount: number, totals: Pick<BillTotals, "tax" | "total">): number {
  return totals.total > 0 ? roundMoney((amount * totals.tax) / totals.total) : 0;
}

/** Splits an amount without tax between hall and food income, in the same proportion as the bill. */
export function splitRevenue(amount: number, totals: Pick<BillTotals, "revenueHall" | "revenueFood">): { hall: number; food: number } {
  const all = totals.revenueHall + totals.revenueFood;
  const food = all > 0 ? roundMoney((amount * totals.revenueFood) / all) : 0;
  return { food, hall: roundMoney(amount - food) };
}

// ---------------------------------------------------------------- money in

export type PaymentLike = { kind: "bill" | "caution"; direction: "in" | "out" | "kept"; amount: number; status: "recorded" | "rejected" | "reversed"; taxPosted?: number };

/** Only recorded money counts: a payment Accounts rejected, or one that was reversed, does not. */
export function paymentTotals(payments: PaymentLike[]) {
  let paid = 0, cautionHeld = 0, cautionIn = 0, cautionKept = 0, taxPosted = 0;
  for (const p of payments) {
    if (p.status !== "recorded") continue;
    const sign = p.direction === "in" ? 1 : -1;
    if (p.kind === "bill") {
      paid += sign * p.amount;
      taxPosted += sign * (p.taxPosted ?? 0);
    } else {
      cautionHeld += sign * p.amount;
      if (p.direction === "in") cautionIn += p.amount;
      if (p.direction === "kept") cautionKept += p.amount;
    }
  }
  return { paid: roundMoney(paid), cautionHeld: roundMoney(cautionHeld), cautionIn: roundMoney(cautionIn), cautionKept: roundMoney(cautionKept), taxPosted: roundMoney(taxPosted) };
}

export type StageRule = { label: string; percent: number; daysBefore: number | null };
export type PaymentStage = { id?: string; label: string; percent: number; dueOn: string | null };
export type StageState = PaymentStage & { amount: number; paid: number; left: number; state: "paid" | "late" | "due" | "later" };

/** Dates for the hotel's stages. A stage without a day is due straight away; none falls before today. */
export function stagesFor(rules: StageRule[], eventDate: string | null, today: string): PaymentStage[] {
  return rules.map((r) => {
    if (r.daysBefore == null || !eventDate) return { label: r.label, percent: r.percent, dueOn: r.daysBefore == null ? today : null };
    const due = addDays(eventDate, -r.daysBefore);
    return { label: r.label, percent: r.percent, dueOn: due < today ? today : due };
  });
}

/** Payments fill the stages in order. The last stage takes the rounding. */
export function stageStates(stages: PaymentStage[], total: number, paid: number, today: string): StageState[] {
  let left = Math.max(0, paid);
  let given = 0;
  return stages.map((s, i) => {
    const amount = i === stages.length - 1 ? roundMoney(total - given) : roundMoney((total * s.percent) / 100);
    given = roundMoney(given + amount);
    const got = roundMoney(Math.min(left, amount));
    left = roundMoney(left - got);
    const owing = roundMoney(amount - got);
    const state = owing <= 0 ? "paid" : s.dueOn && s.dueOn < today ? "late" : s.dueOn && s.dueOn <= addDays(today, 3) ? "due" : "later";
    return { ...s, amount, paid: got, left: owing, state };
  });
}

export function stageRulesError(rules: StageRule[]): string | null {
  if (!rules.length) return "Add at least one payment stage.";
  if (rules.some((r) => !r.label.trim() || !(r.percent > 0))) return "Each payment stage needs a name and a percentage.";
  if (Math.abs(rules.reduce((s, r) => s + r.percent, 0) - 100) > 0.01) return "The payment stages must add up to 100%.";
  return null;
}

// ---------------------------------------------------------------- cancelling

export type CancelStep = { minDays: number; keepPercent: number };

export function cancelKeepPercent(steps: CancelStep[], daysBefore: number): number {
  const sorted = [...steps].sort((a, b) => b.minDays - a.minDays);
  // The day of the event, or after it, uses the last step.
  return (sorted.find((s) => daysBefore >= s.minDays) ?? sorted[sorted.length - 1])?.keepPercent ?? 0;
}

/** What the hotel keeps, gives back, or is still owed when an event is cancelled. */
export function cancelSettlement(p: { steps: CancelStep[]; total: number; paid: number; eventDate: string | null; today: string }) {
  const days = p.eventDate ? daysBetween(p.today, p.eventDate) : Number.MAX_SAFE_INTEGER;
  const keepPercent = cancelKeepPercent(p.steps, days);
  const fee = Math.min(roundMoney((p.total * keepPercent) / 100), roundMoney(p.total));
  return { days, keepPercent, fee, ...settleFee(fee, p.paid) };
}
export function settleFee(fee: number, paid: number) {
  return { kept: roundMoney(Math.min(fee, Math.max(0, paid))), refund: roundMoney(Math.max(0, paid - fee)), owed: roundMoney(Math.max(0, fee - paid)) };
}

export function cancelStepsText(steps: CancelStep[]): string[] {
  const sorted = [...steps].sort((a, b) => b.minDays - a.minDays);
  return sorted.map((s, i) => {
    const upper = i === 0 ? null : sorted[i - 1]!.minDays - 1;
    const when = upper == null ? `${s.minDays} days or more before` : s.minDays <= 0 ? `${upper} days or fewer before` : `${s.minDays} to ${upper} days before`;
    return `${when} the event: the hotel keeps ${s.keepPercent}% of the event total`;
  });
}

// ---------------------------------------------------------------- equipment

export type EquipmentNeed = { eventId: string; code: string; title: string; itemId: string; quantity: number; startsAt: string; endsAt: string };
export type EquipmentShortage = { itemId: string; itemName: string; owned: number; needed: number; events: { eventId: string; code: string; title: string; quantity: number }[] };

/** Items the hotel owns that events on at the same time need more of than there are. */
export function equipmentShortages(needs: EquipmentNeed[], items: { id: string; name: string; owned: number | null }[]): EquipmentShortage[] {
  const out: EquipmentShortage[] = [];
  for (const item of items) {
    if (item.owned == null) continue;
    const mine = needs.filter((n) => n.itemId === item.id);
    let worst: EquipmentShortage | null = null;
    // The need only goes up when an event starts, so checking each start finds the busiest moment.
    for (const at of mine) {
      const moment = Date.parse(at.startsAt);
      const now = mine.filter((n) => Date.parse(n.startsAt) <= moment && Date.parse(n.endsAt) > moment);
      // The same chairs serve every hall time of one event, so an event counts once at its largest.
      const byEvent = new Map<string, EquipmentShortage["events"][number]>();
      for (const n of now) {
        const seen = byEvent.get(n.eventId);
        if (!seen || seen.quantity < n.quantity) byEvent.set(n.eventId, { eventId: n.eventId, code: n.code, title: n.title, quantity: n.quantity });
      }
      const events = [...byEvent.values()];
      const needed = events.reduce((s, e) => s + e.quantity, 0);
      if (needed > item.owned && (!worst || needed > worst.needed)) worst = { itemId: item.id, itemName: item.name, owned: item.owned, needed, events };
    }
    if (worst) out.push(worst);
  }
  return out;
}

// ---------------------------------------------------------------- the event sheet

export const EVENT_DEPARTMENTS = ["events", "kitchen", "store", "housekeeping", "maintenance", "frontdesk", "fb", "accounts"] as const;
export type EventDepartment = (typeof EVENT_DEPARTMENTS)[number];
export const EVENT_DEPARTMENT_LABEL: Record<EventDepartment, string> = {
  events: "Events",
  kitchen: "Kitchen",
  store: "Store",
  housekeeping: "Housekeeping",
  maintenance: "Maintenance",
  frontdesk: "Front Desk",
  fb: "Restaurant and bar",
  accounts: "Accounts",
};

export type MenuItem = { id: string; name: string; menuItemId: string | null; perGuest: number; serveAt: string; notes: string };
export type EventContact = { name: string; role: string; phone: string };
export type EventVendor = { name: string; service: string; phone: string };

export const menuPortions = (m: Pick<MenuItem, "perGuest">, guests: number) => Math.ceil(m.perGuest * guests - 1e-9);

export type TaskTemplate = { department: EventDepartment; title: string; hoursBefore: number };
export const DEFAULT_TASKS: TaskTemplate[] = [
  { department: "events", title: "Call the organiser to check the final details", hoursBefore: 72 },
  { department: "kitchen", title: "Check the menu, guest number and serving times", hoursBefore: 48 },
  { department: "store", title: "Get the drinks and supplies ready", hoursBefore: 24 },
  { department: "maintenance", title: "Test the sound, lights, air conditioning and generator", hoursBefore: 24 },
  { department: "housekeeping", title: "Clean the hall and set the layout", hoursBefore: 6 },
  { department: "events", title: "Walk through the hall before guests arrive", hoursBefore: 2 },
];
export function tasksFor(lists: Record<string, TaskTemplate[]>, eventType: string): TaskTemplate[] {
  return lists[eventType]?.length ? lists[eventType]! : lists.other?.length ? lists.other : DEFAULT_TASKS;
}

// ---------------------------------------------------------------- quotes

/** What a quote promised. If this differs from the event now, the quote is out of date and can't be accepted. */
export function quoteFingerprint(p: {
  guests: number;
  sessions: { spaceId: string; startsAt: string; endsAt: string; layout: string }[];
  lines: (BillLine & { description: string })[];
  charges: EventCharges;
}): string {
  const at = (s: string) => new Date(s).toISOString();
  return JSON.stringify([
    p.guests,
    p.sessions.map((s) => [s.spaceId, at(s.startsAt), at(s.endsAt), s.layout].join("|")).sort(),
    p.lines.map((l) => [l.kind, l.description, lineQuantity(l, p.guests), l.unitPrice].join("|")).sort(),
    [p.charges.vatPercent, p.charges.vatOn, p.charges.servicePercent, p.charges.serviceOn, p.charges.levyPercent, p.charges.levyOn],
  ]);
}

export function quoteState(q: { status: string; validUntil: string; fingerprint?: string }, now: { today: string; fingerprint?: string }): "accepted" | "open" | "expired" | "changed" | "replaced" | "declined" {
  if (q.status === "accepted" || q.status === "replaced" || q.status === "declined") return q.status;
  if (q.validUntil < now.today) return "expired";
  if (q.fingerprint && now.fingerprint && q.fingerprint !== now.fingerprint) return "changed";
  return "open";
}
