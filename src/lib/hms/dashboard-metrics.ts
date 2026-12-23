import type { SupabaseClient } from "@supabase/supabase-js";
import { floorLabelPlain } from "@/lib/hms/floor-label";
import type {
  DashboardAnalyticsModel,
  DashboardPeriod,
  FloorStatusItem,
  FoodAndBeverageView,
  KitchenView,
  OccupancyTrend,
  RoomStatusItem,
} from "@/components/hms/dashboard/analytics/dashboard-analytics-types";
import type { MetricTileItem, StatusRowItem, SummaryTileItem } from "@/components/hms/dashboard/analytics/shared";
import { formatPricingAmount } from "@/lib/hms/room-pricing";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getInventoryDashboardStats, getLowStockLevels } from "@/lib/hms/inventory-stock";
import {
  buildDashboardFbSections,
  PERIOD_NOUN,
  type DashboardFbItemRow,
  type DashboardFbOrderRow,
  type DashboardFbOutletRow,
} from "@/lib/hms/dashboard-fb-metrics";
import { inUtcDay } from "@/lib/hms/dashboard-revenue-series";
import { buildDashboardTrendViews, DASHBOARD_TREND_DAYS, emptyTrendViews } from "@/lib/hms/dashboard-trends";
import { getTenantFbSettings } from "@/lib/hms/fb-settings";
import { addDays, eachDate, hotelDate } from "@/lib/hms/reports/dates";
import { fetchAll, getReportTimeZone, loadFolioRevenue, loadWalkInFb } from "@/lib/hms/reports/load";
import { buildDaySeries, nightsSold, type StayRow } from "@/lib/hms/reports/numbers";

type RoomUnitRow = { id: string; status: string; floor: number };
type ReservationRow = {
  status: string;
  arrival_at: string;
  departure_at: string;
  adults: number;
  children_json: unknown;
  rate_per_night: string | number;
  total_room_charges: string | number;
  checked_in_at: string | null;
  checked_out_at: string | null;
  room_unit_id: string | null;
};

function utcDayRangeIso(reference = new Date()) {
  const y = reference.getUTCFullYear();
  const m = reference.getUTCMonth();
  const d = reference.getUTCDate();
  const start = new Date(Date.UTC(y, m, d, 0, 0, 0, 0));
  const next = new Date(Date.UTC(y, m, d + 1, 0, 0, 0, 0));
  return { startIso: start.toISOString(), nextIso: next.toISOString() };
}

function parseTs(value: string) {
  return new Date(value).getTime();
}

import {
  countInHouseGuestHeadcount,
} from "@/lib/hms/reservation-metrics";

function monthShortLabel(year: number, monthIndex: number) {
  return new Date(Date.UTC(year, monthIndex, 1)).toLocaleString("en-US", { month: "short", timeZone: "UTC" });
}

/** Occupancy for each of the last months: nights actually held (see reports/numbers.ts) over rooms times days. */
function buildOccupancyTrendFromReservations(
  reservations: ReservationRow[],
  totalRooms: number,
  today: string,
  monthsBack = 8,
): OccupancyTrend {
  const now = new Date(`${today}T00:00:00Z`);
  const labels: string[] = [];
  const values: number[] = [];
  const safeRooms = Math.max(totalRooms, 1);
  const stays = reservations.map((r, i) => ({ ...r, id: String(i), total_room_charges: r.total_room_charges, created_at: r.arrival_at })) as StayRow[];

  for (let i = monthsBack - 1; i >= 0; i -= 1) {
    const anchor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const y = anchor.getUTCFullYear();
    const m = anchor.getUTCMonth();
    labels.push(monthShortLabel(y, m));
    const from = anchor.toISOString().slice(0, 10);
    const to = new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
    const dates = eachDate(from, to > today ? today : to);
    let sold = 0;
    for (const v of nightsSold(stays, dates, today).values()) sold += v.sold;
    const capacity = safeRooms * Math.max(dates.length, 1);
    values.push(Math.round((sold / capacity) * 100));
  }

  return { labels, values };
}

function emptyFoodAndBeverageView(currency: string, period: DashboardPeriod): FoodAndBeverageView {
  const periodNoun = PERIOD_NOUN[period];
  return {
    items: [
      {
        label: "F&B revenue",
        value: formatPricingAmount(0, currency),
        description: `No tickets closed ${periodNoun}.`,
      },
      {
        label: "Orders",
        value: "0",
        description: `Closed outlet orders ${periodNoun}, by hotel day.`,
      },
      {
        label: "Average bill",
        value: formatPricingAmount(0, currency),
        description: `Average spend per closed order ${periodNoun}.`,
      },
      {
        label: "Charge to room",
        value: formatPricingAmount(0, currency),
        description: `Room-charge orders posted to folios ${periodNoun}.`,
      },
    ],
    outletBreakdownItems: [
      {
        title: "Restaurant",
        detail: `No restaurant tickets closed ${periodNoun}.`,
        value: formatPricingAmount(0, currency),
        tone: "info",
      },
      {
        title: "Bar",
        detail: `No bar tickets closed ${periodNoun}.`,
        value: formatPricingAmount(0, currency),
        tone: "info",
      },
      {
        title: "Room service",
        detail: `No room-service tickets closed ${periodNoun}.`,
        value: formatPricingAmount(0, currency),
        tone: "info",
      },
    ],
  };
}

function emptyKitchenView(period: DashboardPeriod): KitchenView {
  const periodNoun = PERIOD_NOUN[period];
  return {
    items: [
      {
        label: "Open tickets",
        value: "0",
        description: "Kitchen tickets still in prep (live, not affected by the period filter).",
      },
      {
        label: "Average prep time",
        value: "—",
        description: `Average prep time for tickets closed ${periodNoun}.`,
      },
      {
        label: "Delayed orders",
        value: "0",
        description: `Tickets past the kitchen SLA ${periodNoun}.`,
      },
      {
        label: "Ready for service",
        value: "0",
        description: "Tickets marked ready and awaiting pickup (live, not affected by the period filter).",
      },
    ],
    alertItems: [
      {
        title: "Kitchen queue",
        detail: "No kitchen alerts for the current shift.",
        tone: "info",
      },
    ],
  };
}

const DASHBOARD_PERIODS: DashboardPeriod[] = ["day", "week", "month"];

function emptyDepartmentPlaceholders(currency: string): Pick<
  DashboardAnalyticsModel,
  "foodAndBeverageViews" | "kitchenViews" | "inventorySummary" | "lowStockItems"
> {
  return {
    foodAndBeverageViews: Object.fromEntries(
      DASHBOARD_PERIODS.map((period) => [period, emptyFoodAndBeverageView(currency, period)]),
    ) as Record<DashboardPeriod, FoodAndBeverageView>,
    kitchenViews: Object.fromEntries(
      DASHBOARD_PERIODS.map((period) => [period, emptyKitchenView(period)]),
    ) as Record<DashboardPeriod, KitchenView>,
    inventorySummary: [
      { label: "Tracked SKUs", value: "0", caption: "No stock items on file." },
      { label: "Par variance", value: "0", caption: "No par levels configured." },
      { label: "Reorder queue", value: "0", caption: "No reorder alerts." },
    ],
    lowStockItems: [
      {
        title: "Stock visibility",
        detail: "No consumables catalog on file.",
        tone: "info",
      },
    ],
  };
}

async function buildInventoryDashboardSections(
  supabase: SupabaseClient,
  tenantId: string,
  currency: string,
): Promise<Pick<DashboardAnalyticsModel, "inventorySummary" | "lowStockItems">> {
  const [stats, lowStock] = await Promise.all([
    getInventoryDashboardStats(supabase, tenantId),
    getLowStockLevels(supabase, tenantId),
  ]);

  const inventorySummary: SummaryTileItem[] = [
    {
      label: "Tracked SKUs",
      value: String(stats.skuCount),
      caption: stats.skuCount > 0 ? formatPricingAmount(stats.stockValue, currency) + " in stock" : "No stock items on file.",
    },
    {
      label: "Low stock",
      value: String(stats.lowStockCount),
      caption: stats.lowStockCount > 0 ? "Item(s) at or below reorder point." : "Everything is above its reorder point.",
    },
    {
      label: "Reorder queue",
      value: String(stats.pendingRequisitions),
      caption: stats.pendingRequisitions > 0 ? "Requisition(s) awaiting action." : "No pending requisitions.",
    },
  ];

  const lowStockItems: StatusRowItem[] =
    lowStock.length > 0
      ? lowStock.slice(0, 5).map((l) => ({
          title: l.item_name,
          detail: `${l.location_name}: ${l.qty_on_hand} ${l.unit_of_measure} on hand (reorder at ${l.reorder_point}).`,
          tone: "warning" as const,
        }))
      : [
          {
            title: "Stock visibility",
            detail: "No items are currently below their reorder point.",
            tone: "info" as const,
          },
        ];

  return { inventorySummary, lowStockItems };
}

function emptyDashboardModel(currency: string): DashboardAnalyticsModel {
  const dept = emptyDepartmentPlaceholders(currency);
  return {
    financialBase: {
      grossRevenueToday: 0,
      effectiveAverageRate: 0,
      occupancyRate: 0,
    },
    financialTrendViews: emptyTrendViews(),
    movementItems: [
      { label: "Arrivals today", value: "0", description: "No arrivals scheduled for today." },
      { label: "Departures today", value: "0", description: "No departures scheduled for today." },
      { label: "No-shows", value: "0", description: "Marked no-show in the last 7 days." },
      { label: "Cancellations", value: "0", description: "Cancelled in the last 30 days." },
    ],
    roomStatusItems: [
      { label: "Occupied", value: 0 },
      { label: "Vacant clean", value: 0 },
      { label: "Dirty", value: 0 },
      { label: "Inspected", value: 0 },
    ],
    floorStatusItems: [
      {
        label: "No room inventory",
        value: 0,
        color: "rgba(148, 163, 184, 0.78)",
        colorClass: "bg-slate-400",
      },
    ],
    occupancyTrend: { labels: [], values: [] },
    ...dept,
    operationalAlerts: [
      {
        title: "Operations clear",
        detail: "No property alerts from room or reservation data.",
        tone: "info",
      },
    ],
  };
}

function buildOperationalAlerts(
  rooms: RoomUnitRow[],
  reservations: ReservationRow[],
  now = new Date(),
): StatusRowItem[] {
  const alerts: StatusRowItem[] = [];
  const maint = rooms.filter((r) => r.status === "maintenance" || r.status === "out_of_order").length;
  const dirty = rooms.filter((r) => r.status === "dirty").length;
  const { startIso } = utcDayRangeIso(now);
  const noShowsWeek = reservations.filter(
    (r) =>
      r.status === "no_show" && parseTs(r.arrival_at) >= parseTs(startIso) - 7 * 86400000,
  ).length;

  if (maint > 0) {
    alerts.push({
      title: "Rooms offline",
      detail: `${maint} unit(s) in maintenance or out of order.`,
      tone: "warning",
    });
  }
  if (dirty >= 6) {
    alerts.push({
      title: "Housekeeping backlog",
      detail: `${dirty} rooms are still flagged dirty — align cleaning priorities.`,
      tone: "warning",
    });
  } else if (dirty > 0) {
    alerts.push({
      title: "Dirty rooms",
      detail: `${dirty} room(s) awaiting housekeeping turnover.`,
      tone: "info",
    });
  }
  if (noShowsWeek > 0) {
    alerts.push({
      title: "Recent no-shows",
      detail: `${noShowsWeek} reservation(s) marked no-show in the last week.`,
      tone: "critical",
    });
  }

  if (alerts.length === 0) {
    alerts.push({
      title: "Operations clear",
      detail: "No automated property alerts fired from room and reservation data.",
      tone: "info",
    });
  }
  return alerts;
}

export type DashboardMetricsResult = {
  model: DashboardAnalyticsModel;
  reservationRecordCount: number;
  inHouseGuestHeadcount: number;
};

/**
 * Loads dashboard analytics from hotel schema tables.
 * Room/floor "occupied" KPIs follow in-house check-ins on assigned keys (not raw `occupied` alone).
 */
export async function getHotelDashboardMetrics(params: {
  tenantId: string | null;
  /** From pricing setup — used when room inventory table is empty */
  totalRoomsFromPricing: number;
  averageRateFromPricing: number | null;
  currency: string;
}): Promise<DashboardMetricsResult> {
  const { tenantId, totalRoomsFromPricing, averageRateFromPricing, currency } = params;

  if (!tenantId) {
    return {
      model: emptyDashboardModel(currency),
      reservationRecordCount: 0,
      inHouseGuestHeadcount: 0,
    };
  }

  const supabase = createServerSupabaseClient();
  const now = new Date();
  const timeZone = await getReportTimeZone(supabase, tenantId);
  const today = hotelDate(now, timeZone);
  const trendFrom = addDays(today, -(DASHBOARD_TREND_DAYS - 1));
  // F&B tickets: everything still open, plus anything from the window the cards and charts look at.
  const fbSince = new Date(now.getTime() - (DASHBOARD_TREND_DAYS + 9) * 86_400_000).toISOString();

  let queryError: unknown = null;
  const guarded = async <T>(rows: Promise<T[]>): Promise<T[]> => {
    try {
      return await rows;
    } catch (e) {
      queryError ??= e;
      return [];
    }
  };

  // Every query is paged: one select returns at most 1,000 rows, which would quietly cut a busy hotel's figures short.
  const [
    roomRows,
    resRows,
    folio,
    walkIn,
    fbOrderRowsAll,
    { data: fbOutletRows, error: fbOutletError },
    fbItemRowsAll,
    fbSettings,
  ] = await Promise.all([
    guarded(
      fetchAll<RoomUnitRow>((a, b) =>
        supabase.schema("hotel").from("room_units").select("id,status,floor").eq("tenant_id", tenantId).order("id", { ascending: true }).range(a, b),
      ),
    ),
    guarded(
      fetchAll<ReservationRow & { id: string }>((a, b) =>
        supabase
          .schema("hotel")
          .from("reservations")
          .select(
            "id,status,arrival_at,departure_at,nights,adults,children_json,rate_per_night,total_room_charges,checked_in_at,checked_out_at,room_unit_id",
          )
          .eq("tenant_id", tenantId)
          .order("id", { ascending: true })
          .range(a, b),
      ),
    ),
    guarded(loadFolioRevenue(supabase, tenantId, trendFrom, today, timeZone)),
    guarded(loadWalkInFb(supabase, tenantId, trendFrom, today, timeZone)),
    guarded(
      fetchAll<DashboardFbOrderRow & { id: string }>((a, b) =>
        supabase
          .schema("hotel")
          .from("fb_orders")
          .select(
            "id,outlet_id,status,settlement_method,subtotal,closed_at,sent_to_kitchen_at,kitchen_ready_at,created_at,voided_at,source",
          )
          .eq("tenant_id", tenantId)
          .or(`created_at.gte.${fbSince},closed_at.is.null`)
          .order("id", { ascending: true })
          .range(a, b),
      ),
    ),
    supabase.schema("hotel").from("fb_outlets").select("id,name,outlet_type").eq("tenant_id", tenantId),
    guarded(
      fetchAll<{ order_id: string; kitchen_status: string }>((a, b) =>
        supabase
          .schema("hotel")
          .from("fb_order_items")
          .select("order_id,kitchen_status")
          .eq("tenant_id", tenantId)
          .gte("created_at", fbSince)
          .order("id", { ascending: true })
          .range(a, b),
      ),
    ),
    getTenantFbSettings(supabase, tenantId),
  ]);

  if (queryError) {
    console.warn("[dashboard-metrics] hotel schema query failed:", queryError);
    return {
      model: emptyDashboardModel(currency),
      reservationRecordCount: 0,
      inHouseGuestHeadcount: 0,
    };
  }

  const rooms = roomRows;
  const reservations = resRows;
  const fbOrderRows = fbOrderRowsAll;
  const fbItemRows = fbItemRowsAll;
  // Stays are stored as wall-clock times written as UTC, so "today" for them is the hotel's own date read as a UTC day.
  const stayNow = new Date(`${today}T12:00:00Z`);
  const { startIso, nextIso } = utcDayRangeIso(stayNow);

  const inventoryRooms = rooms.length > 0 ? rooms.length : Math.max(totalRoomsFromPricing, 1);

  const inHouseRes = reservations.filter((r) => r.status === "checked_in");
  const occupiedKeysFromStays = new Set(
    inHouseRes.map((r) => r.room_unit_id).filter((id): id is string => Boolean(id)),
  );

  const statusCounts = new Map<string, number>();
  for (const r of rooms) {
    let bucket: string;
    if (occupiedKeysFromStays.has(r.id)) {
      bucket = "occupied";
    } else if (r.status === "occupied") {
      bucket = "vacant_clean";
    } else {
      bucket = r.status;
    }
    statusCounts.set(bucket, (statusCounts.get(bucket) ?? 0) + 1);
  }

  const occupiedRooms = statusCounts.get("occupied") ?? 0;
  const vacantClean = statusCounts.get("vacant_clean") ?? 0;
  const dirtyRooms = statusCounts.get("dirty") ?? 0;
  const inspectedRooms = statusCounts.get("inspected") ?? 0;
  const maintenanceRooms =
    (statusCounts.get("maintenance") ?? 0) + (statusCounts.get("out_of_order") ?? 0);

  const roomStatusItems: RoomStatusItem[] = [
    { label: "Occupied", value: occupiedRooms },
    { label: "Vacant clean", value: vacantClean },
    { label: "Dirty", value: dirtyRooms },
    { label: "Inspected", value: inspectedRooms },
    ...(maintenanceRooms > 0 ? [{ label: "Maintenance / OOO", value: maintenanceRooms }] : []),
  ];

  const floorsPresent = new Set<number>();
  for (const r of rooms) {
    floorsPresent.add(r.floor);
  }
  const sortedFloors = [...floorsPresent].sort((a, b) => a - b);

  const occupiedByFloor = new Map<number, number>();
  for (const r of rooms) {
    if (!occupiedKeysFromStays.has(r.id)) continue;
    occupiedByFloor.set(r.floor, (occupiedByFloor.get(r.floor) ?? 0) + 1);
  }

  const palette = ["rgba(37, 99, 235, 0.9)", "rgba(14, 165, 233, 0.88)", "rgba(99, 102, 241, 0.88)"];
  const floorClasses = ["bg-blue-500", "bg-sky-500", "bg-indigo-500"];
  const floorStatusItems: FloorStatusItem[] = sortedFloors.map((fl, idx) => ({
    label: floorLabelPlain(fl),
    value: occupiedByFloor.get(fl) ?? 0,
    color: palette[idx % palette.length] ?? "rgba(100, 116, 139, 0.85)",
    colorClass: floorClasses[idx % floorClasses.length] ?? "bg-slate-400",
  }));

  if (floorStatusItems.length === 0) {
    floorStatusItems.push({
      label: "No room inventory",
      value: 0,
      color: "rgba(148, 163, 184, 0.78)",
      colorClass: "bg-slate-400",
    });
  }

  const arrivalsToday = reservations.filter((r) => inUtcDay(r.arrival_at, stayNow)).length;
  const pendingArrivals = reservations.filter((r) => inUtcDay(r.arrival_at, stayNow) && r.status === "confirmed").length;

  const departuresToday = reservations.filter((r) => inUtcDay(r.departure_at, stayNow)).length;
  const pendingCheckouts = reservations.filter(
    (r) => inUtcDay(r.departure_at, stayNow) && r.status === "checked_in",
  ).length;

  const noShowsWindow = reservations.filter((r) => {
    if (r.status !== "no_show") return false;
    return parseTs(r.arrival_at) >= parseTs(startIso) - 7 * 86400000;
  }).length;

  const cancellationsWindow = reservations.filter((r) => {
    if (r.status !== "cancelled") return false;
    return parseTs(r.arrival_at) >= parseTs(startIso) - 30 * 86400000;
  }).length;

  const inHouseGuestHeadcount = countInHouseGuestHeadcount(reservations);

  const stayOversTonight = inHouseRes.filter((r) => parseTs(r.departure_at) > parseTs(nextIso)).length;

  const movementItems: MetricTileItem[] = [
    {
      label: "Arrivals today",
      value: String(arrivalsToday),
      description:
        pendingArrivals > 0
          ? `${pendingArrivals} reservation(s) still pending check-in`
          : "No pending arrivals for the rest of today.",
    },
    {
      label: "Departures today",
      value: String(departuresToday),
      description:
        pendingCheckouts > 0
          ? `${pendingCheckouts} in-house reservation(s) still need checkout`
          : "No departures pending checkout right now.",
    },
    {
      label: "No-shows",
      value: String(noShowsWindow),
      description: "Marked no-show in the last 7 days.",
    },
    {
      label: "Cancellations",
      value: String(cancellationsWindow),
      description: `${stayOversTonight} in-house guest(s) stay through tonight.`,
    },
  ];

  const fbOrders = fbOrderRows;

  // One set of figures, shared with the reports: room nights, ADR, RevPAR and revenue per day in hotel time.
  const stays = reservations.map((r) => ({ ...r, created_at: r.arrival_at })) as StayRow[];
  const series = buildDaySeries({
    dates: eachDate(trendFrom, today),
    roomCount: inventoryRooms,
    outOfOrder: rooms.filter((r) => r.status === "out_of_order").length,
    stays,
    folio,
    walkIn,
    today,
    dateOf: (instant) => hotelDate(instant, timeZone),
  });
  const todayFigures = series[series.length - 1];
  const grossRevenueToday = todayFigures
    ? Math.round((todayFigures.roomRateRevenue + todayFigures.roomsAdjustments + todayFigures.fbRevenue + todayFigures.otherRevenue + todayFigures.unclassifiedRevenue) * 100) / 100
    : 0;
  const effectiveAverageRate =
    todayFigures && todayFigures.roomsSold > 0 ? Math.round(todayFigures.roomRateRevenue / todayFigures.roomsSold) : (averageRateFromPricing ?? 0);

  const occupancyRate =
    inventoryRooms > 0 ? Math.min(100, Math.round((occupiedRooms / inventoryRooms) * 100)) : 0;

  const occupancyTrend = buildOccupancyTrendFromReservations(reservations, inventoryRooms, today);

  const financialTrendViews = buildDashboardTrendViews(series, today);

  const fbDataOk = fbOutletError == null;
  const deptPlaceholders = emptyDepartmentPlaceholders(currency);

  const inventoryModel = await buildInventoryDashboardSections(supabase, tenantId, currency).catch(() => null);

  const fbSectionsByPeriod = fbDataOk
    ? Object.fromEntries(
        DASHBOARD_PERIODS.map((period) => [
          period,
          buildDashboardFbSections({
            orders: fbOrders,
            outlets: (fbOutletRows ?? []) as DashboardFbOutletRow[],
            items: (fbItemRows ?? []) as DashboardFbItemRow[],
            currency,
            kitchenOverdueMinutes: fbSettings.kitchenOverdueMinutes,
            period,
            reference: now,
            timeZone,
          }),
        ]),
      )
    : null;

  const foodAndBeverageViews: Record<DashboardPeriod, FoodAndBeverageView> = Object.fromEntries(
    DASHBOARD_PERIODS.map((period) => [
      period,
      fbSectionsByPeriod
        ? {
            items: fbSectionsByPeriod[period].foodAndBeverageItems,
            outletBreakdownItems: fbSectionsByPeriod[period].outletBreakdownItems,
          }
        : deptPlaceholders.foodAndBeverageViews[period],
    ]),
  ) as Record<DashboardPeriod, FoodAndBeverageView>;

  const kitchenViews: Record<DashboardPeriod, KitchenView> = Object.fromEntries(
    DASHBOARD_PERIODS.map((period) => [
      period,
      fbSectionsByPeriod
        ? {
            items: fbSectionsByPeriod[period].kitchenItems,
            alertItems: fbSectionsByPeriod[period].kitchenAlertItems,
          }
        : deptPlaceholders.kitchenViews[period],
    ]),
  ) as Record<DashboardPeriod, KitchenView>;

  const operationalAlerts = buildOperationalAlerts(rooms, reservations, stayNow);

  const model: DashboardAnalyticsModel = {
    financialBase: {
      grossRevenueToday,
      effectiveAverageRate: effectiveAverageRate || 0,
      occupancyRate,
    },
    financialTrendViews,
    movementItems,
    roomStatusItems,
    floorStatusItems,
    occupancyTrend,
    foodAndBeverageViews,
    kitchenViews,
    inventorySummary: inventoryModel?.inventorySummary ?? deptPlaceholders.inventorySummary,
    lowStockItems: inventoryModel?.lowStockItems ?? deptPlaceholders.lowStockItems,
    operationalAlerts,
  };

  return {
    model,
    // Live bookings only (in-house, or confirmed and not yet past departure); the rest is history.
    reservationRecordCount: reservations.filter(
      (r) =>
        (r.status === "checked_in" || r.status === "confirmed") &&
        parseTs(r.departure_at) >= Date.now(),
    ).length,
    inHouseGuestHeadcount,
  };
}
