"use client";

import { useEffect, useMemo, useState } from "react";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { assignRoomApi } from "@/components/hms/frontdesk/arrivals/FrontDeskAssignRoomPicker";
import type { ArrivalDetailPayload, ArrivalWorkbenchRow } from "@/lib/hms/arrivals-workbench";
import type { ArrivalsRoleCapabilities } from "@/lib/hms/arrivals-rbac";
import type { CheckInStaffOption } from "@/lib/hms/check-in-staff-options";
import { useHmsMutate } from "@/components/hms/pwa/offline/useHmsMutate";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { CHECKIN_FIELDS, missingMessage, type CheckInField } from "@/lib/hms/checkin-rules-shared";
import { RC_CHECK_IN_MAX_AGE_HOURS, RC_STAY_KINDS, arrivalOverlay } from "@/lib/hms/pwa/offline/reception-actions";
import type { CheckInPaymentExtra, CheckInPaymentRefusal } from "@/components/hms/frontdesk/CheckInPaymentDialog";

export type CheckInStep = "verify" | "payment" | "room" | "confirm" | "done";

/** Guest details the hotel's check-in rules ask for that the booking did not have, typed in at the desk. */
export type MissingGuestDetails = {
  phone?: string;
  email?: string;
  address?: string;
  nationality?: string;
  idType?: "passport" | "national_id" | "drivers_license";
  idNumber?: string;
  idExpiryDate?: string;
};

/** Which of the missing fields the desk has not filled in yet. */
export function stillMissing(missing: CheckInField[], d: MissingGuestDetails): CheckInField[] {
  return missing.filter((f) => {
    if (f === "idExpiry") return (d.idType ?? "passport") !== "national_id" && !d.idExpiryDate?.trim();
    if (f === "phone") return (d.phone ?? "").replace(/\D/g, "").length < 5;
    if (f === "email") return !(d.email ?? "").includes("@");
    if (f === "idPhoto") return false;
    const v = d[f as "address" | "nationality" | "idNumber"];
    return !v?.trim();
  });
}

/** Only these three fields are ever read — kept minimal so any reservation list (Arrivals, the
 * full Reservations list) can drive a check-in without needing the full workbench row shape. */
export type CheckInRow = Pick<ArrivalWorkbenchRow, "id" | "confirmationCode" | "guestName">;

/**
 * Shared state/logic behind "complete check-in for an existing reservation" — same steps
 * (verify → payment → room → confirm) and same API calls whether presented as a quick popup
 * (Arrivals) or a dedicated full page (Reservations list).
 */
export function useReservationCheckIn({
  slug,
  row,
  active,
  capabilities,
  checkInStaffOptions,
  defaultCheckedInByUserId,
  onSuccess,
}: {
  slug: string;
  row: CheckInRow | null;
  /** True once this flow should load/reset — a dialog's `open`, or always-true for a page. */
  active: boolean;
  capabilities: ArrivalsRoleCapabilities;
  checkInStaffOptions: CheckInStaffOption[];
  defaultCheckedInByUserId: string | null;
  onSuccess: () => void;
}) {
  const mutate = useHmsMutate(slug);
  const online = useOffline().state.online;
  const [step, setStep] = useState<CheckInStep>("verify");
  const [detail, setDetail] = useState<ArrivalDetailPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [roomUnitId, setRoomUnitId] = useState("");
  const [floorFilter, setFloorFilter] = useState("");
  const [guestRemarks, setGuestRemarks] = useState("");
  const [managerPin, setManagerPin] = useState("");
  const [checkedInByUserId, setCheckedInByUserId] = useState("");
  /** The room-service PIN and "My stay" link made at check-in; shown once on the done step. */
  const [doneQueued, setDoneQueued] = useState(false);
  const [roomOrder, setRoomOrder] = useState<{ pin: string; linkToken: string | null } | null>(null);
  /** Fields the hotel's rules need before check-in that the booking lacks, and what the desk typed for them. */
  const [missingFields, setMissingFields] = useState<CheckInField[]>([]);
  const [guestDetails, setGuestDetails] = useState<MissingGuestDetails>({});
  /** Payment before check-in (CP-5): open while the desk takes what is due or gets it approved. */
  const [paymentRefusal, setPaymentRefusal] = useState<CheckInPaymentRefusal | null>(null);

  const rowId = row?.id ?? null;
  const staffKey = checkInStaffOptions.map((o) => o.userId).join(",");
  useEffect(() => {
    if (!active || !row) return;
    setStep("verify");
    setDoneQueued(false);
    setRoomOrder(null);
    setError(null);
    setManagerPin("");
    setMissingFields([]);
    setGuestDetails({});
    setPaymentRefusal(null);
    const staffDefault =
      defaultCheckedInByUserId && checkInStaffOptions.some((o) => o.userId === defaultCheckedInByUserId)
        ? defaultCheckedInByUserId
        : checkInStaffOptions.length === 1
          ? checkInStaffOptions[0]!.userId
          : "";
    setCheckedInByUserId(staffDefault);
    setFloorFilter("");
    setLoading(true);
    fetch(`/api/hotel/frontdesk/arrivals/${row.id}?slug=${encodeURIComponent(slug)}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.error) throw new Error(d.error);
        setDetail(d);
        setRoomUnitId(d.reservation.roomUnitId ?? "");
        setGuestRemarks(d.reservation.guestRemarks ?? "");
        setMissingFields(Array.isArray(d.checkIn?.missing) ? d.checkIn.missing : []);
        const idType = d.checkIn?.idType;
        if (idType === "passport" || idType === "national_id" || idType === "drivers_license") setGuestDetails({ idType });
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load"))
      .finally(() => setLoading(false));
    // Reset only when another booking is opened: the arrivals list refreshes on its own and
    // hands over fresh row objects, which must not throw the desk back to step 1.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, rowId, slug, staffKey, defaultCheckedInByUserId]);

  const settlementLabel = useMemo(() => {
    const m = detail?.reservation.settlementMethod;
    if (m === "direct_bill") return "Direct bill";
    if (m === "card") return "Card";
    if (m === "pos") return "POS terminal";
    if (m === "partial_credit") return "Partial credit";
    if (m === "split") return "Split";
    return "Cash";
  }, [detail]);

  async function assignRoomIfNeeded() {
    if (!row || !roomUnitId || roomUnitId === detail?.reservation.roomUnitId) return true;
    // Offline the check-in itself carries the room (and the server re-checks it when it syncs).
    if (!online) return true;
    const result = await assignRoomApi({
      slug,
      reservationId: row.id,
      roomUnitId,
      managerPin: managerPin || undefined,
    });
    if (!result.ok) {
      setError(result.error ?? "Room assignment failed");
      if (result.requiresPin) setStep("room");
      return false;
    }
    return true;
  }

  /** Moves past the first step only once the details the hotel's rules need are filled in. */
  function detailsReady(): boolean {
    const left = stillMissing(missingFields, guestDetails);
    if (left.length) {
      setError(missingMessage(left));
      setStep("verify");
      return false;
    }
    setError(null);
    return true;
  }

  async function completeCheckIn(payment?: CheckInPaymentExtra) {
    if (!row || !capabilities.canCheckIn) return;
    if (!detailsReady()) return;
    // What the hotel asks for before check-in is asked for here, before the check-in is sent.
    const due = detail?.checkIn?.due;
    if (!payment && due && due.short > 0) {
      setPaymentRefusal({ error: "", due, requiresApproval: true, reasonRequired: due.reasonRequired });
      return;
    }
    if (!checkInStaffOptions.length) {
      setError("No hotel staff found. Add team members under Settings before check-in.");
      return;
    }
    if (!checkedInByUserId.trim() || !checkInStaffOptions.some((o) => o.userId === checkedInByUserId)) {
      setError("Select the staff member who checked this guest in.");
      return;
    }
    setLoading(true);
    setError(null);
    const assigned = await assignRoomIfNeeded();
    if (!assigned) {
      setLoading(false);
      return;
    }
    const roomCode = detail?.assignableRooms.find((r) => r.id === roomUnitId)?.roomCode;
    const r = await mutate({
      endpoint: `/api/hotel/frontdesk/arrivals/${row.id}/check-in`,
      kind: RC_STAY_KINDS.checkIn,
      label: `Check in ${row.guestName}${roomCode ? ` to room ${roomCode}` : ""} (${row.confirmationCode})`,
      recordKey: `rc-stay:${row.id}`,
      maxAgeHours: RC_CHECK_IN_MAX_AGE_HOURS,
      overlay: arrivalOverlay(row.id, {
        status: "checked_in",
        ...(roomUnitId ? { roomUnitId, roomCode: roomCode ?? null } : {}),
      }),
      payload: {
        checkedInByUserId: checkedInByUserId.trim(),
        roomUnitId: roomUnitId || undefined,
        guestRemarks,
        managerPin: managerPin || undefined,
        ...(missingFields.length ? { guestDetails: sentDetails(missingFields, guestDetails) } : {}),
        ...(payment ?? {}),
      },
    });
    setLoading(false);
    if (r.kind === "refused" && (r.code === "payment_due" || r.code === "awaiting_confirmation")) {
      const body = (r.data ?? {}) as Partial<CheckInPaymentRefusal>;
      if (body.due) {
        setPaymentRefusal({
          error: r.message || "",
          due: body.due,
          requiresApproval: body.requiresApproval ?? true,
          reasonRequired: body.reasonRequired ?? true,
          ...(body.confirmation ? { confirmation: body.confirmation } : {}),
        });
        return;
      }
    }
    setPaymentRefusal(null);
    if (r.kind === "refused") {
      const msg = r.message || "Check-in failed";
      setError(msg);
      toastError("Check-in failed", msg);
      if (r.status === 403) setStep("room");
      if (r.code === "missing_details") {
        // Rules changed since the booking was opened: ask for what the server says is missing.
        const fromServer = r.data?.missing ?? (r as { missing?: unknown }).missing;
        if (Array.isArray(fromServer)) setMissingFields(fromServer.filter((f): f is CheckInField => (CHECKIN_FIELDS as readonly string[]).includes(f)));
        setStep("verify");
      }
      return;
    }
    if (r.kind === "queued") {
      toastSuccess("Check-in kept on this device", `${row.confirmationCode} is checked in when the connection is back. Not synced yet.`);
      setRoomOrder(null);
      setDoneQueued(true);
      setStep("done");
      onSuccess();
      return;
    }
    const data = r.data;
    if (r.outcome === "needs_attention") {
      // The server parked it in Needs attention: the guest is not checked in.
      const msg = r.message || "This check-in needs a look in Needs attention.";
      setError(msg);
      toastError("Check-in needs a look", msg);
      onSuccess();
      return;
    }
    toastSuccess("Guest checked in", row.confirmationCode);
    setRoomOrder(typeof data.roomOrderPin === "string" ? { pin: data.roomOrderPin, linkToken: typeof data.roomOrderLinkToken === "string" ? data.roomOrderLinkToken : null } : null);
    setStep("done");
    onSuccess();
  }

  return {
    step,
    setStep,
    detail,
    loading,
    error,
    roomUnitId,
    setRoomUnitId,
    floorFilter,
    setFloorFilter,
    guestRemarks,
    setGuestRemarks,
    managerPin,
    setManagerPin,
    checkedInByUserId,
    settlementLabel,
    completeCheckIn,
    roomOrder,
    doneQueued,
    missingFields,
    guestDetails,
    setGuestDetails,
    detailsReady,
    paymentRefusal,
    cancelPayment: () => setPaymentRefusal(null),
  };
}

/** Only the fields that were missing go to the server, trimmed. */
function sentDetails(missing: CheckInField[], d: MissingGuestDetails): MissingGuestDetails {
  const out: MissingGuestDetails = {};
  if (missing.includes("phone") && d.phone) out.phone = d.phone.trim();
  if (missing.includes("email") && d.email) out.email = d.email.trim();
  if (missing.includes("address") && d.address) out.address = d.address.trim();
  if (missing.includes("nationality") && d.nationality) out.nationality = d.nationality.trim().toUpperCase();
  if (missing.includes("idNumber") || missing.includes("idExpiry")) {
    if (d.idType) out.idType = d.idType;
    if (d.idNumber) out.idNumber = d.idNumber.trim();
    if (d.idExpiryDate && d.idType !== "national_id") out.idExpiryDate = d.idExpiryDate;
  }
  return out;
}
