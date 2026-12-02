"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Plus, UserRound, Wrench } from "lucide-react";
import { HmsCard, HmsEmptyState, HmsWarning, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { DueText, PriorityPill, StatusPill } from "@/components/hms/maintenance/maint-ui";
import { WorkOrderForm, type AssetChoice, type RoomChoice } from "@/components/hms/maintenance/WorkOrderForm";
import { useMaintenanceAction, type MtRunResult } from "@/components/hms/maintenance/useMaintenanceAction";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { NotSentYet } from "@/components/hms/pwa/offline/SavedCopyBanner";
import { completeAction, holdAction, overlayStatus, queuedFaults, startAction } from "@/lib/hms/pwa/offline/maintenance-actions";
import { SOURCE_LABEL, isOverdue, type CategoryRow, type Technician, type WorkOrder, whereOf } from "@/lib/hms/maintenance-shared";

const PRIORITY_RANK: Record<WorkOrder["priority"], number> = { urgent: 0, high: 1, normal: 2, low: 3 };

/** MX-6: overdue first, then the most urgent, then the soonest due, then the oldest. */
function mostUrgentFirst(a: WorkOrder, b: WorkOrder): number {
  const late = Number(isOverdue(b)) - Number(isOverdue(a));
  if (late) return late;
  const prio = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  if (prio) return prio;
  const due = (a.slaDueAt ? Date.parse(a.slaDueAt) : Infinity) - (b.slaDueAt ? Date.parse(b.slaDueAt) : Infinity);
  if (due) return due;
  return Date.parse(a.createdAt) - Date.parse(b.createdAt);
}

export function WorkOrdersClient({
  slug,
  orders,
  rooms,
  assets,
  categories,
  technicians,
  canManage,
  isStaff = false,
  myTechnicianId = null,
  view = "all",
  filter,
  openNew,
  defaults,
}: {
  slug: string;
  orders: WorkOrder[];
  rooms: RoomChoice[];
  assets: AssetChoice[];
  categories: CategoryRow[];
  technicians: Technician[];
  canManage: boolean;
  /** MX-6: a Maintenance Staff login (not the HOD or a manager). */
  isStaff?: boolean;
  /** MX-5: the caller's own technician (Staff or a linked HOD); it gets Start, Hold and Done on the orders given to it. */
  myTechnicianId?: string | null;
  /** MX-6: "mine" shows My jobs (the caller's open orders, then the unassigned ones); "all" is the full list. */
  view?: "mine" | "all";
  filter: { status: string; priority: string; technicianId: string; q: string };
  openNew?: boolean;
  defaults?: { roomUnitId?: string; title?: string; assetId?: string };
}) {
  const router = useRouter();
  const params = useSearchParams();
  const [showForm, setShowForm] = useState(Boolean(openNew));
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /** The order whose inline form is open, and which one: what was done, or why it is on hold. */
  const [form, setForm] = useState<{ id: string; kind: "done" | "hold" } | null>(null);
  /*
   * The text boxes here are uncontrolled (read through refs). The offline state changes on every keystroke
   * (the offline manager watches typing so an app update waits), and that re-render would put a controlled
   * box back to its old value before its onChange ran, so typed text vanished.
   */
  const qRef = useRef<HTMLInputElement>(null);
  const formTextRef = useRef<HTMLTextAreaElement>(null);
  const minutesRef = useRef<HTMLInputElement>(null);
  const { state: offline } = useOffline();
  const run = useMaintenanceAction(slug);
  const waitingFaults = queuedFaults(offline.items);
  const mine = view === "mine" && Boolean(myTechnicianId);

  // When queued actions get sent, pull the server's truth back in.
  const syncedCount = offline.items.filter((i) => i.state === "synced").length;
  const lastSynced = useRef(syncedCount);
  useEffect(() => {
    if (syncedCount > lastSynced.current && offline.online) router.refresh();
    lastSynced.current = syncedCount;
  }, [syncedCount, offline.online, router]);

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

  function setParam(key: string, value: string) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete("new");
    router.push(`/hms/${slug}/maintenance/orders?${next.toString()}`);
  }

  function openForm(wo: WorkOrder, kind: "done" | "hold") {
    setError("");
    setNotice("");
    setForm({ id: wo.id, kind });
  }

  async function start(wo: WorkOrder, resume: boolean) {
    setError("");
    setNotice("");
    setBusyId(wo.id);
    const r = await run(startAction(wo.id, wo.woNumber));
    setBusyId(null);
    report(r, `${wo.woNumber}: work ${resume ? "resumed" : "started"}.`);
  }

  function done(wo: WorkOrder) {
    // In the full list online, the order page has the full form (photos, parts). My jobs, or with no signal, finish it here.
    if (!mine && offline.online) {
      router.push(`/hms/${slug}/maintenance/orders/${wo.id}?finish=1`);
      return;
    }
    openForm(wo, "done");
  }

  async function saveForm(wo: WorkOrder) {
    setError("");
    if (!form) return;
    const text = (formTextRef.current?.value ?? "").trim();
    const minutesText = (minutesRef.current?.value ?? "").trim();
    if (form.kind === "hold") {
      if (!text) return setError("Say why it is on hold (for example, waiting for a part).");
      setBusyId(wo.id);
      const r = await run(holdAction(wo.id, wo.woNumber, text));
      setBusyId(null);
      if (report(r, `${wo.woNumber}: on hold.`)) setForm(null);
      return;
    }
    if (!text) return setError("Say what was done to fix it.");
    const minutes = minutesText === "" ? undefined : Number(minutesText);
    if (minutes !== undefined && (!Number.isFinite(minutes) || minutes < 0)) return setError("Time spent must be a number of minutes.");
    setBusyId(wo.id);
    const r = await run(completeAction(wo.id, wo.woNumber, text, minutes));
    setBusyId(null);
    if (report(r, `${wo.woNumber}: marked done.`)) setForm(null);
  }

  function renderRow(order: WorkOrder) {
    const shown = overlayStatus(order.id, order.status, offline.items);
    const wo = { ...order, status: shown.status as WorkOrder["status"] };
    const workable = (canManage || (myTechnicianId && wo.technicianId === myTechnicianId));
    const btn = mine ? `${hmsButton.small} min-h-11 px-4` : hmsButton.small;
    const canStart = workable && wo.technicianId && (wo.status === "open" || wo.status === "assigned" || wo.status === "on_hold");
    const canHold = workable && wo.status === "in_progress";
    const canDone = workable && (wo.status === "open" || wo.status === "assigned" || wo.status === "in_progress");
    return (
      <li key={wo.id} className="flex flex-wrap items-center gap-3 px-3 py-3 sm:px-6">
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/hms/${slug}/maintenance/orders/${wo.id}`} className="font-semibold text-slate-900 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
              {wo.title}
            </Link>
            <PriorityPill priority={wo.priority} />
            <StatusPill status={wo.status} />
            {shown.notSent ? <NotSentYet /> : null}
          </div>
          <p className="mt-0.5 text-sm text-slate-600">
            {wo.woNumber} · {whereOf(wo)}
            {wo.category ? ` · ${wo.category}` : ""}
          </p>
          <p className="text-xs text-slate-500">
            {wo.technicianName ? `With ${wo.technicianName}` : "Nobody assigned"} · {SOURCE_LABEL[wo.source]} · <DueText wo={wo} />
          </p>
          {wo.status === "on_hold" && wo.holdReason ? <p className="text-xs text-slate-500">On hold: {wo.holdReason}</p> : null}
        </div>
        {canStart || canHold || canDone ? (
          <div className="flex gap-2">
            {canStart ? (
              <button type="button" disabled={busyId === wo.id} onClick={() => start(wo, wo.status === "on_hold")} className={btn}>
                {wo.status === "on_hold" ? "Resume" : "Start"}
              </button>
            ) : null}
            {canHold ? (
              <button type="button" disabled={busyId === wo.id} onClick={() => openForm(wo, "hold")} className={btn}>
                Hold
              </button>
            ) : null}
            {canDone ? (
              <button type="button" disabled={busyId === wo.id} onClick={() => done(wo)} className={btn}>
                Done
              </button>
            ) : null}
          </div>
        ) : null}
        {form?.id === wo.id ? (
          <div className="basis-full space-y-2 rounded-xl bg-slate-50 p-3">
            <label htmlFor={`form-${wo.id}`} className="block text-xs font-medium text-slate-600">
              {form.kind === "hold" ? "Why is it on hold?" : "What was done?"}
            </label>
            <textarea
              key={form.kind}
              ref={formTextRef}
              id={`form-${wo.id}`}
              className={hmsInput}
              rows={2}
              maxLength={form.kind === "hold" ? 500 : 2000}
              placeholder={form.kind === "hold" ? "For example, waiting for a part" : "For example, replaced the fan capacitor"}
            />
            {form.kind === "done" ? (
              <>
                <label htmlFor={`mins-${wo.id}`} className="block text-xs font-medium text-slate-600">
                  Time spent (minutes), optional
                </label>
                <input ref={minutesRef} id={`mins-${wo.id}`} inputMode="numeric" className={hmsInput} />
              </>
            ) : null}
            <div className="flex gap-2">
              <button type="button" disabled={busyId === wo.id} className={hmsButton.primary} onClick={() => saveForm(wo)}>
                {form.kind === "hold" ? "Put on hold" : "Mark done"}
              </button>
              <button type="button" className={hmsButton.secondary} onClick={() => setForm(null)}>
                Cancel
              </button>
            </div>
          </div>
        ) : null}
      </li>
    );
  }

  const myOrders = mine ? orders.filter((o) => o.technicianId === myTechnicianId).sort(mostUrgentFirst) : [];
  const unassigned = mine ? orders.filter((o) => !o.technicianId).sort(mostUrgentFirst) : [];

  return (
    <div className="space-y-4">
      {isStaff && !myTechnicianId ? (
        <HmsWarning title="Your login isn't linked to a technician yet">
          Ask the head of Maintenance to link it in Maintenance settings. Then the jobs given to you show here, with Start, Hold and Done.
        </HmsWarning>
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
        {myTechnicianId && !isStaff ? (
          <div role="group" aria-label="Which jobs" className="flex gap-1 rounded-xl border border-slate-200 bg-white p-1">
            {(["mine", "all"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setParam("view", v)}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium ${view === v ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-50"}`}
              >
                {v === "mine" ? "My jobs" : "All jobs"}
              </button>
            ))}
          </div>
        ) : null}
        {mine ? null : (
          <>
            <div>
              <label htmlFor="f-status" className="mb-1 block text-xs font-medium text-slate-600">
                Show
              </label>
              <select id="f-status" className={hmsInput} value={filter.status} onChange={(e) => setParam("status", e.target.value)}>
                <option value="open">Open jobs</option>
                <option value="completed">Completed</option>
                <option value="cancelled">Cancelled</option>
                <option value="all">Everything</option>
              </select>
            </div>
            <div>
              <label htmlFor="f-priority" className="mb-1 block text-xs font-medium text-slate-600">
                Priority
              </label>
              <select id="f-priority" className={hmsInput} value={filter.priority} onChange={(e) => setParam("priority", e.target.value)}>
                <option value="">All</option>
                <option value="urgent">Urgent</option>
                <option value="high">High</option>
                <option value="normal">Normal</option>
                <option value="low">Low</option>
              </select>
            </div>
            <div>
              <label htmlFor="f-tech" className="mb-1 block text-xs font-medium text-slate-600">
                Technician
              </label>
              <select id="f-tech" className={hmsInput} value={filter.technicianId} onChange={(e) => setParam("technicianId", e.target.value)}>
                <option value="">Everyone</option>
                {technicians.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setParam("q", (qRef.current?.value ?? "").trim());
              }}
            >
              <div>
                <label htmlFor="f-q" className="mb-1 block text-xs font-medium text-slate-600">
                  Search
                </label>
                <input ref={qRef} id="f-q" className={hmsInput} defaultValue={filter.q} key={filter.q} placeholder="Number or words" />
              </div>
              <button type="submit" className={hmsButton.secondary}>
                Search
              </button>
            </form>
          </>
        )}
        <div className="ml-auto">
          <button type="button" className={hmsButton.primary} onClick={() => setShowForm((v) => !v)}>
            <Plus className="h-4 w-4" aria-hidden /> Report a fault
          </button>
        </div>
      </div>

      {showForm ? (
        <WorkOrderForm
          slug={slug}
          rooms={rooms}
          assets={assets}
          categories={categories}
          technicians={technicians}
          canManage={canManage}
          defaults={defaults}
          onCancel={() => setShowForm(false)}
        />
      ) : null}

      {notice ? (
        <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {notice}
        </p>
      ) : null}
      {waitingFaults.length > 0 ? (
        <HmsCard title={`Faults not sent yet (${waitingFaults.length})`} description="Logged on this device. They are sent when the connection is back.">
          <ul className="space-y-1 text-sm text-slate-800">
            {waitingFaults.map((f) => (
              <li key={f.clientRef}>
                {f.label}
                <NotSentYet />
              </li>
            ))}
          </ul>
        </HmsCard>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </p>
      ) : null}

      {mine ? (
        <>
          {myOrders.length === 0 ? (
            <HmsEmptyState icon={UserRound} meaning="care" title="No jobs given to you" description="When the head of Maintenance gives you a job, it shows here, most urgent first." />
          ) : (
            <HmsCard flush title={`My jobs (${myOrders.length})`} description="Overdue first, then the most urgent.">
              <ul className="divide-y divide-slate-100">{myOrders.map(renderRow)}</ul>
            </HmsCard>
          )}
          {unassigned.length > 0 ? (
            <HmsCard
              flush
              title={`Not yet assigned (${unassigned.length})`}
              description={canManage ? "Open the order to give it to someone." : "The head of Maintenance gives these out. Ask if you can take one."}
            >
              <ul className="divide-y divide-slate-100">{unassigned.map(renderRow)}</ul>
            </HmsCard>
          ) : null}
        </>
      ) : orders.length === 0 ? (
        <HmsEmptyState
          icon={Wrench}
          meaning="care"
          title={filter.status === "open" ? "No open jobs" : "Nothing here"}
          description="Faults reported by staff, housekeeping and the front desk appear here."
        />
      ) : (
        <HmsCard flush title={`${orders.length} ${orders.length === 1 ? "job" : "jobs"}`}>
          <ul className="divide-y divide-slate-100">{orders.map(renderRow)}</ul>
        </HmsCard>
      )}
    </div>
  );
}
