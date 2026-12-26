"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useHotelTimeZone } from "@/components/hms/HotelTimeZone";
import Link from "next/link";
import {
  Accessibility,
  BedDouble,
  CalendarClock,
  CalendarRange,
  CircleUser,
  ClipboardList,
  CreditCard,
  ExternalLink,
  FileText,
  Gift,
  History,
  IdCard,
  KeyRound,
  Loader2,
  MessageSquare,
  Smartphone,
  Sparkles,
  StickyNote,
} from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { countryName } from "@/lib/store/countries";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import type { ArrivalDetailPayload } from "@/lib/hms/arrivals-workbench";
import type { ArrivalsRoleCapabilities } from "@/lib/hms/arrivals-rbac";
import {
  PAYMENT_DOT_CLASS,
  PAYMENT_STATUS_LABEL,
} from "@/components/hms/frontdesk/board/payment-styles";
import { billBalance, billStatusLabel } from "@/lib/hms/bill-balance";
import { formatPricingAmount } from "@/lib/hms/room-pricing";
import { READINESS_LABEL } from "./FrontDeskAssignRoomPicker";
import { ArrivalIdPhoto } from "./ArrivalIdPhoto";
import { ArrivalAccessibility } from "./ArrivalAccessibility";
import { ArrivalOnlineCheckIn } from "./ArrivalOnlineCheckIn";
import { ArrivalRegistrationCard } from "./ArrivalRegistrationCard";
import { ArrivalUpsells } from "./ArrivalUpsells";
import { ArrivalKeys } from "./ArrivalKeys";
import { ArrivalMessages } from "./ArrivalMessages";
import { ArrivalStayChange } from "./ArrivalStayChange";
import { ArrivalWelcomeNote } from "./ArrivalWelcomeNote";
import { cn } from "@/lib/utils";
import { HmsAlert, HmsField, HmsIconBadge, HmsPill, hmsInput } from "@/components/hms/hms-ui";
import type { HmsMeaning } from "@/components/hms/meaning";

type GuestRequest = {
  id: string;
  requestType: string;
  department: string;
  status: string;
  notes: string | null;
  confirmedAt?: string | null;
  createdAt: string;
};

const STATUS_STYLES: Record<string, string> = {
  confirmed: "bg-blue-50 text-blue-800 ring-blue-200/80",
  checked_in: "bg-emerald-50 text-emerald-800 ring-emerald-200/80",
  checked_out: "bg-slate-100 text-slate-700 ring-slate-200/80",
  no_show: "bg-amber-50 text-amber-900 ring-amber-200/80",
  cancelled: "bg-red-50 text-red-800 ring-red-200/80",
};

function StatusPill({ status }: { status: string }) {
  const label = status.replace(/_/g, " ");
  return (
    <span
      className={cn(
        "inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ring-1 ring-inset",
        STATUS_STYLES[status] ?? "bg-slate-100 text-slate-700 ring-slate-200/80",
      )}
    >
      {label}
    </span>
  );
}

function DetailField({
  label,
  value,
  className,
}: {
  label: string;
  value: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-sm text-slate-600">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium text-slate-900">{value || "—"}</dd>
    </div>
  );
}

function SectionCard({
  icon,
  meaning = "neutral",
  title,
  children,
  action,
}: {
  icon: React.ComponentType<{ className?: string }>;
  meaning?: HmsMeaning;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Card className="rounded-2xl shadow-sm ring-slate-200/80">
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-3">
          <HmsIconBadge icon={icon} meaning={meaning} />
          <CardTitle className="font-heading text-base font-semibold text-slate-900">{title}</CardTitle>
        </div>
        {action}
      </CardHeader>
      <CardContent className="pt-4">{children}</CardContent>
    </Card>
  );
}

const TEXTAREA = cn(hmsInput, "min-h-18");

function DetailSkeleton() {
  return (
    <div className="space-y-4 p-6">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-4 w-64" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-40 rounded-xl" />
      </div>
      <Skeleton className="h-32 rounded-xl" />
      <Skeleton className="h-48 rounded-xl" />
    </div>
  );
}

export function FrontDeskArrivalDetailSheet({
  slug,
  reservationId,
  open,
  onOpenChange,
  onCheckIn,
  onAssignRoom,
  onRefresh,
  capabilities,
  currency,
}: {
  slug: string;
  reservationId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCheckIn: () => void;
  onAssignRoom: () => void;
  onRefresh: () => void;
  capabilities: ArrivalsRoleCapabilities;
  currency: string;
}) {
  const timeZone = useHotelTimeZone();
  const [detail, setDetail] = useState<ArrivalDetailPayload | null>(null);
  const [requests, setRequests] = useState<GuestRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [guestRemarks, setGuestRemarks] = useState("");
  const [roomPreferences, setRoomPreferences] = useState("");
  const [vipNotes, setVipNotes] = useState("");
  const [newRequestType, setNewRequestType] = useState("");
  const [requestDepartment, setRequestDepartment] = useState("front_desk");
  const [requestError, setRequestError] = useState<string | null>(null);
  const [penaltyAmount, setPenaltyAmount] = useState("");

  const load = useCallback(async () => {
    if (!reservationId) return;
    setLoading(true);
    try {
      const [detailRes, reqRes] = await Promise.all([
        fetch(`/api/hotel/frontdesk/arrivals/${reservationId}?slug=${encodeURIComponent(slug)}`),
        fetch(
          `/api/hotel/frontdesk/arrivals/${reservationId}/requests?slug=${encodeURIComponent(slug)}`,
        ),
      ]);
      const d = await detailRes.json();
      if (d.error) throw new Error(d.error);
      setDetail(d);
      setGuestRemarks(d.reservation.guestRemarks ?? "");
      setRoomPreferences(d.reservation.roomPreferencesText ?? "");
      setVipNotes(d.reservation.vipNotes ?? "");
      const r = await reqRes.json();
      setRequests(r.requests ?? []);
    } catch {
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [reservationId, slug]);

  useEffect(() => {
    if (open && reservationId) load();
  }, [open, reservationId, load]);

  async function saveNotes() {
    if (!reservationId || !capabilities.canEditNotes) return;
    setSaving(true);
    const res = await fetch(`/api/hotel/frontdesk/arrivals/${reservationId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, guestRemarks, roomPreferencesText: roomPreferences, vipNotes }),
    });
    const data = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) {
      toastError("Could not save notes", data.error ?? "Try again.");
      return;
    }
    toastSuccess("Arrival notes saved");
    onRefresh();
    load();
  }

  async function addRequest() {
    if (!reservationId || !newRequestType.trim() || !capabilities.canManageRequests) return;
    setRequestError(null);
    const res = await fetch(`/api/hotel/frontdesk/arrivals/${reservationId}/requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug,
        requestType: newRequestType.trim(),
        department: requestDepartment,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      const msg = json.error ?? "Could not add request.";
      setRequestError(msg);
      toastError("Could not add request", msg);
      return;
    }
    toastSuccess("Request added");
    setNewRequestType("");
    load();
  }

  async function confirmRequest(requestId: string) {
    if (!reservationId) return;
    const res = await fetch(`/api/hotel/frontdesk/arrivals/${reservationId}/requests`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, requestId, confirmed: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toastError("Could not confirm request", data.error ?? "Try again.");
      return;
    }
    toastSuccess("Confirmed with guest");
    load();
  }

  async function fulfillRequest(requestId: string) {
    if (!reservationId) return;
    const res = await fetch(`/api/hotel/frontdesk/arrivals/${reservationId}/requests`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, requestId, status: "completed" }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toastError("Could not complete request", data.error ?? "Try again.");
      return;
    }
    toastSuccess("Request completed");
    load();
  }

  async function markNoShow() {
    if (!reservationId || !capabilities.canMarkNoShow) return;
    const amount = penaltyAmount ? Number.parseFloat(penaltyAmount) : undefined;
    const res = await fetch(`/api/hotel/frontdesk/arrivals/${reservationId}/no-show`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, penaltyAmount: amount, releaseRoom: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toastError("Could not mark no-show", data.error ?? "Try again.");
      return;
    }
    toastSuccess("Marked as no-show");
    onRefresh();
    onOpenChange(false);
  }

  async function reopenNoShow() {
    if (!reservationId) return;
    const res = await fetch(`/api/hotel/frontdesk/arrivals/${reservationId}/no-show`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, action: "reopen" }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toastError("Could not reopen arrival", data.error ?? "Try again.");
      return;
    }
    toastSuccess("Arrival reopened");
    onRefresh();
    load();
  }

  const r = detail?.reservation;
  const g = detail?.guest;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className={cn(
          "flex h-full w-full flex-col gap-0 overflow-hidden border-l border-slate-200 bg-slate-50/40 p-0",
          "data-[side=right]:w-[min(720px,94vw)] data-[side=right]:max-w-none data-[side=right]:sm:max-w-none",
        )}
      >
        <SheetHeader className="shrink-0 space-y-0 border-b border-slate-200 bg-white px-6 py-5 pr-14">
          {loading && !detail ? (
            <>
              <Skeleton className="h-7 w-40" />
              <Skeleton className="mt-2 h-4 w-56" />
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <SheetTitle className="font-mono text-lg font-bold tracking-tight text-slate-900">
                  {r?.confirmationCode ?? "Arrival"}
                </SheetTitle>
                {r ? <StatusPill status={r.status} /> : null}
                {r?.isVip ? <HmsPill tone="amber">VIP</HmsPill> : null}
              </div>
              <SheetDescription className="mt-1 text-base font-medium text-slate-700">
                {g?.displayName ?? "Guest details"}
              </SheetDescription>
              {r ? (
                <p className="mt-2 text-sm text-slate-600">
                  {r.bookingSourceLabel} · Folio {r.folioNumber}
                </p>
              ) : null}
            </>
          )}
        </SheetHeader>

        <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto">
          {loading && !detail ? <DetailSkeleton /> : null}

          {!loading && !detail && reservationId ? (
            <p role="alert" className="m-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              We couldn&apos;t load this booking. Close this panel and open it again.
            </p>
          ) : null}

          {detail && r ? (
            <div className="space-y-4 p-6">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <SectionCard icon={CircleUser} meaning="guests" title="Guest">
                  {g ? (
                    <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <DetailField label="Name" value={g.displayName} className="sm:col-span-2" />
                      <DetailField label="Phone" value={g.phone} />
                      <DetailField label="Email" value={g.email} />
                      <DetailField label="Nationality" value={g.nationality ? countryName(g.nationality) : g.nationality} />
                      <DetailField
                        label="ID"
                        value={
                          g.idNumber
                            ? `${g.idType ?? "ID"}: ${g.idNumber}${g.idExpiryDate ? ` (exp. ${g.idExpiryDate})` : ""}`
                            : null
                        }
                      />
                      {g.gender ? <DetailField label="Gender" value={g.gender} /> : null}
                      {g.dateOfBirth ? <DetailField label="Date of birth" value={g.dateOfBirth} /> : null}
                    </dl>
                  ) : (
                    <p className="text-sm text-slate-600">No guest profile is linked to this booking.</p>
                  )}
                  {g?.id ? (
                    <Button asChild variant="outline" size="sm" className="mt-4 w-full rounded-xl sm:w-auto">
                      <Link href={`/hms/${slug}/guests/${g.id}`}>
                        Open guest profile
                        <ExternalLink className="ml-2 h-3.5 w-3.5" aria-hidden />
                      </Link>
                    </Button>
                  ) : null}
                </SectionCard>

                <SectionCard icon={CalendarRange} meaning="rooms" title="Stay">
                  <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <DetailField
                      label="Arrival"
                      value={new Date(r.arrivalAt).toLocaleString("en-US", {
                        weekday: "short",
                        month: "short",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                        timeZone: "UTC",
                      })}
                    />
                    <DetailField
                      label="Departure"
                      value={new Date(r.departureAt).toLocaleDateString("en-US", {
                        weekday: "short",
                        month: "short",
                        day: "numeric",
                        timeZone: "UTC",
                      })}
                    />
                    <DetailField label="Nights" value={String(r.nights)} />
                    <DetailField
                      label="Party"
                      value={`${r.adults} adult${r.adults === 1 ? "" : "s"}${r.childrenCount > 0 ? `, ${r.childrenCount} children` : ""}`}
                    />
                    <DetailField
                      label="Booked"
                      value={new Date(r.createdAt).toLocaleString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                      className="sm:col-span-2"
                    />
                    <DetailField label="Market" value={r.marketSegment} />
                    <DetailField label="Bill to" value={r.billToAccount} />
                    {r.billToContact ? <DetailField label="Billing contact" value={r.billToContact} /> : null}
                  </dl>
                </SectionCard>
              </div>

              <SectionCard
                icon={BedDouble}
                meaning="rooms"
                title="Room"
                action={
                  capabilities.canAssignRoom && r.status === "confirmed" ? (
                    <Button type="button" size="sm" variant="outline" className="rounded-xl" onClick={onAssignRoom}>
                      Assign room
                    </Button>
                  ) : null
                }
              >
                <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <DetailField
                    label="Assignment"
                    value={r.roomCode ? `Room ${r.roomCode}` : "Not assigned"}
                  />
                  {r.requestedRoomCode ? (
                    <DetailField
                      label="Guest requested"
                      value={r.requestedRoomCode === r.roomCode ? `Room ${r.requestedRoomCode} (given)` : `Room ${r.requestedRoomCode}: please honour if free`}
                    />
                  ) : null}
                  <DetailField label="Type" value={r.roomTypeName} />
                  <DetailField label="Floor" value={r.floor != null ? String(r.floor) : null} />
                  {r.unitStatus ? <DetailField label="Unit status" value={r.unitStatus} /> : null}
                  {r.roomReadiness ? (
                    <DetailField
                      label="Housekeeping"
                      value={READINESS_LABEL[r.roomReadiness] ?? r.roomReadiness}
                    />
                  ) : null}
                </dl>
                {(r.roomPreferencesText || r.dietaryNotes || r.accessibilityNotes) ? (
                  <>
                    <Separator className="my-4" />
                    <dl className="grid grid-cols-1 gap-3">
                      {r.roomPreferencesText ? (
                        <DetailField label="Room preferences" value={r.roomPreferencesText} />
                      ) : null}
                      {r.dietaryNotes ? <DetailField label="Dietary" value={r.dietaryNotes} /> : null}
                      {r.accessibilityNotes ? (
                        <DetailField label="Accessibility" value={r.accessibilityNotes} />
                      ) : null}
                    </dl>
                  </>
                ) : null}
              </SectionCard>

              {capabilities.canViewFolioFinancials ? (
                <SectionCard
                  icon={CreditCard}
                  meaning="money"
                  title="Bill and payments"
                  action={
                    <Button asChild size="sm" variant="outline" className="rounded-xl">
                      <Link
                        href={`/hms/${slug}/frontdesk/folio?code=${encodeURIComponent(r.confirmationCode)}`}
                      >
                        Open folio
                        <ExternalLink className="ml-2 h-3.5 w-3.5" aria-hidden />
                      </Link>
                    </Button>
                  }
                >
                  <div className="flex flex-wrap items-center gap-3 rounded-xl bg-emerald-50 px-4 py-3">
                    <span
                      aria-hidden
                      className={cn(
                        "h-2.5 w-2.5 shrink-0 rounded-full",
                        PAYMENT_DOT_CLASS[detail.folio.displayStatus],
                      )}
                    />
                    <span className="text-sm font-semibold text-slate-900">
                      {billStatusLabel(detail.folio.displayStatus, billBalance(detail.folio.balance, r.status), PAYMENT_STATUS_LABEL)}
                    </span>
                    <span aria-hidden className="text-sm text-slate-600">·</span>
                    <span className="text-sm text-slate-700">
                      {billBalance(detail.folio.balance, r.status).inCredit ? billBalance(detail.folio.balance, r.status).label : "Balance"}{" "}
                      <span className="font-semibold text-slate-900">{formatPricingAmount(billBalance(detail.folio.balance).amount, currency)}</span>
                    </span>
                    <span aria-hidden className="text-sm text-slate-600">·</span>
                    <span className="text-sm text-slate-700">
                      Room charges {formatPricingAmount(r.totalRoomCharges, currency)}
                    </span>
                  </div>

                  {detail.folio.lines.length > 0 ? (
                    <div className="thin-scrollbar mt-4 max-h-52 overflow-auto rounded-xl border border-slate-200 bg-white">
                      <table className="min-w-full text-sm">
                        <caption className="sr-only">Charges on the folio</caption>
                        <thead className="sticky top-0 bg-slate-50 text-left text-sm font-semibold text-slate-700">
                          <tr>
                            <th className="px-3 py-2">When</th>
                            <th className="px-3 py-2">Description</th>
                            <th className="px-3 py-2 text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {detail.folio.lines
                            .filter((l) => !l.voided_at)
                            .map((line) => (
                              <tr key={line.id}>
                                <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-600">
                                  {new Date(line.created_at).toLocaleString("en-US", {
                                    month: "short",
                                    day: "numeric",
                                    hour: "numeric",
                                    minute: "2-digit",
                                    timeZone,
                                  })}
                                </td>
                                <td className="px-3 py-2 text-slate-800">
                                  {line.description ?? line.kind}
                                </td>
                                <td className="px-3 py-2 text-right tabular-nums font-medium text-slate-900">
                                  {formatPricingAmount(line.amount, currency)}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="mt-3 text-sm text-slate-600">Nothing has been charged to this folio yet.</p>
                  )}
                </SectionCard>
              ) : null}

              {capabilities.canEditNotes ? (
                <SectionCard icon={StickyNote} meaning="guests" title="Notes">
                  <div className="space-y-4">
                    <HmsField id="arrival-guest-remarks" label="Guest remarks" hint="Shown on the registration card.">
                      <textarea
                        id="arrival-guest-remarks"
                        aria-describedby="arrival-guest-remarks-hint"
                        className={TEXTAREA}
                        value={guestRemarks}
                        onChange={(e) => setGuestRemarks(e.target.value)}
                      />
                    </HmsField>
                    <HmsField id="arrival-room-preferences" label="Room preferences">
                      <textarea
                        id="arrival-room-preferences"
                        className={TEXTAREA}
                        value={roomPreferences}
                        onChange={(e) => setRoomPreferences(e.target.value)}
                      />
                    </HmsField>
                    <HmsField id="arrival-vip-notes" label="VIP notes" hint="For staff only. The guest never sees these.">
                      <textarea
                        id="arrival-vip-notes"
                        aria-describedby="arrival-vip-notes-hint"
                        className={TEXTAREA}
                        value={vipNotes}
                        onChange={(e) => setVipNotes(e.target.value)}
                      />
                    </HmsField>
                    <Button type="button" size="sm" className="rounded-xl" onClick={() => saveNotes()} disabled={saving}>
                      {saving ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Saving…
                        </>
                      ) : (
                        "Save notes"
                      )}
                    </Button>
                  </div>
                </SectionCard>
              ) : null}

              {capabilities.canManageRequests ? (
                <SectionCard icon={ClipboardList} meaning="guests" title="Special requests">
                  <ul className="space-y-2">
                    {requests.length === 0 ? (
                      <li className="text-sm text-slate-600">No special requests yet.</li>
                    ) : (
                      requests.map((req) => (
                        <li
                          key={req.id}
                          className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5"
                        >
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900">{req.requestType}</p>
                            <p className="text-xs text-slate-600">
                              {req.department.replace(/_/g, " ")} · {req.status}
                              {req.confirmedAt ? (
                                <span className="ml-1.5 text-emerald-700">· confirmed with guest</span>
                              ) : null}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {!req.confirmedAt ? (
                              <Button type="button" size="sm" variant="outline" onClick={() => confirmRequest(req.id)}>
                                Confirmed with guest
                              </Button>
                            ) : null}
                            {req.status !== "completed" && req.status !== "cancelled" ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => fulfillRequest(req.id)}
                              >
                                Mark complete
                              </Button>
                            ) : null}
                          </div>
                        </li>
                      ))
                    )}
                  </ul>
                  {requestError ? (
                    <div className="mt-3">
                      <HmsAlert message={requestError} />
                    </div>
                  ) : null}
                  <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[auto_1fr_auto] sm:items-end">
                    <HmsField id="arrival-request-department" label="Department">
                      <select
                        id="arrival-request-department"
                        className={cn(hmsInput, "cursor-pointer")}
                        value={requestDepartment}
                        onChange={(e) => setRequestDepartment(e.target.value)}
                      >
                        <option value="front_desk">Front desk</option>
                        <option value="housekeeping">Housekeeping</option>
                        <option value="f_and_b">Food and drink</option>
                      </select>
                    </HmsField>
                    <HmsField id="arrival-request-type" label="Request">
                      <Input
                        id="arrival-request-type"
                        className="h-11 min-w-[160px] rounded-xl border-slate-300"
                        placeholder="For example, early check-in or a cot"
                        value={newRequestType}
                        onChange={(e) => setNewRequestType(e.target.value)}
                      />
                    </HmsField>
                    <Button type="button" className="h-11 rounded-xl" onClick={() => addRequest()}>
                      Add request
                    </Button>
                  </div>
                </SectionCard>
              ) : null}

              {capabilities.canManageRequests ? (
                <SectionCard icon={IdCard} meaning="guests" title="ID photo">
                  <ArrivalIdPhoto
                    slug={slug}
                    reservationId={r.id}
                    canAdd={r.status === "confirmed" || r.status === "checked_in"}
                  />
                </SectionCard>
              ) : null}

              {capabilities.canCheckIn && (r.status === "checked_in" || r.status === "confirmed") ? (
                <SectionCard icon={CalendarClock} meaning="rooms" title="Change dates">
                  <ArrivalStayChange
                    slug={slug}
                    reservationId={r.id}
                    departureDate={r.departureAt.slice(0, 10)}
                    onChanged={() => {
                      onRefresh();
                      void load();
                    }}
                  />
                </SectionCard>
              ) : null}

              {capabilities.canCheckIn && (r.status === "checked_in" || r.status === "confirmed") ? (
                <SectionCard icon={KeyRound} meaning="rooms" title="Keys">
                  <ArrivalKeys slug={slug} reservationId={r.id} canIssue={r.status === "checked_in"} />
                </SectionCard>
              ) : null}

              {r.status === "confirmed" || r.status === "checked_in" ? (
                <SectionCard icon={FileText} meaning="guests" title="Registration card">
                  <ArrivalRegistrationCard
                    slug={slug}
                    reservationId={r.id}
                    guestName={g?.displayName ?? "Guest"}
                    canSign={capabilities.canCheckIn}
                  />
                </SectionCard>
              ) : null}

              {r.status === "confirmed" ? (
                <SectionCard icon={Smartphone} meaning="guests" title="Online check-in">
                  <ArrivalOnlineCheckIn slug={slug} reservationId={r.id} canSend={capabilities.canManageRequests} />
                </SectionCard>
              ) : null}

              {capabilities.canPostFolioPayments && (r.status === "confirmed" || r.status === "checked_in") ? (
                <SectionCard icon={Sparkles} meaning="money" title="Extras to offer">
                  <ArrivalUpsells
                    slug={slug}
                    reservationId={r.id}
                    canAdd
                    onChanged={() => {
                      onRefresh();
                      void load();
                    }}
                  />
                </SectionCard>
              ) : null}

              {r.status === "confirmed" || r.status === "checked_in" ? (
                <SectionCard icon={Accessibility} meaning="guests" title="Accessibility">
                  <ArrivalAccessibility
                    slug={slug}
                    reservationId={r.id}
                    roomCode={r.roomCode}
                    floor={r.floor}
                    canEdit={capabilities.canManageRequests}
                  />
                </SectionCard>
              ) : null}

              {capabilities.canManageRequests ? (
                <SectionCard icon={MessageSquare} meaning="guests" title="Messages">
                  <ArrivalMessages slug={slug} reservationId={r.id} />
                </SectionCard>
              ) : null}

              {capabilities.canManageRequests ? (
                <SectionCard icon={Gift} meaning="guests" title="Welcome note">
                  <ArrivalWelcomeNote
                    slug={slug}
                    reservationId={r.id}
                    canAdd={r.status === "confirmed" || r.status === "checked_in"}
                  />
                </SectionCard>
              ) : null}

              <SectionCard icon={History} title="Activity">
                <ul className="max-h-56 space-y-3 overflow-y-auto pr-1">
                  {(detail.activityTimeline ?? detail.auditTimeline).map((a) => (
                    <li key={a.id} className="relative border-l-2 border-sky-200 pl-4 text-sm">
                      <p className="text-slate-800">{a.message}</p>
                      <p className="mt-0.5 text-xs text-slate-600">
                        {new Date(a.createdAt).toLocaleString("en-US", {
                          month: "short",
                          day: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                        })}
                      </p>
                    </li>
                  ))}
                  {(detail.activityTimeline ?? detail.auditTimeline).length === 0 ? (
                    <li className="text-sm text-slate-600">Nothing has happened on this booking yet.</li>
                  ) : null}
                </ul>
              </SectionCard>
            </div>
          ) : null}
        </div>

        {detail && r ? (
          <div className="shrink-0 border-t border-slate-200 bg-white px-6 py-4">
            <div className="flex flex-wrap items-center gap-2">
              {capabilities.canCheckIn && r.status === "confirmed" ? (
                <Button type="button" className="min-w-[120px] rounded-xl font-semibold" onClick={onCheckIn}>
                  Check in guest
                </Button>
              ) : null}
              {capabilities.canAssignRoom && r.status === "confirmed" ? (
                <Button type="button" variant="outline" className="rounded-xl" onClick={onAssignRoom}>
                  Assign room
                </Button>
              ) : null}
              <Button asChild variant="outline" className="rounded-xl">
                <Link href={`/hms/${slug}/frontdesk/folio?code=${encodeURIComponent(r.confirmationCode)}`}>
                  Open folio
                </Link>
              </Button>
            </div>

            {capabilities.canMarkNoShow && r.status === "confirmed" ? (
              <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3">
                <div>
                  <label htmlFor="arrival-noshow-penalty" className="mb-1 block text-sm font-medium text-slate-800">
                    No-show charge <span className="font-normal text-slate-600">(optional)</span>
                  </label>
                  <Input
                    id="arrival-noshow-penalty"
                    type="number"
                    min={0}
                    className="h-10 w-40 rounded-xl border-slate-300"
                    value={penaltyAmount}
                    onChange={(e) => setPenaltyAmount(e.target.value)}
                  />
                </div>
                <Button type="button" variant="destructive" className="h-10 rounded-xl" onClick={() => markNoShow()}>
                  Mark as no-show
                </Button>
              </div>
            ) : null}

            {r.status === "no_show" ? (
              <div className="mt-3 border-t border-slate-100 pt-3">
                <Button type="button" variant="outline" size="sm" className="rounded-xl" onClick={() => reopenNoShow()}>
                  Reopen reservation
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
