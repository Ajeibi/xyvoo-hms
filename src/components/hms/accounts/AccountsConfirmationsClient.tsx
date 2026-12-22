"use client";

import { useCallback, useEffect, useState } from "react";
import { BadgeCheck, CircleAlert, Inbox } from "lucide-react";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { formatDateTime } from "@/lib/format-date";
import type { InboxItem } from "@/lib/hms/payment-confirmation";
import {
  CONFIRM_METHOD_LABEL,
  CONFIRM_PLACE_LABEL,
  CONFIRM_STATE_LABEL,
  FALLBACK_LABEL,
  INBOX_FILTERS,
  INBOX_FILTER_LABEL,
  basePlace,
  type InboxFilter,
} from "@/lib/hms/payment-confirmation-shared";
import { AccountsSubNav } from "@/components/hms/accounts/AccountsSubNav";
import { HmsCard, HmsEmptyState, HmsPage, HmsPageHeader, HmsWarning, hmsButton, hmsInput } from "@/components/hms/hms-ui";

/*
 * Accounting's inbox (CP-8): payments the desk took that accounting must confirm or reject.
 * Refreshes every 15 seconds, so a payment the desk is holding a guest for shows up quickly.
 */

type ListResponse = { ready: boolean; items: InboxItem[]; counts: Record<InboxFilter, number>; canConfirm: boolean };

const money = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const STATE_STYLE: Record<string, string> = {
  awaiting: "border-amber-200 bg-amber-50 text-amber-900",
  pending_fallback: "border-orange-200 bg-orange-50 text-orange-900",
  rejected: "border-red-200 bg-red-50 text-red-900",
  confirmed: "border-emerald-200 bg-emerald-50 text-emerald-900",
  recorded: "border-slate-200 bg-slate-50 text-slate-700",
};

export function AccountsConfirmationsClient({ slug, canAccessAllDepartments }: { slug: string; canAccessAllDepartments: boolean }) {
  const [filter, setFilter] = useState<InboxFilter>("waiting");
  const [data, setData] = useState<ListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/hotel/payment-confirmations?slug=${encodeURIComponent(slug)}&filter=${filter}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error ?? "Could not load payments.");
        return;
      }
      setError(null);
      setData(json as ListResponse);
    } catch {
      setError("Could not reach the server. Showing the last list.");
    }
  }, [slug, filter]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(t);
  }, [load]);

  async function act(id: string, action: "confirm" | "reject" | "settle", why?: string) {
    setBusy(id);
    try {
      const res = await fetch(`/api/hotel/payment-confirmations/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, action, reason: why }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toastError(json.error ?? "Could not save that.");
        return;
      }
      if (action === "confirm") toastSuccess("Payment confirmed.");
      else if (action === "reject") toastSuccess(json.reversed ? "Payment rejected. The bill owes it again." : "Payment rejected.");
      else toastSuccess("Marked settled.");
      setRejecting(null);
      setReason("");
      await load();
    } finally {
      setBusy(null);
    }
  }

  const items = data?.items ?? [];
  const canConfirm = data?.canConfirm ?? false;

  return (
    <HmsPage wide>
      <HmsPageHeader
        eyebrow="Accounts"
        meaning="money"
        title="Awaiting confirmation"
        description="Transfers and other payments the desk took. Check each one reached the hotel's account, then confirm it or reject it with a reason."
      />
      <AccountsSubNav slug={slug} canAccessAllDepartments={canAccessAllDepartments} />

      {data && !data.ready ? (
        <HmsWarning title="Not set up yet">The database update for payment confirmation hasn&apos;t been run, so there is nothing to show.</HmsWarning>
      ) : null}
      {error ? <HmsWarning>{error}</HmsWarning> : null}
      {data && !canConfirm ? (
        <HmsWarning>You can see this list, but only the people the hotel chose in Settings can confirm or reject payments.</HmsWarning>
      ) : null}

      <div role="tablist" aria-label="Show" className="flex flex-wrap gap-2">
        {INBOX_FILTERS.map((f) => {
          // No number until the list has loaded, so a tab never claims 0 it hasn't counted.
          const n = data ? data.counts[f] : "…";
          const on = f === filter;
          return (
            <button
              key={f}
              role="tab"
              aria-selected={on}
              onClick={() => setFilter(f)}
              className={`rounded-full border px-4 py-1.5 text-sm font-medium ${on ? "border-xyvoo-blue-deep bg-xyvoo-blue-deep text-white" : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"}`}
            >
              {INBOX_FILTER_LABEL[f]}
              {f !== "confirmed" ? <span className="ml-2 tabular-nums">{n}</span> : null}
            </button>
          );
        })}
      </div>

      <HmsCard id="confirmations-list" title={INBOX_FILTER_LABEL[filter]} icon={Inbox} meaning="money" flush>
        {!data ? (
          <p className="px-5 py-6 text-sm text-slate-600">Loading…</p>
        ) : items.length === 0 ? (
          <HmsEmptyState bare art="page" meaning="money" title="Nothing here" description="New payments show up here on their own." />
        ) : (
          <ul className="divide-y divide-slate-200">
            {items.map((it) => (
              <li key={it.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="text-lg font-semibold tabular-nums text-slate-900">{money(it.amount)}</span>
                    <span className="text-sm font-medium text-slate-700">{CONFIRM_METHOD_LABEL[it.method]}</span>
                    <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${STATE_STYLE[it.state] ?? ""}`}>
                      {it.state === "rejected" && it.settledAt
                        ? "Rejected, settled"
                        : it.state === "awaiting" && it.mode !== "before"
                          ? // Nobody is held for it, so it sits under Unconfirmed, not Waiting.
                            "Not confirmed yet"
                          : CONFIRM_STATE_LABEL[it.state]}
                    </span>
                    {it.mode === "before" ? <span className="text-xs font-medium text-amber-800">Guest held for this</span> : null}
                  </p>
                  <p className="text-sm text-slate-700">
                    {[it.guestName, it.roomCode ? `Room ${it.roomCode}` : null, it.confirmationCode].filter(Boolean).join(" · ") || "No guest named"}
                    {" · "}
                    {CONFIRM_PLACE_LABEL[basePlace(it.place)] ?? it.place}
                  </p>
                  <p className="text-sm text-slate-600">
                    Taken by {it.askedBy ?? "someone"} · {it.ago}
                    {it.reference ? ` · Ref ${it.reference}` : ""}
                  </p>
                  {it.fallbackUsed ? (
                    <p className="flex items-center gap-1.5 text-sm text-orange-800">
                      <CircleAlert className="h-4 w-4" aria-hidden />
                      {FALLBACK_LABEL[it.fallbackUsed]}
                      {it.fallbackBy ? ` (${it.fallbackBy})` : ""}
                    </p>
                  ) : null}
                  {it.decidedAt ? (
                    <p className="text-sm text-slate-600">
                      {it.state === "rejected" ? "Rejected" : "Confirmed"} by {it.decidedBy ?? "someone"} · {formatDateTime(it.decidedAt)}
                      {it.reason ? ` · “${it.reason}”` : ""}
                      {it.reversed ? " · taken off the bill" : ""}
                    </p>
                  ) : null}
                </div>

                {canConfirm ? (
                  <div className="flex shrink-0 flex-col gap-2 sm:items-end">
                    {it.state === "awaiting" || it.state === "pending_fallback" ? (
                      rejecting === it.id ? (
                        <form
                          className="flex w-full flex-col gap-2 sm:w-72"
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (reason.trim()) void act(it.id, "reject", reason.trim());
                          }}
                        >
                          <label className="text-sm font-medium text-slate-800" htmlFor={`reason-${it.id}`}>
                            Why reject it?
                          </label>
                          <input
                            id={`reason-${it.id}`}
                            className={hmsInput}
                            value={reason}
                            maxLength={300}
                            autoFocus
                            placeholder="e.g. Not in the bank statement"
                            onChange={(e) => setReason(e.target.value)}
                          />
                          <div className="flex gap-2">
                            <button type="submit" className={hmsButton.danger} disabled={!reason.trim() || busy === it.id}>
                              Reject payment
                            </button>
                            <button type="button" className={hmsButton.small} onClick={() => setRejecting(null)}>
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : (
                        <div className="flex gap-2">
                          <button className={hmsButton.primary} disabled={busy === it.id} onClick={() => void act(it.id, "confirm")}>
                            <BadgeCheck className="h-4 w-4" aria-hidden />
                            Confirm
                          </button>
                          <button
                            className={hmsButton.secondary}
                            disabled={busy === it.id}
                            onClick={() => {
                              setRejecting(it.id);
                              setReason("");
                            }}
                          >
                            Reject
                          </button>
                        </div>
                      )
                    ) : it.state === "rejected" && !it.settledAt ? (
                      <button className={hmsButton.small} disabled={busy === it.id} onClick={() => void act(it.id, "settle")}>
                        Mark settled
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </HmsCard>
    </HmsPage>
  );
}
