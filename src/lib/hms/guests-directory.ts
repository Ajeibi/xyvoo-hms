import { createServerSupabaseClient } from "@/lib/supabase/server";
import { guestHasVipTag } from "@/lib/hms/front-desk-board";
import { fetchAll, foldGuestMetrics, loadBilled, loadStays, type StayInput } from "@/lib/hms/guest-metrics";
import { getLoyaltySettings, getLoyaltyTotals } from "@/lib/hms/guest-loyalty";
import { tierFor } from "@/lib/hms/guest-loyalty-shared";
import { loadSegmentPool, rulesForKey } from "@/lib/hms/guest-segments";
import { matchesRules } from "@/lib/hms/guest-segments-shared";

function displayName(g: { title?: string | null; first_name: string; last_name: string }) {
  const title = g.title?.trim();
  const name = `${g.first_name} ${g.last_name}`.trim();
  return title ? `${title} ${name}` : name;
}

const OPEN_REQUEST_STATUSES = ["pending", "assigned", "in_progress", "waiting", "escalated"];

export type GuestDirectoryRow = {
  id: string;
  displayName: string;
  phone: string;
  email: string;
  tags: string[];
  isVip: boolean;
  visitCount: number;
  openRequestCount: number;
  lastStayAt: string | null;
  /** What they have been billed over all their stays. */
  spend: number;
  companyName: string | null;
  tier: string | null;
  /** Has agreed to marketing on at least one channel. */
  canMarket: boolean;
  anonymised: boolean;
};

export type GuestDirectorySummary = {
  totalGuests: number;
  vipGuests: number;
  withOpenRequests: number;
  repeatGuests: number;
};

export type GuestDirectoryPayload = {
  rows: GuestDirectoryRow[];
  summary: GuestDirectorySummary;
  total: number;
};

const DEFAULT_PAGE_SIZE = 10;

const BASE_COLUMNS = "id,title,first_name,last_name,phone,email,tags,created_at";
const EXTRA_COLUMNS = `${BASE_COLUMNS},company_id,anonymised_at,marketing_email,marketing_sms,marketing_whatsapp`;

const NO_MATCH = "00000000-0000-0000-0000-000000000000";

/**
 * One page of the guest list. Only that page's guests get the heavier work (stays, spend, requests).
 *  - `search` matches name, phone, email or ID number.
 *  - `segment` (builtin:... or saved:...) shows only the guests in that segment.
 *  - `vipOnly` filters on the "vip" tag at the database, the same signal guestHasVipTag() reads. A guest who is
 *    VIP only through a past booking's vip_flag won't match this checkbox; the VIP segment does include them.
 */
export async function getGuestsDirectory(
  tenantId: string,
  opts?: { search?: string; vipOnly?: boolean; segment?: string | null; page?: number; pageSize?: number; /** False when only the names are needed: skips the whole-hotel tiles. */ summary?: boolean },
): Promise<GuestDirectoryPayload> {
  const supabase = createServerSupabaseClient();
  const page = Math.max(1, opts?.page ?? 1);
  const pageSize = opts?.pageSize ?? DEFAULT_PAGE_SIZE;
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  const words = (opts?.search ?? "").split(/[\s,]+/).filter(Boolean).map((w) => w.replace(/[%_()]/g, "\\$&"));

  // A segment narrows the list to a set of guest ids worked out from stays and spend.
  let segmentIds: string[] | null = null;
  if (opts?.segment) {
    const found = await rulesForKey(supabase, tenantId, opts.segment);
    if (found) {
      const pool = await loadSegmentPool(supabase, tenantId);
      const now = new Date();
      segmentIds = pool
        .filter((g) => matchesRules(found.rules, g, now))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((g) => g.id);
    }
  }

  const run = async (columns: string) => {
    let query = supabase.schema("hotel").from("guests").select(columns, { count: "exact" }).eq("tenant_id", tenantId);
    // Every word must appear somewhere, so "Ada Obi" finds Ada Obi.
    for (const word of words) {
      query = query.or(
        `first_name.ilike.%${word}%,last_name.ilike.%${word}%,phone.ilike.%${word}%,email.ilike.%${word}%,id_number.ilike.%${word}%`,
      );
    }
    // `tags` is jsonb, so the value goes as a JSON string. An array would be sent as a Postgres array literal and the query would fail.
    if (opts?.vipOnly) query = query.contains("tags", JSON.stringify(["vip"]));
    if (segmentIds) {
      // The segment is cut into pages by its own id list.
      return query.in("id", segmentIds.length > 0 ? segmentIds.slice(from, to + 1) : [NO_MATCH]).order("last_name");
    }
    return query.order("last_name").range(from, to);
  };

  const loadRows = async () => {
    const res = await run(EXTRA_COLUMNS);
    // The profile and consent columns may not be added to the database yet: carry on with the old ones.
    return res.error ? run(BASE_COLUMNS) : res;
  };

  // Everything that doesn't wait on something else loads at once: each trip to the database costs the same whatever it fetches.
  const [res, hotel, loyalty] = await Promise.all([
    loadRows(),
    opts?.summary === false ? null : loadHotelTotals(supabase, tenantId),
    getLoyaltySettings(supabase, tenantId),
  ]);
  const guestRows = (res.data ?? []) as unknown as Record<string, unknown>[];
  const total = segmentIds && words.length === 0 && !opts?.vipOnly ? segmentIds.length : (res.count ?? 0);
  const summary = hotel ? summarise(hotel) : EMPTY_SUMMARY;

  if (guestRows.length === 0) {
    return { rows: [], summary, total };
  }

  const guestIds = guestRows.map((g) => g.id as string);
  const onPage = new Set(guestIds);
  // The tiles already read every stay, so the page's own stays are picked out of those.
  const stays = hotel ? hotel.stays.filter((s) => s.guests.some((g) => onPage.has(g.guestId))) : await loadStays(supabase, tenantId, guestIds);
  const billedIds = stays.filter((s) => s.status === "checked_in" || s.status === "checked_out").map((s) => s.id);
  const companyIds = [...new Set(guestRows.map((g) => g.company_id as string | null | undefined).filter((x): x is string => Boolean(x)))];

  const [billed, companies, openRequests, loyaltyTotals] = await Promise.all([
    loadBilled(supabase, tenantId, billedIds),
    companyIds.length > 0
      ? supabase.schema("hotel").from("ar_customers").select("id,name").eq("tenant_id", tenantId).in("id", companyIds)
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    hotel ? hotel.openRequests : loadOpenRequests(supabase, tenantId, stays.map((s) => s.id)),
    loyalty.enabled ? getLoyaltyTotals(supabase, tenantId, guestIds) : new Map<string, { balance: number; lifetime: number }>(),
  ]);
  const metrics = foldGuestMetrics(stays, billed);
  const companyName = new Map((companies.data ?? []).map((c) => [c.id as string, c.name as string]));

  let rows: GuestDirectoryRow[] = guestRows.map((g) => {
    const tags = Array.isArray(g.tags) ? (g.tags as unknown[]).filter((t): t is string => typeof t === "string") : [];
    const own = stays.filter((s) => s.guests.some((x) => x.guestId === g.id));

    const visitCount = own.filter((s) => s.status === "checked_in" || s.status === "checked_out").length;
    const isVip = guestHasVipTag({ tags }) || own.some((s) => s.vipFlag);
    const openRequestCount = own.reduce((sum, s) => sum + (openRequests.get(s.id) ?? 0), 0);
    const lastStayAt = own.reduce<string | null>((latest, s) => {
      if (!s.departureAt) return latest;
      if (!latest || new Date(s.departureAt).getTime() > new Date(latest).getTime()) return s.departureAt;
      return latest;
    }, null);
    const t = loyaltyTotals.get(g.id as string);

    return {
      id: g.id as string,
      displayName: displayName(g as unknown as { title?: string | null; first_name: string; last_name: string }),
      phone: g.phone as string,
      email: g.email as string,
      tags,
      isVip,
      visitCount,
      openRequestCount,
      lastStayAt,
      spend: metrics.get(g.id as string)?.spend ?? 0,
      companyName: g.company_id ? (companyName.get(g.company_id as string) ?? null) : null,
      tier: loyalty.enabled ? (tierFor(t?.lifetime ?? 0, loyalty.tiers).tier?.name ?? null) : null,
      canMarket: Boolean(g.marketing_email || g.marketing_sms || g.marketing_whatsapp),
      anonymised: Boolean(g.anonymised_at),
    };
  });

  // A segment keeps its own order (by name) rather than the database's.
  if (segmentIds) rows = rows.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return { rows, summary, total };
}

const EMPTY_SUMMARY: GuestDirectorySummary = { totalGuests: 0, vipGuests: 0, withOpenRequests: 0, repeatGuests: 0 };

type HotelTotals = { guests: { id: string; tags: unknown }[]; stays: StayInput[]; openRequests: Map<string, number> };

/** Open requests per stay: for the whole hotel, or only the stays named. */
async function loadOpenRequests(supabase: ReturnType<typeof createServerSupabaseClient>, tenantId: string, reservationIds?: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (reservationIds && reservationIds.length === 0) return out;
  const rows = await fetchAll<{ reservation_id: string | null }>((from, to) => {
    let q = supabase.schema("hotel").from("guest_requests").select("reservation_id").eq("tenant_id", tenantId).in("status", OPEN_REQUEST_STATUSES);
    if (reservationIds) q = q.in("reservation_id", reservationIds);
    return q.order("id").range(from, to);
  });
  for (const r of rows) if (r.reservation_id) out.set(r.reservation_id, (out.get(r.reservation_id) ?? 0) + 1);
  return out;
}

/** What the tiles count over: every guest, stay and open request, read side by side and in pages so a big hotel isn't cut short. */
async function loadHotelTotals(supabase: ReturnType<typeof createServerSupabaseClient>, tenantId: string): Promise<HotelTotals> {
  const [guests, stays, openRequests] = await Promise.all([
    fetchAll<{ id: string; tags: unknown }>((from, to) =>
      supabase.schema("hotel").from("guests").select("id,tags").eq("tenant_id", tenantId).order("id").range(from, to),
    ),
    loadStays(supabase, tenantId),
    loadOpenRequests(supabase, tenantId),
  ]);
  return { guests, stays, openRequests };
}

function summarise({ guests, stays, openRequests }: HotelTotals): GuestDirectorySummary {
  const staysByGuest = new Map<string, StayInput[]>();
  for (const s of stays) {
    for (const g of s.guests) {
      const list = staysByGuest.get(g.guestId);
      if (list) list.push(s);
      else staysByGuest.set(g.guestId, [s]);
    }
  }
  const summary = { ...EMPTY_SUMMARY, totalGuests: guests.length };
  for (const g of guests) {
    const tags = Array.isArray(g.tags) ? g.tags.filter((t): t is string => typeof t === "string") : [];
    const own = staysByGuest.get(g.id) ?? [];
    if (guestHasVipTag({ tags }) || own.some((s) => s.vipFlag)) summary.vipGuests++;
    if (own.some((s) => openRequests.has(s.id))) summary.withOpenRequests++;
    if (own.filter((s) => s.status === "checked_in" || s.status === "checked_out").length > 1) summary.repeatGuests++;
  }
  return summary;
}
