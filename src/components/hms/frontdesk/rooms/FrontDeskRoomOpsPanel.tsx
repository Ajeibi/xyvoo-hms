"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import type { RoomsRoleCapabilities } from "@/lib/hms/rooms-rbac";
import type { FrontDeskRoomBoardItem } from "@/lib/hms/front-desk-board";
import type { RoomSuggestion } from "@/lib/hms/rooms-ai";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { useRoomsMutation } from "./useRoomsMutation";
import { AssignPanel } from "./ops/AssignPanel";
import { BlockPanel, type ListedRoomBlock } from "./ops/BlockPanel";
import { MovePanel } from "./ops/MovePanel";
import { ConnectingPanel } from "./ops/ConnectingPanel";
import { PriorityCleanPanel } from "./ops/PriorityCleanPanel";
import { UnlockKeyPanel } from "./ops/UnlockKeyPanel";
import { ManagerPinField } from "./ops/ManagerPinField";
import { ROOM_OPS_TITLES, type RoomOpsAction, type RoomOption } from "./ops/types";

export type { RoomOpsAction } from "./ops/types";

/** These three change something a guest will notice immediately (locks out or blocks a room) —
 * everything else here (move, priority-clean, connecting) already gets a review screen of its
 * own via the panel fields, so a second are-you-sure step would just be friction. */
const CONFIRM_STEP_ACTIONS = new Set<RoomOpsAction>(["block", "unlock", "key-reissue"]);

const CONFIRM_STEP_COPY: Partial<Record<RoomOpsAction, { title: string; description: string }>> = {
  block: {
    title: "Block this room?",
    description: "The room will be marked out of order and unavailable for new assignments until it's unblocked.",
  },
  unlock: {
    title: "Send a remote unlock?",
    description: "This sends an unlock signal to the room's lock right now — only do this for a guest waiting at the door.",
  },
  "key-reissue": {
    title: "Reissue the key?",
    description: "Any previously issued keys for this room will be deactivated once the new one is issued.",
  },
};

export function FrontDeskRoomOpsPanel({
  capabilities,
  selectedRoom,
  onOpenAction,
}: {
  slug: string;
  capabilities: RoomsRoleCapabilities;
  selectedRoom: FrontDeskRoomBoardItem | null;
  onRefresh: () => void;
  onOpenAction: (action: RoomOpsAction, room?: FrontDeskRoomBoardItem | null) => void;
}) {
  const actions: { key: RoomOpsAction; label: string; enabled: boolean }[] = [
    { key: "change-assignment", label: "Change assignment", enabled: capabilities.canAssignRoom },
    { key: "block", label: "Block room", enabled: capabilities.canBlockRoom },
    { key: "move", label: "Room move", enabled: capabilities.canMoveGuest },
    { key: "priority-clean", label: "Priority clean", enabled: capabilities.canPriorityClean },
    { key: "unlock", label: "Remote unlock", enabled: capabilities.canRemoteUnlock },
    { key: "key-reissue", label: "Lost key / reissue", enabled: capabilities.canKeyReissue },
    { key: "connecting", label: "Connecting rooms", enabled: capabilities.canManageConnecting },
  ];

  return (
    <section
      className={
        selectedRoom
          ? "rounded-2xl border-[3px] border-blue-600 bg-blue-50/80 p-4 shadow-md shadow-blue-200/50"
          : "rounded-2xl border border-dashed border-slate-300 bg-slate-50/80 p-4"
      }
    >
      <h2 className="text-sm font-semibold text-slate-900">Room operations</h2>
      <p className="mt-1 text-xs text-slate-600">
        {selectedRoom ? (
          <>
            Acting on{" "}
            <span className="font-bold text-blue-800">Room {selectedRoom.roomCode}</span>
            {selectedRoom.stay?.guestName || selectedRoom.reservedStay?.guestName
              ? ` · ${selectedRoom.stay?.guestName ?? selectedRoom.reservedStay?.guestName}`
              : null}
          </>
        ) : (
          "Click a room on the floor plan below first. The other buttons then open for that room."
        )}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {actions.map((a) => (
          <Button
            key={a.key}
            type="button"
            size="sm"
            variant="outline"
            disabled={!a.enabled || (!selectedRoom && a.key !== "change-assignment" && a.key !== "connecting")}
            onClick={() => onOpenAction(a.key, selectedRoom)}
          >
            {a.label}
          </Button>
        ))}
      </div>
    </section>
  );
}

export function FrontDeskRoomOpsDialog({
  slug,
  action,
  room,
  open,
  onOpenChange,
  onSuccess,
}: {
  slug: string;
  action: RoomOpsAction | null;
  room: FrontDeskRoomBoardItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}) {
  const [reason, setReason] = useState("");
  const [reservationId, setReservationId] = useState("");
  const [assignTargetRoomId, setAssignTargetRoomId] = useState("");
  const [targetRoomId, setTargetRoomId] = useState("");
  const [targetRoomSearch, setTargetRoomSearch] = useState("");
  const [priority, setPriority] = useState("urgent");
  const [blockType, setBlockType] = useState("temporary");
  const [raiseWorkOrder, setRaiseWorkOrder] = useState(true);
  const [roomBCode, setRoomBCode] = useState("");
  const [roomOptions, setRoomOptions] = useState<RoomOption[]>([]);
  const [connectingLinks, setConnectingLinks] = useState<
    { id: string; roomA?: { room_code: string }; roomB?: { room_code: string } }[]
  >([]);
  const [suggestions, setSuggestions] = useState<RoomSuggestion[]>([]);
  const [blockStart, setBlockStart] = useState("");
  const [blockEnd, setBlockEnd] = useState("");
  const [dueBy, setDueBy] = useState("");
  const [providerMessage, setProviderMessage] = useState<string | null>(null);
  const [confirmStepOpen, setConfirmStepOpen] = useState(false);
  const [activeBlocks, setActiveBlocks] = useState<ListedRoomBlock[]>([]);
  const mutation = useRoomsMutation();
  const { loading, error, requiresPin, managerPin, setManagerPin, setError, run } = mutation;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setProviderMessage(null);
    setConfirmStepOpen(false);
    setReason("");
    setBlockType("temporary");
    setBlockStart("");
    setBlockEnd("");
    if (room?.stay?.reservationId) setReservationId(room.stay.reservationId);
    if (room?.reservedStay?.reservationId) setReservationId(room.reservedStay.reservationId);
    fetch(`/api/hotel/frontdesk/rooms/connecting?slug=${encodeURIComponent(slug)}`)
      .then((r) => r.json())
      .then((d) => setConnectingLinks(d.links ?? []))
      .catch(() => setConnectingLinks([]));
    if (room) {
      fetch(`/api/hotel/frontdesk/rooms/${room.id}?slug=${encodeURIComponent(slug)}`)
        .then((r) => r.json())
        .then((d) => setActiveBlocks(d.blocks ?? []))
        .catch(() => setActiveBlocks([]));
    }
    fetch(`/api/hotel/frontdesk/rooms?slug=${encodeURIComponent(slug)}`)
      .then((r) => r.json())
      .then((data) => {
        const list: RoomOption[] = [];
        const byFloor = data.board?.roomsByFloor ?? {};
        for (const floorRooms of Object.values(byFloor) as FrontDeskRoomBoardItem[][]) {
          for (const r of floorRooms) {
            list.push({ id: r.id, roomCode: r.roomCode, displayStatus: r.displayStatus });
          }
        }
        list.sort((a, b) => a.roomCode.localeCompare(b.roomCode, undefined, { numeric: true }));
        setRoomOptions(list);
      })
      .catch(() => setRoomOptions([]));
  }, [open, slug, room?.id, room?.stay?.reservationId, room?.reservedStay?.reservationId, setError]);

  useEffect(() => {
    if (!open || !reservationId || action !== "change-assignment") return;
    fetch(
      `/api/hotel/frontdesk/rooms/suggest-assignment?slug=${encodeURIComponent(slug)}&reservationId=${reservationId}`,
    )
      .then((r) => r.json())
      .then((d) => setSuggestions(d.suggestions ?? []))
      .catch(() => setSuggestions([]));
  }, [open, slug, reservationId, action]);

  const filteredTargetRooms = useMemo(() => {
    const q = targetRoomSearch.trim().toLowerCase();
    return roomOptions.filter((r) => {
      if (room && r.id === room.id) return false;
      if (!q) return true;
      return r.roomCode.toLowerCase().includes(q);
    });
  }, [roomOptions, targetRoomSearch, room]);

  const connectingMatch = useMemo(() => {
    const code = roomBCode.trim().toLowerCase();
    if (!code) return null;
    return roomOptions.find((r) => r.roomCode.toLowerCase() === code) ?? null;
  }, [roomBCode, roomOptions]);

  const connectingHint = roomBCode.trim()
    ? connectingMatch
      ? `Will link to ${connectingMatch.roomCode}`
      : "No matching room found"
    : null;

  const blockIsLater = action === "block" && Boolean(blockStart) && new Date(blockStart) > new Date();
  const confirmText = blockIsLater
    ? `The room stays as it is until ${new Date(blockStart).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}, then goes out of order. Bookings can't be put in it for those dates.`
    : action === "block" && blockEnd
      ? "The room will be marked out of order now. When the end time comes it goes back to housekeeping to be cleaned."
      : action
        ? CONFIRM_STEP_COPY[action]?.description
        : null;

  function askOrSubmit() {
    if (!room) return setError("Choose a room on the floor plan first, then try again.");
    if (action === "move" && !room.stay) return setError("No guest is staying in this room, so there is no one to move.");
    if (action === "move" && !targetRoomId) return setError("Choose the room to move the guest to.");
    if (action === "connecting" && !connectingMatch) return setError("Enter the number of the room it connects to.");
    if (action === "block") {
      if (!reason.trim()) return setError("Say why the room is being blocked.");
      const start = blockStart ? new Date(blockStart) : new Date();
      if (blockEnd && new Date(blockEnd) <= start) return setError("The end must be after the start.");
    }
    setError(null);
    if (action && CONFIRM_STEP_ACTIONS.has(action)) setConfirmStepOpen(true);
    else void submit();
  }

  async function submit() {
    if (!room && action !== "connecting") return;
    if (action === "change-assignment") return;
    let ok = false;
    if (action === "block" && room) {
      const result = await run(
        `/api/hotel/frontdesk/rooms/${room.id}/block`,
        "POST",
        {
          slug,
          blockType,
          reason,
          startAt: blockStart ? new Date(blockStart).toISOString() : undefined,
          endAt: blockEnd ? new Date(blockEnd).toISOString() : null,
          ...(blockType === "maintenance_hold" ? { raiseWorkOrder } : {}),
        },
        { errorTitle: "Could not block room" },
      );
      ok = result.ok;
      if (ok) {
        const woNumber = result.data.workOrderNumber ? String(result.data.workOrderNumber) : null;
        const woError = result.data.workOrderError ? String(result.data.workOrderError) : null;
        if (woError) {
          // The block stands; Maintenance's dashboard lists it under rooms blocked with no work order.
          toastError("Room blocked, but no work order", woError);
        } else {
          toastSuccess("Room blocked", woNumber ? `Work order ${woNumber} sent to Maintenance.` : undefined);
        }
      }
    } else if (action === "priority-clean" && room) {
      const result = await run(
        `/api/hotel/frontdesk/rooms/${room.id}/priority-clean`,
        "POST",
        {
          slug,
          priorityLevel: priority,
          notes: reason,
          ...(dueBy ? { dueBy: new Date(dueBy).toISOString() } : {}),
        },
        { successMessage: "Priority clean scheduled", errorTitle: "Could not schedule clean" },
      );
      ok = result.ok;
    } else if (action === "unlock" && room) {
      const result = await run(
        `/api/hotel/frontdesk/rooms/${room.id}/unlock`,
        "POST",
        { slug, reason, confirm: true },
        { successMessage: "Remote unlock sent", errorTitle: "Remote unlock failed" },
      );
      if (result.data.message) setProviderMessage(String(result.data.message));
      ok = result.ok;
    } else if (action === "key-reissue" && room) {
      const result = await run(
        `/api/hotel/frontdesk/rooms/${room.id}/key-reissue`,
        "POST",
        {
          slug,
          reason,
          reservationId: room.stay?.reservationId || undefined,
        },
        { successMessage: "Key reissue requested", errorTitle: "Key reissue failed" },
      );
      if (result.data.message) setProviderMessage(String(result.data.message));
      ok = result.ok;
    } else if (action === "move" && room?.stay && targetRoomId) {
      const result = await run(
        `/api/hotel/frontdesk/rooms/${room.id}/move`,
        "POST",
        {
          slug,
          reservationId: room.stay.reservationId,
          newRoomUnitId: targetRoomId,
          reason,
        },
        { successMessage: "Guest moved to new room", errorTitle: "Room move failed" },
      );
      ok = result.ok;
    } else if (action === "connecting" && room && connectingMatch) {
      const result = await run(
        `/api/hotel/frontdesk/rooms/connecting`,
        "POST",
        {
          slug,
          roomUnitIdA: room.id,
          roomUnitIdB: connectingMatch.id,
        },
        { successMessage: "Connecting rooms linked", errorTitle: "Could not link rooms" },
      );
      ok = result.ok;
    } else {
      setError("Missing required fields.");
      return;
    }
    if (ok) {
      onSuccess();
      onOpenChange(false);
      setReason("");
      setTargetRoomId("");
      setTargetRoomSearch("");
      setRoomBCode("");
    }
  }

  async function unlinkConnecting(linkId: string) {
    const result = await run(
      `/api/hotel/frontdesk/rooms/connecting`,
      "DELETE",
      { slug, linkId },
      { successMessage: "Connecting link removed", errorTitle: "Could not remove link" },
    );
    if (result.ok) onSuccess();
  }

  async function deactivateBlock(blockId: string) {
    if (!room) return;
    const result = await run(
      `/api/hotel/frontdesk/rooms/${room.id}/block`,
      "PATCH",
      { slug, blockId, active: false },
      { successMessage: "Room block removed", errorTitle: "Could not remove block" },
    );
    if (result.ok) {
      setActiveBlocks((prev) => prev.filter((b) => b.id !== blockId));
      onSuccess();
    }
  }

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{action ? ROOM_OPS_TITLES[action] : "Operation"}</DialogTitle>
        </DialogHeader>
        {room ? (
          <p className="text-sm text-slate-600">
            Room <span className="font-semibold text-slate-900">{room.roomCode}</span>
            {room.stay ? ` · ${room.stay.guestName}` : null}
          </p>
        ) : null}
        {error && action !== "change-assignment" ? (
          <p className="text-sm text-red-600">{error}</p>
        ) : null}
        <div className="space-y-3">
          {action === "change-assignment" ? (
            <AssignPanel
              slug={slug}
              reservationId={reservationId}
              onReservationIdChange={setReservationId}
              assignTargetRoomId={assignTargetRoomId}
              onAssignTargetRoomIdChange={setAssignTargetRoomId}
              suggestions={suggestions}
              mutation={mutation}
              onAssigned={() => {
                onSuccess();
                onOpenChange(false);
              }}
            />
          ) : null}
          {action === "move" ? (
            <MovePanel
              targetRoomSearch={targetRoomSearch}
              onTargetRoomSearchChange={setTargetRoomSearch}
              targetRoomId={targetRoomId}
              onTargetRoomIdChange={setTargetRoomId}
              filteredRooms={filteredTargetRooms}
            />
          ) : null}
          {action === "connecting" ? (
            <ConnectingPanel
              roomBCode={roomBCode}
              onRoomBCodeChange={setRoomBCode}
              connectingHint={connectingHint}
              connectingLinks={connectingLinks}
              onUnlink={unlinkConnecting}
            />
          ) : null}
          {action === "priority-clean" ? (
            <PriorityCleanPanel
              priority={priority}
              onPriorityChange={setPriority}
              dueBy={dueBy}
              onDueByChange={setDueBy}
            />
          ) : null}
          {action === "unlock" ? <UnlockKeyPanel slug={slug} action="unlock" /> : null}
          {action === "key-reissue" ? <UnlockKeyPanel slug={slug} action="key-reissue" /> : null}
          {providerMessage ? (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {providerMessage}
            </p>
          ) : null}
          {action === "block" ? (
            <BlockPanel
              blockType={blockType}
              onBlockTypeChange={setBlockType}
              blockStart={blockStart}
              onBlockStartChange={setBlockStart}
              blockEnd={blockEnd}
              onBlockEndChange={setBlockEnd}
              activeBlocks={activeBlocks}
              onDeactivateBlock={deactivateBlock}
              raiseWorkOrder={raiseWorkOrder}
              onRaiseWorkOrderChange={setRaiseWorkOrder}
            />
          ) : null}
          {action !== "change-assignment" ? (
            <>
              <ManagerPinField
                requiresPin={requiresPin}
                managerPin={managerPin}
                onManagerPinChange={setManagerPin}
              />
              <Input
                placeholder="Reason / notes"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </>
          ) : null}
        </div>
        {action !== "change-assignment" ? (
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={askOrSubmit}
              disabled={loading}
            >
              {loading ? "Saving…" : "Confirm"}
            </Button>
          </DialogFooter>
        ) : (
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>

    <AlertDialog open={confirmStepOpen} onOpenChange={setConfirmStepOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{action ? CONFIRM_STEP_COPY[action]?.title ?? "Are you sure?" : "Are you sure?"}</AlertDialogTitle>
          <AlertDialogDescription>{confirmText}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              setConfirmStepOpen(false);
              void submit();
            }}
          >
            Yes, continue
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}
