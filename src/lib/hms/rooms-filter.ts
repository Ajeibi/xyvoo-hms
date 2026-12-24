import type { FrontDeskBoardData, FrontDeskRoomBoardItem, FrontDeskStayInfo } from "@/lib/hms/front-desk-board";
import type { HotelRoomTypeSetup } from "@/lib/hms/room-pricing";

/*
 * Room filters with no server code in them, so the Rooms page can filter the board it
 * already holds instead of asking the server to build the whole board again.
 */

/** Unit statuses that mean the room is ready for a guest. */
export const READY_UNIT_STATUSES = ["vacant_clean", "inspected", "ready_for_occupancy"];

export type RoomTypeSearchName = Pick<HotelRoomTypeSetup, "id" | "name" | "shortLabel">;

export type RoomsWorkbenchFilters = {
  q?: string;
  floor?: number;
  roomType?: string;
  displayStatus?: string;
  vipOnly?: boolean;
  priorityCleanOnly?: boolean;
  /** Composite: inHouse + overdueCheckout */
  occupied?: boolean;
  /** Rooms whose unit status is clean, inspected or ready: the front desk "Rooms ready" figure. */
  readyOnly?: boolean;
};

export function allRooms(board: FrontDeskBoardData): FrontDeskRoomBoardItem[] {
  return Object.values(board.roomsByFloor).flat();
}

/** Fewest digits typed before the search also looks at phone numbers (so a room number like "204" does not match every phone). */
const PHONE_SEARCH_MIN_DIGITS = 5;

function digitsOnly(value: string | null | undefined) {
  return (value ?? "").replace(/\D/g, "");
}

/** True when the typed digits appear in the stay's guest phone or WhatsApp numbers (formatting ignored; a leading 0 also matches +234 style numbers). */
function stayPhoneMatches(stay: FrontDeskStayInfo | null, queryDigits: string) {
  if (!stay || queryDigits.length < PHONE_SEARCH_MIN_DIGITS) return false;
  const tail = queryDigits.startsWith("0") ? queryDigits.slice(1) : null;
  const guests = stay.partyGuests.length ? stay.partyGuests : stay.guest ? [stay.guest] : [];
  return guests.some((g) =>
    [g.phone, g.whatsapp].some((raw) => {
      const d = digitsOnly(raw);
      return d.length > 0 && (d.includes(queryDigits) || (tail !== null && tail.length >= PHONE_SEARCH_MIN_DIGITS - 1 && d.includes(tail)));
    }),
  );
}

/** A room marked high, urgent or VIP that still has to be cleaned. The tile and its filter both use this. */
export function needsPriorityClean(room: Pick<FrontDeskRoomBoardItem, "unitStatus" | "housekeeping">): boolean {
  if (room.unitStatus !== "dirty" && room.unitStatus !== "cleaning_in_progress") return false;
  const p = room.housekeeping?.priorityLevel;
  return p === "high" || p === "urgent" || p === "vip";
}

export function filterBoardRooms(
  board: FrontDeskBoardData,
  filters?: RoomsWorkbenchFilters,
  roomTypes: RoomTypeSearchName[] = [],
): FrontDeskBoardData {
  if (!filters) return board;
  let rooms = allRooms(board);

  if (filters.floor != null) {
    rooms = rooms.filter((r) => r.floor === filters.floor);
  }
  if (filters.roomType) {
    rooms = rooms.filter((r) => r.roomTypeCode === filters.roomType);
  }
  if (filters.occupied) {
    rooms = rooms.filter(
      (r) => r.displayStatus === "inHouse" || r.displayStatus === "overdueCheckout",
    );
  } else if (filters.displayStatus) {
    rooms = rooms.filter((r) => r.displayStatus === filters.displayStatus);
  }
  if (filters.readyOnly) {
    rooms = rooms.filter((r) => READY_UNIT_STATUSES.includes(r.unitStatus));
  }
  if (filters.priorityCleanOnly) {
    rooms = rooms.filter(needsPriorityClean);
  }
  if (filters.vipOnly) {
    rooms = rooms.filter((r) => r.stay?.isVip || r.reservedStay?.isVip);
  }
  if (filters.q?.trim()) {
    const q = filters.q.trim().toLowerCase();
    const qDigits = digitsOnly(q);
    // Type codes are internal ids, so the search looks at the name staff know the type by.
    const matchingTypes = new Set(
      roomTypes.filter((t) => t.name.toLowerCase().includes(q) || t.shortLabel?.trim().toLowerCase() === q).map((t) => t.id),
    );
    rooms = rooms.filter((r) => {
      if (stayPhoneMatches(r.stay, qDigits) || stayPhoneMatches(r.reservedStay, qDigits)) return true;
      if (r.roomCode.toLowerCase().includes(q)) return true;
      if (r.stay?.guestName.toLowerCase().includes(q)) return true;
      if (r.reservedStay?.guestName.toLowerCase().includes(q)) return true;
      if (matchingTypes.has(r.roomTypeCode)) return true;
      return false;
    });
  }

  const roomsByFloor: Record<number, FrontDeskRoomBoardItem[]> = {};
  for (const room of rooms) {
    if (!roomsByFloor[room.floor]) roomsByFloor[room.floor] = [];
    roomsByFloor[room.floor].push(room);
  }
  for (const floor of Object.keys(roomsByFloor)) {
    roomsByFloor[Number(floor)].sort((a, b) => a.roomCode.localeCompare(b.roomCode));
  }

  return {
    ...board,
    floors: [...new Set(rooms.map((r) => r.floor))].sort((a, b) => a - b),
    roomsByFloor,
  };
}
