"use client";

import { floorLabelPlain } from "@/lib/hms/floor-label";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ListFilter, RefreshCw, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { HmsCard, HmsField, HmsPageHeader, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { HmsSectionIntro } from "@/components/hms/hms-ui-client";
import type { RoomsWorkbenchPayload } from "@/lib/hms/rooms-workbench";
import { filterBoardRooms, type RoomsWorkbenchFilters } from "@/lib/hms/rooms-filter";
import type { RoomsRoleCapabilities } from "@/lib/hms/rooms-rbac";
import type { FrontDeskRoomBoardItem } from "@/lib/hms/front-desk-board";
import { useFrontDeskRealtime } from "@/hooks/useFrontDeskRealtime";
import { FrontDeskRoomsSummaryCards } from "./FrontDeskRoomsSummaryCards";
import { FrontDeskRoomBoardShell } from "./FrontDeskRoomBoardShell";
import { FrontDeskRoomDetailSheet } from "./FrontDeskRoomDetailSheet";
import {
  FrontDeskRoomOpsDialog,
  FrontDeskRoomOpsPanel,
  type RoomOpsAction,
} from "./FrontDeskRoomOpsPanel";
import {
  CAPABILITY_TO_OPS_ACTION,
  FrontDeskMaintenanceInsights,
} from "./FrontDeskMaintenanceInsights";
import { cn } from "@/lib/utils";
import { StaleDataNotice } from "@/components/hms/StaleDataNotice";

const ROOM_STATUS_OPTIONS = [
  { value: "available", label: "Available" },
  { value: "ready", label: "Clean and ready" },
  { value: "occupied", label: "Occupied" },
  { value: "overdueCheckout", label: "Overdue check-out" },
  { value: "reserved", label: "Reserved" },
  { value: "dirty", label: "Dirty" },
  { value: "maintenance", label: "Maintenance" },
  { value: "outOfService", label: "Out of service" },
  { value: "priorityClean", label: "Priority clean" },
];

function canMutateRooms(caps: RoomsRoleCapabilities) {
  return (
    caps.canAssignRoom ||
    caps.canMoveGuest ||
    caps.canBlockRoom ||
    caps.canPriorityClean ||
    caps.canRemoteUnlock ||
    caps.canKeyReissue ||
    caps.canManageConnecting
  );
}

export function FrontDeskRoomsClient({
  slug,
  tenantId,
  initial,
  capabilities,
  layoutTitleVariant = "frontdesk",
}: {
  slug: string;
  tenantId: string;
  initial: RoomsWorkbenchPayload;
  capabilities: RoomsRoleCapabilities;
  /** Use `topNav` when rendering under `/hms/[slug]/rooms` so the kicker matches the sidebar. */
  layoutTitleVariant?: "frontdesk" | "topNav";
}) {
  const searchParams = useSearchParams();
  const [data, setData] = useState(initial);
  const [search, setSearch] = useState("");
  // The dashboard tiles open this list already filtered, e.g. ?status=ready.
  const [statusFilter, setStatusFilter] = useState(() => {
    const wanted = searchParams.get("status") ?? "";
    return ROOM_STATUS_OPTIONS.some((o) => o.value === wanted) ? wanted : "";
  });
  const [floorFilter, setFloorFilter] = useState("");
  const [roomTypeFilter, setRoomTypeFilter] = useState("");
  const [vipOnly, setVipOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  // Set when a refresh fails: when the board on screen was last loaded successfully.
  const [lastGoodAt, setLastGoodAt] = useState(() => new Date());
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [selectedRoom, setSelectedRoom] = useState<FrontDeskRoomBoardItem | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [opsAction, setOpsAction] = useState<RoomOpsAction | null>(null);
  const [opsOpen, setOpsOpen] = useState(false);

  const roomTypes = useMemo(() => {
    // The filter shows each type's name ("Super Standard Room"), not its code ("super-standard").
    const names = new Map<string, string>();
    for (const rooms of Object.values(data.board.roomsByFloor)) {
      for (const r of rooms) if (!names.has(r.roomTypeCode)) names.set(r.roomTypeCode, r.roomTypeName || r.roomTypeCode);
    }
    return [...names].map(([code, name]) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [data.board.roomsByFloor]);

  const asked = useRef(0);
  /** Quietly = for a change made elsewhere: the board is swapped without the loading state. */
  const load = useCallback(async (quietly: boolean) => {
    const mine = ++asked.current;
    if (!quietly) setLoading(true);
    try {
      const res = await fetch(`/api/hotel/frontdesk/rooms?slug=${encodeURIComponent(slug)}`);
      const json = await res.json().catch(() => null);
      if (mine !== asked.current) return;
      if (res.ok && json && !json.error) {
        setData(json);
        setLastGoodAt(new Date());
        setRefreshFailed(false);
      } else {
        setRefreshFailed(true);
      }
    } catch {
      if (mine === asked.current) setRefreshFailed(true);
    } finally {
      if (mine === asked.current) setLoading(false);
    }
  }, [slug]);
  const refresh = useCallback(() => load(false), [load]);

  // `data` always holds every room; filters only change what is shown, so they are instant.
  const shownBoard = useMemo(() => {
    const filters: RoomsWorkbenchFilters = {};
    if (search.trim()) filters.q = search;
    if (floorFilter) filters.floor = Number(floorFilter);
    if (roomTypeFilter) filters.roomType = roomTypeFilter;
    if (vipOnly) filters.vipOnly = true;
    if (statusFilter === "occupied") filters.occupied = true;
    else if (statusFilter === "priorityClean") filters.priorityCleanOnly = true;
    else if (statusFilter === "ready") filters.readyOnly = true;
    else if (statusFilter) filters.displayStatus = statusFilter;
    return Object.keys(filters).length ? filterBoardRooms(data.board, filters, data.roomTypes ?? []) : data.board;
  }, [data, search, statusFilter, floorFilter, roomTypeFilter, vipOnly]);

  // The page may open from a saved copy, so load the latest board once.
  useEffect(() => {
    const t = setTimeout(refresh, 300);
    return () => clearTimeout(t);
  }, [refresh]);

  useFrontDeskRealtime(tenantId, true, () => void load(true), { routerRefresh: false, debounceMs: 800 });

  const allRooms = useMemo(
    () => Object.values(data.board.roomsByFloor).flat(),
    [data.board.roomsByFloor],
  );

  useEffect(() => {
    const actionKey = searchParams.get("action");
    const roomId = searchParams.get("roomId");
    if (roomId && !selectedRoom) {
      const found = allRooms.find((r) => r.id === roomId);
      if (found) setSelectedRoom(found);
    }
    if (actionKey && CAPABILITY_TO_OPS_ACTION[actionKey]) {
      setOpsAction(CAPABILITY_TO_OPS_ACTION[actionKey]);
      setOpsOpen(true);
    }
  }, [searchParams, allRooms, selectedRoom]);

  function selectRoom(room: FrontDeskRoomBoardItem) {
    setSelectedRoom(room);
    setSheetOpen(true);
  }

  function selectRoomById(roomUnitId: string) {
    const found = allRooms.find((r) => r.id === roomUnitId);
    if (found) selectRoom(found);
  }

  function clearSelection() {
    setSelectedRoom(null);
    setSheetOpen(false);
  }

  function openOp(action: RoomOpsAction, room?: FrontDeskRoomBoardItem | null) {
    if (room) setSelectedRoom(room);
    setOpsAction(action);
    setOpsOpen(true);
  }

  const showOps = canMutateRooms(capabilities);
  const eyebrow = layoutTitleVariant === "topNav" ? "Rooms" : "Front desk";

  return (
    <div className="mx-auto w-full max-w-375 space-y-6 px-3 py-3 sm:px-6 sm:py-8 lg:px-8">
      <HmsPageHeader
        eyebrow={eyebrow}
        meaning="rooms"
        title="Rooms"
        description={
          layoutTitleVariant === "topNav"
            ? "See which rooms are free, taken or being cleaned, and look after them. Room types and prices are set in Settings."
            : "See which rooms are free, taken or being cleaned, and look after them."
        }
        actions={
          <button type="button" className={hmsButton.secondary} onClick={refresh} disabled={loading}>
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden />
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        }
      />

      <HmsSectionIntro
        id="frontdesk-rooms"
        meaning="rooms"
        art="box"
        title="What you can do here"
        points={[
          "Tap a figure to show only those rooms, such as the ones that need cleaning.",
          "Select a room on the floor plan to see who is in it and what it needs.",
          "Move a guest, block a room for repairs or ask for a priority clean.",
        ]}
      />

      {refreshFailed ? (
        <StaleDataNotice what="the rooms" since={lastGoodAt} onRetry={refresh} retrying={loading} />
      ) : null}

      <FrontDeskRoomsSummaryCards
        summary={data.summary}
        activeFilter={statusFilter}
        onFilter={setStatusFilter}
      />

      <FrontDeskMaintenanceInsights slug={slug} onSelectRoom={selectRoomById} />

      <HmsCard id="rooms-filters" icon={ListFilter} meaning="rooms" title="Find a room">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="sm:col-span-2">
            <label htmlFor="rooms-search" className="mb-1 block text-sm font-medium text-slate-800">
              Search
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-500" aria-hidden />
              <Input
                id="rooms-search"
                type="search"
                className="h-11 rounded-xl border-slate-300 pl-10"
                placeholder="Room number, guest name, phone or room type"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>
          <HmsField id="rooms-floor" label="Floor">
            <select
              id="rooms-floor"
              className={cn(hmsInput, "cursor-pointer")}
              value={floorFilter}
              onChange={(e) => setFloorFilter(e.target.value)}
            >
              <option value="">All floors</option>
              {data.board.floors.map((f) => (
                <option key={f} value={String(f)}>
                  {floorLabelPlain(f)}
                </option>
              ))}
            </select>
          </HmsField>
          <HmsField id="rooms-type" label="Room type">
            <select
              id="rooms-type"
              className={cn(hmsInput, "cursor-pointer")}
              value={roomTypeFilter}
              onChange={(e) => setRoomTypeFilter(e.target.value)}
            >
              <option value="">All types</option>
              {roomTypes.map((t) => (
                <option key={t.code} value={t.code}>
                  {t.name}
                </option>
              ))}
            </select>
          </HmsField>
          <HmsField id="rooms-status" label="Status">
            <select
              id="rooms-status"
              className={cn(hmsInput, "cursor-pointer")}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">All statuses</option>
              {ROOM_STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </HmsField>
          <div className="flex items-end">
            <label className="flex h-11 w-full cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm text-slate-800 focus-within:ring-2 focus-within:ring-blue-500">
              <input
                type="checkbox"
                checked={vipOnly}
                onChange={(e) => setVipOnly(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              VIP guests only
            </label>
          </div>
        </div>
      </HmsCard>

      <div aria-busy={loading}>
        {data.board.floors.length > 0 && shownBoard.floors.length === 0 ? (
          <p role="status" className="rounded-xl bg-slate-100 px-4 py-3 text-sm text-slate-700">
            No rooms match. Try another search or clear a filter.
          </p>
        ) : null}
        <FrontDeskRoomBoardShell
          slug={slug}
          data={shownBoard}
          mode="rooms"
          selectedRoom={selectedRoom}
          onClearSelection={clearSelection}
          onViewSelectedDetails={() => selectedRoom && setSheetOpen(true)}
          beforeFloorPlan={
            showOps ? (
              <FrontDeskRoomOpsPanel
                slug={slug}
                capabilities={capabilities}
                selectedRoom={selectedRoom}
                onRefresh={refresh}
                onOpenAction={openOp}
              />
            ) : (
              <p className="rounded-xl bg-slate-100 px-4 py-3 text-sm text-slate-700">
                You can look at the rooms here. Ask a manager if you need to move guests or block rooms.
              </p>
            )
          }
          onSelectRoom={selectRoom}
          onRoomAction={(action, r) => openOp(action, r)}
          showCalendar={false}
          showAgenda={false}
        />
      </div>

      <FrontDeskRoomDetailSheet
        slug={slug}
        room={selectedRoom}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        capabilities={capabilities}
        currency={data.currency}
        onOpenOp={(action) => {
          setSheetOpen(false);
          openOp(action, selectedRoom);
        }}
      />

      <FrontDeskRoomOpsDialog
        slug={slug}
        action={opsAction}
        room={selectedRoom}
        open={opsOpen}
        onOpenChange={setOpsOpen}
        onSuccess={refresh}
      />
    </div>
  );
}
