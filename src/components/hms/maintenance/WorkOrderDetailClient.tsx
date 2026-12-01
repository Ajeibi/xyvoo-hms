"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { HmsAlert, HmsCard, HmsField, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { DueText, PriorityPill, StatusPill, callApi } from "@/components/hms/maintenance/maint-ui";
import { MtPhotoPicker } from "@/components/hms/maintenance/MtPhotoPicker";
import { useMaintenanceAction, type MtRunResult } from "@/components/hms/maintenance/useMaintenanceAction";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { NotSentYet } from "@/components/hms/pwa/offline/SavedCopyBanner";
import { completeAction, noteAction, overlayStatus, queuedNotes, startAction } from "@/lib/hms/pwa/offline/maintenance-actions";
import {
  PRIORITY_LABEL,
  SOURCE_LABEL,
  WO_PRIORITIES,
  isOpenStatus,
  type Technician,
  type WoPriority,
  type WorkOrder,
  type WorkOrderEvent,
  type WorkOrderPart, formatDateTime, formatMinutes, money, whereOf } from "@/lib/hms/maintenance-shared";

export type StockChoice = { id: string; label: string };
export type AdoptableBlock = { id: string; reason: string; since: string };

export function WorkOrderDetailClient({
  slug,
  wo,
  events,
  parts,
  technicians,
  items,
  stores,
  adoptable,
  roomStatus,
  currency,
  canManage,
  canWork,
  staffLogin,
  startFinishing,
}: {
  slug: string;
  wo: WorkOrder;
  events: WorkOrderEvent[];
  parts: WorkOrderPart[];
  technicians: Technician[];
  items: StockChoice[];
  stores: StockChoice[];
  adoptable: AdoptableBlock[];
  roomStatus: string | null;
  currency: string;
  /** HOD or a manager: assign, priority, cancel, reopen, room blocks. */
  canManage: boolean;
  /** MX-5: start, hold, complete and parts: a manager, or a Staff login on an order given to them. */
  canWork: boolean;
  /** Set for a Maintenance Staff login, so it can be told why it can't work an order. */
  staffLogin: { linked: boolean } | null;
  startFinishing: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"" | "hold" | "finish" | "cancel">(startFinishing ? "finish" : "");
  const [holdReason, setHoldReason] = useState("");
  const [notes, setNotes] = useState("");
  const [labour, setLabour] = useState(String(wo.labourMinutes || ""));
  const [comment, setComment] = useState("");
  const [backAt, setBackAt] = useState("");
  const [partItem, setPartItem] = useState("");
  const [partStore, setPartStore] = useState(stores[0]?.id ?? "");
  const [partQty, setPartQty] = useState("1");
  const [showBought, setShowBought] = useState(false);
  const [boughtDesc, setBoughtDesc] = useState("");
  const [boughtQty, setBoughtQty] = useState("1");
  const [boughtCost, setBoughtCost] = useState("");
  const [boughtSupplier, setBoughtSupplier] = useState("");
  const [boughtPaidFrom, setBoughtPaidFrom] = useState<"cash" | "payable">("cash");
  const [finishPhotos, setFinishPhotos] = useState<string[]>([]);
  const [notePhotos, setNotePhotos] = useState<string[]>([]);
  const { state: offline } = useOffline();
  const run = useMaintenanceAction(slug);
  const online = offline.online;

  // What this order shows now: the server's status moved on by actions still waiting to be sent from this device.
  const shown = overlayStatus(wo.id, wo.status, offline.items);
  const status = shown.status as WorkOrder["status"];
  const waitingNotes = queuedNotes(wo.id, offline.items);

  // When queued actions get sent, pull the server's truth back in.
  const syncedCount = offline.items.filter((i) => i.state === "synced").length;
  const lastSynced = useRef(syncedCount);
  useEffect(() => {
    if (syncedCount > lastSynced.current && offline.online) router.refresh();
    lastSynced.current = syncedCount;
  }, [syncedCount, offline.online, router]);

  const open = isOpenStatus(status);
  const api = `/api/hotel/maintenance/work-orders/${wo.id}`;

  async function patch(body: Record<string, unknown>, success?: string): Promise<boolean> {
    setError("");
    setNotice("");
    setBusy(true);
    const { error: err } = await callApi(api, "PATCH", { slug, ...body });
    setBusy(false);
    if (err) {
      setError(err);
      return false;
    }
    if (success) setNotice(success);
    router.refresh();
    return true;
  }

  /** Shows the result of a queueable action. Returns true when it was sent or saved. */
  function report(r: MtRunResult, done: string): boolean {
    if (r.kind === "sent") {
      setNotice(done);
      router.refresh();
      return true;
    }
    if (r.kind === "queued") {
      setNotice(`${done} Kept on this device. It will be sent when the connection is back.`);
      return true;
    }
    setError(r.kind === "conflict" ? `Someone else got there first. ${r.message}` : r.message);
    return false;
  }

  async function setStatus(next: string, extra: Record<string, unknown> = {}) {
    // Starting and finishing can wait on the device. Hold, cancel and reopen need a connection.
    if (next === "in_progress" && wo.status !== "on_hold") {
      setError("");
      setNotice("");
      setBusy(true);
      const r = await run(startAction(wo.id, wo.woNumber));
      setBusy(false);
      if (report(r, "Work started.")) setMode("");
      return;
    }
    if (next === "completed") {
      setError("");
      setNotice("");
      const notesText = String(extra.resolutionNotes ?? "").trim();
      if (!notesText) return setError("Say what was done to fix it.");
      const minutes = typeof extra.labourMinutes === "number" && Number.isFinite(extra.labourMinutes) ? extra.labourMinutes : undefined;
      setBusy(true);
      const r = await run(completeAction(wo.id, wo.woNumber, notesText, minutes, finishPhotos));
      setBusy(false);
      if (report(r, "Marked completed.")) {
        setMode("");
        setFinishPhotos([]);
      }
      return;
    }
    const ok = await patch({ action: "status", status: next, ...extra });
    if (ok) setMode("");
  }

  async function addNote() {
    if (!comment.trim() && notePhotos.length === 0) return;
    setError("");
    setNotice("");
    setBusy(true);
    const r = await run(noteAction(wo.id, wo.woNumber, comment.trim(), notePhotos));
    setBusy(false);
    if (report(r, "Note added.")) {
      setComment("");
      setNotePhotos([]);
    }
  }

  async function issuePart(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const qty = Number(partQty);
    if (!partItem) return setError("Pick the part.");
    if (!partStore) return setError("Pick the store it came from.");
    if (!Number.isFinite(qty) || qty <= 0) return setError("Enter how many were used.");
    setBusy(true);
    const { error: err } = await callApi(`${api}/parts`, "POST", { slug, itemId: partItem, locationId: partStore, qty });
    setBusy(false);
    if (err) return setError(err);
    setPartItem("");
    setPartQty("1");
    setNotice("Part taken out of stock and the cost booked.");
    router.refresh();
  }

  // MX-9: a part bought on the spot. The HMS records how it was paid; it never takes the payment.
  async function addBoughtPart(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    const qty = Number(boughtQty);
    const unitCost = Number(boughtCost);
    if (!boughtDesc.trim()) return setError("Describe the part that was bought.");
    if (!Number.isFinite(qty) || qty <= 0) return setError("Enter how many were bought.");
    if (boughtCost.trim() === "" || !Number.isFinite(unitCost) || unitCost < 0) return setError("Enter what one cost.");
    setBusy(true);
    const { error: err } = await callApi(`${api}/parts`, "POST", {
      slug,
      bought: true,
      description: boughtDesc.trim(),
      qty,
      unitCost,
      supplierName: boughtSupplier.trim() || null,
      paidFrom: boughtPaidFrom,
    });
    setBusy(false);
    if (err) return setError(err);
    setBoughtDesc("");
    setBoughtQty("1");
    setBoughtCost("");
    setBoughtSupplier("");
    setShowBought(false);
    setNotice(boughtPaidFrom === "cash" ? "Bought part added and the cash paid out recorded." : "Bought part added and recorded as owed to the supplier.");
    router.refresh();
  }

  async function returnPart(partId: string, bought: boolean) {
    setError("");
    setNotice("");
    setBusy(true);
    const { error: err } = await callApi(`${api}/parts`, "DELETE", { slug, partId });
    setBusy(false);
    if (err) return setError(err);
    setNotice(bought ? "Bought part removed and its cost reversed." : "Part put back in the store.");
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <HmsAlert message={error} />
      {notice ? (
        <p role="status" className="text-sm text-emerald-700">
          {notice}
        </p>
      ) : null}

      <HmsCard id="wo-summary" title={wo.title} description={`${wo.woNumber} · ${whereOf(wo)}`}>
        <div className="flex flex-wrap items-center gap-2">
          <PriorityPill priority={wo.priority} />
          <StatusPill status={status} />
          {shown.notSent ? <NotSentYet /> : null}
          <DueText wo={{ ...wo, status }} />
        </div>
        {!online ? (
          <p role="status" className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            No connection. You can start work, mark it done and add notes or photos: they are kept on this device and sent when the signal is back. Assigning, priority, room changes and parts need a connection.
          </p>
        ) : null}
        {wo.description ? <p className="mt-3 whitespace-pre-line text-sm text-slate-700">{wo.description}</p> : null}
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-slate-500">Raised</dt>
            <dd className="text-slate-900">
              {formatDateTime(wo.createdAt)} by {wo.reportedByName ?? "staff"} ({SOURCE_LABEL[wo.source]})
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Type</dt>
            <dd className="text-slate-900">{wo.category ?? "Not set"}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Cost so far</dt>
            <dd className="text-slate-900">
              {money(wo.partsCost, currency)} parts · {formatMinutes(wo.labourMinutes)} labour
            </dd>
          </div>
          {wo.holdReason ? (
            <div className="sm:col-span-3">
              <dt className="text-slate-500">On hold because</dt>
              <dd className="text-slate-900">{wo.holdReason}</dd>
            </div>
          ) : null}
          {wo.resolutionNotes ? (
            <div className="sm:col-span-3">
              <dt className="text-slate-500">What was done</dt>
              <dd className="text-slate-900">{wo.resolutionNotes}</dd>
            </div>
          ) : null}
        </dl>

        {staffLogin && !canWork ? (
          <p role="status" className="mt-4 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">
            {staffLogin.linked
              ? `This order is ${wo.technicianName ? `given to ${wo.technicianName}` : "not given to anyone yet"}. You can add notes; only its technician or the head of Maintenance can work it.`
              : "Your login isn't linked to a technician yet, so you can only add notes. Ask the head of Maintenance to link it in Maintenance settings."}
          </p>
        ) : null}

        {canWork ? (
          <div className="mt-5 space-y-4 border-t border-slate-100 pt-4">
            {!canManage ? (
              <p className="text-sm text-slate-600">
                Given to you{wo.technicianName ? ` (${wo.technicianName})` : ""}. The head of Maintenance handles assigning, priority and taking the room out of order.
              </p>
            ) : null}
            {canManage ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <HmsField id="d-tech" label="Technician">
                <select
                  id="d-tech"
                  className={hmsInput}
                  value={wo.technicianId ?? ""}
                  disabled={busy || !open || !online}
                  onChange={(e) => patch({ action: "assign", technicianId: e.target.value || null })}
                >
                  <option value="">Nobody</option>
                  {technicians.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </HmsField>
              <HmsField id="d-priority" label="Priority">
                <select
                  id="d-priority"
                  className={hmsInput}
                  value={wo.priority}
                  disabled={busy || !open || !online}
                  onChange={(e) => patch({ action: "priority", priority: e.target.value as WoPriority })}
                >
                  {WO_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {PRIORITY_LABEL[p]}
                    </option>
                  ))}
                </select>
              </HmsField>
            </div>
            ) : null}

            <div className="flex flex-wrap gap-2">
              {status !== "in_progress" && open && status !== "on_hold" ? (
                <button type="button" disabled={busy} className={hmsButton.secondary} onClick={() => setStatus("in_progress")}>
                  Start work
                </button>
              ) : null}
              {status === "on_hold" ? (
                <button type="button" disabled={busy || !online} className={hmsButton.secondary} onClick={() => setStatus("in_progress")}>
                  Resume
                </button>
              ) : null}
              {open && status !== "on_hold" ? (
                <button type="button" disabled={busy || !online} className={hmsButton.secondary} onClick={() => setMode(mode === "hold" ? "" : "hold")}>
                  Put on hold
                </button>
              ) : null}
              {open ? (
                <button type="button" disabled={busy} className={hmsButton.primary} onClick={() => setMode(mode === "finish" ? "" : "finish")}>
                  Mark done
                </button>
              ) : null}
              {!canManage ? null : open ? (
                <button type="button" disabled={busy || !online} className={hmsButton.danger} onClick={() => setMode(mode === "cancel" ? "" : "cancel")}>
                  Cancel order
                </button>
              ) : (
                <button type="button" disabled={busy || !online} className={hmsButton.secondary} onClick={() => setStatus("open")}>
                  Reopen
                </button>
              )}
            </div>

            {mode === "hold" ? (
              <div className="space-y-2 rounded-xl bg-slate-50 p-3">
                <HmsField id="d-hold" label="Why is it on hold?">
                  <input id="d-hold" className={hmsInput} value={holdReason} onChange={(e) => setHoldReason(e.target.value)} placeholder="Waiting for a part, guest in room…" maxLength={500} />
                </HmsField>
                <button type="button" disabled={busy || !online} className={hmsButton.primary} onClick={() => setStatus("on_hold", { holdReason })}>
                  Put on hold
                </button>
              </div>
            ) : null}
            {mode === "finish" ? (
              <div className="space-y-2 rounded-xl bg-slate-50 p-3">
                <HmsField id="d-notes" label="What was done?">
                  <textarea id="d-notes" className={hmsInput} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
                </HmsField>
                <HmsField id="d-labour" label="Time spent (minutes)" optional>
                  <input id="d-labour" inputMode="numeric" className={hmsInput} value={labour} onChange={(e) => setLabour(e.target.value)} />
                </HmsField>
                <MtPhotoPicker photos={finishPhotos} onChange={setFinishPhotos} onProblem={setError} disabled={busy} />
                {wo.roomBlockId ? <p className="text-sm text-slate-600">The room will be released to housekeeping to clean.</p> : null}
                <button
                  type="button"
                  disabled={busy}
                  className={hmsButton.primary}
                  onClick={() => setStatus("completed", { resolutionNotes: notes, labourMinutes: labour.trim() === "" ? undefined : Number(labour) })}
                >
                  Mark done
                </button>
              </div>
            ) : null}
            {mode === "cancel" && canManage ? (
              <div className="space-y-2 rounded-xl bg-slate-50 p-3">
                <p className="text-sm text-slate-700">Cancel this order? {wo.roomBlockId ? "The room block will be lifted too." : ""}</p>
                <button type="button" disabled={busy || !online} className={hmsButton.danger} onClick={() => setStatus("cancelled")}>
                  Yes, cancel it
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </HmsCard>

      {wo.roomUnitId ? (
        <HmsCard id="wo-room" title={`Room ${wo.roomCode ?? ""}`} description="Taking the room out of order blocks it from sale until the job is done.">
          <p className="text-sm text-slate-700">
            Room status: <strong>{roomStatus ? roomStatus.replace(/_/g, " ") : "unknown"}</strong>.{" "}
            {wo.roomBlockId
              ? "This order is holding the room out of order."
              : open && wo.tookRoomOutOfOrder
                ? null
                : "The room is not blocked by this order."}
          </p>
          {open && wo.tookRoomOutOfOrder && !wo.roomBlockId ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
              <span>Room back in use; the order is still open.</span>
              {canWork ? (
                <button
                  type="button"
                  disabled={busy}
                  className={hmsButton.small}
                  onClick={() => {
                    setMode("finish");
                    // The finish form lives in the order card above; bring it into view once it renders.
                    setTimeout(() => {
                      const notesBox = document.getElementById("d-notes");
                      notesBox?.scrollIntoView({ behavior: "smooth", block: "center" });
                      notesBox?.focus({ preventScroll: true });
                    }, 0);
                  }}
                >
                  Mark done
                </button>
              ) : null}
            </div>
          ) : null}
          {canManage && open ? (
            <div className="mt-3 space-y-3">
              {wo.roomBlockId ? (
                <button type="button" disabled={busy || !online} className={hmsButton.secondary} onClick={() => patch({ action: "release_room" }, "Room released to housekeeping.")}>
                  Put the room back in service
                </button>
              ) : (
                <>
                  <div className="flex flex-wrap items-end gap-2">
                    <HmsField id="d-back" label="Expected back" optional>
                      <input id="d-back" type="datetime-local" className={hmsInput} value={backAt} onChange={(e) => setBackAt(e.target.value)} />
                    </HmsField>
                    <button
                      type="button"
                      disabled={busy || !online}
                      className={hmsButton.primary}
                      onClick={() => patch({ action: "out_of_order", expectedBackAt: backAt ? new Date(backAt).toISOString() : undefined }, "Room taken out of order.")}
                    >
                      Take room out of order
                    </button>
                  </div>
                  {adoptable.length > 0 ? (
                    <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
                      <p className="font-medium">The front desk has already blocked this room:</p>
                      <ul className="mt-1 space-y-1">
                        {adoptable.map((b) => (
                          <li key={b.id} className="flex flex-wrap items-center justify-between gap-2">
                            <span>
                              {b.reason} (since {formatDateTime(b.since)})
                            </span>
                            <button type="button" disabled={busy || !online} className={hmsButton.small} onClick={() => patch({ action: "adopt_block", blockId: b.id }, "Linked. Finishing this order will lift that block.")}>
                              Link this block
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </HmsCard>
      ) : null}

      <HmsCard
        id="wo-parts"
        title="Parts used"
        description="Parts come out of stock, or were bought on the spot. Either way the cost goes to Repairs & Maintenance in the books."
      >
        {parts.length === 0 ? (
          <p className="text-sm text-slate-600">No parts used yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {parts.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="flex flex-wrap items-center gap-2 text-slate-900">
                  <span>
                    {p.qty} × {p.description}
                  </span>
                  {p.bought ? (
                    <>
                      <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-amber-200">Bought</span>
                      <span className="text-xs text-slate-500">
                        {p.supplierName ? `${p.supplierName} · ` : ""}
                        {p.paidFrom === "payable" ? "Unpaid (owed)" : "Paid cash"}
                      </span>
                    </>
                  ) : null}
                </span>
                <span className="flex items-center gap-3">
                  <span className="tabular-nums text-slate-700">{money(p.qty * p.unitCost, currency)}</span>
                  {canWork ? (
                    <button type="button" disabled={busy || !online} className={hmsButton.quiet} onClick={() => returnPart(p.id, p.bought)}>
                      {p.bought ? "Remove" : "Put back"}
                    </button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
        {canWork && wo.status !== "cancelled" ? (
          <form onSubmit={issuePart} className="mt-4 grid items-end gap-3 sm:grid-cols-[2fr_2fr_1fr_auto]">
            <HmsField id="p-item" label="Part">
              <select id="p-item" className={hmsInput} value={partItem} onChange={(e) => setPartItem(e.target.value)}>
                <option value="">Choose from stock</option>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.label}
                  </option>
                ))}
              </select>
            </HmsField>
            <HmsField id="p-store" label="From store">
              <select id="p-store" className={hmsInput} value={partStore} onChange={(e) => setPartStore(e.target.value)}>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </HmsField>
            <HmsField id="p-qty" label="How many">
              <input id="p-qty" inputMode="decimal" className={hmsInput} value={partQty} onChange={(e) => setPartQty(e.target.value)} />
            </HmsField>
            <button type="submit" disabled={busy || !online} className={hmsButton.primary}>
              Use part
            </button>
          </form>
        ) : null}
        {canWork && wo.status !== "cancelled" ? (
          showBought ? (
            <form onSubmit={addBoughtPart} className="mt-4 space-y-3 rounded-lg border border-slate-200 p-3">
              <p className="text-sm font-medium text-slate-900">Add a bought part</p>
              <div className="grid items-end gap-3 sm:grid-cols-[2fr_1fr_1fr]">
                <HmsField id="b-desc" label="What was bought">
                  <input id="b-desc" className={hmsInput} value={boughtDesc} onChange={(e) => setBoughtDesc(e.target.value)} maxLength={200} placeholder="e.g. 13A socket, PVC elbow" />
                </HmsField>
                <HmsField id="b-qty" label="How many">
                  <input id="b-qty" inputMode="decimal" className={hmsInput} value={boughtQty} onChange={(e) => setBoughtQty(e.target.value)} />
                </HmsField>
                <HmsField id="b-cost" label={`Cost of one (${currency})`}>
                  <input id="b-cost" inputMode="decimal" className={hmsInput} value={boughtCost} onChange={(e) => setBoughtCost(e.target.value)} />
                </HmsField>
              </div>
              <div className="grid items-end gap-3 sm:grid-cols-[2fr_2fr_auto]">
                <HmsField id="b-supplier" label="Bought from (optional)">
                  <input id="b-supplier" className={hmsInput} value={boughtSupplier} onChange={(e) => setBoughtSupplier(e.target.value)} maxLength={200} />
                </HmsField>
                <HmsField id="b-paid" label="Paid">
                  <select id="b-paid" className={hmsInput} value={boughtPaidFrom} onChange={(e) => setBoughtPaidFrom(e.target.value === "payable" ? "payable" : "cash")}>
                    <option value="cash">Paid in cash</option>
                    <option value="payable">Unpaid (owed to the supplier)</option>
                  </select>
                </HmsField>
                <span className="flex gap-2">
                  <button type="submit" disabled={busy || !online} className={hmsButton.primary}>
                    Add part
                  </button>
                  <button type="button" disabled={busy} className={hmsButton.quiet} onClick={() => setShowBought(false)}>
                    Cancel
                  </button>
                </span>
              </div>
              {Number(boughtQty) > 0 && Number(boughtCost) >= 0 && boughtCost.trim() !== "" ? (
                <p className="text-xs text-slate-500">Total {money(Number(boughtQty) * Number(boughtCost), currency)}. This only records the purchase; no payment is taken.</p>
              ) : null}
            </form>
          ) : (
            <button type="button" disabled={busy || !online} className={`${hmsButton.quiet} mt-3`} onClick={() => setShowBought(true)}>
              Add a bought part
            </button>
          )
        ) : null}
      </HmsCard>

      <HmsCard id="wo-activity" title="Activity">
        <ol className="space-y-3">
          {events.map((ev) => (
            <li key={ev.id} className="text-sm">
              <p className="text-slate-900">{ev.body ?? ev.kind}</p>
              {ev.photos?.length ? (
                <div className="mt-1 flex flex-wrap gap-2">
                  {ev.photos.map((u, i) => (
                    <a key={i} href={u} target="_blank" rel="noreferrer">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={u} alt={`Photo ${i + 1}`} className="h-16 w-16 rounded-lg object-cover" />
                    </a>
                  ))}
                </div>
              ) : null}
              <p className="text-xs text-slate-500">
                {ev.actorName ?? "System"} · {formatDateTime(ev.createdAt)}
              </p>
            </li>
          ))}
          {waitingNotes.map((n) => (
            <li key={n.clientRef} className="text-sm">
              <p className="text-slate-900">
                {n.text}
                <NotSentYet />
              </p>
              <p className="text-xs text-slate-500">You · {formatDateTime(new Date(n.at).toISOString())}</p>
            </li>
          ))}
        </ol>
        <form
          className="mt-4 flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            await addNote();
          }}
        >
          <div className="min-w-0 flex-1 basis-64">
            <HmsField id="d-comment" label="Add a note">
              <input id="d-comment" className={hmsInput} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} />
            </HmsField>
          </div>
          <div className="basis-full">
            <MtPhotoPicker photos={notePhotos} onChange={setNotePhotos} onProblem={setError} disabled={busy} />
          </div>
          <button type="submit" disabled={busy || (!comment.trim() && notePhotos.length === 0)} className={hmsButton.secondary}>
            Add note
          </button>
        </form>
      </HmsCard>
    </div>
  );
}
