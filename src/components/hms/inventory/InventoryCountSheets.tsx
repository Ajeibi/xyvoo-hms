"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, ClipboardList } from "lucide-react";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { HmsCard, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { NotSentYet, SavedCopyBanner } from "@/components/hms/pwa/offline/SavedCopyBanner";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { useInventoryAction } from "@/components/hms/inventory/useInventoryAction";
import type { useLocalSheets } from "@/components/hms/inventory/useLocalSheets";
import {
  countSheetAction,
  lineDifference,
  setTally,
  sheetItems,
  sheetProgress,
  sheetState,
  type LocalSheet,
} from "@/lib/hms/pwa/offline/inventory-actions";

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500";
const tallyInput = hmsInput.replace("w-full ", "w-28 ").replace("py-2.5", "py-1.5").replace("px-4", "px-3");

const STATE_LABEL = {
  draft: ["Counting on this device", "amber"],
  waiting: ["Not sent yet", "amber"],
  review: ["Needs a look", "red"],
  sent: ["Sent", "green"],
} as const;

/**
 * Count sheets kept on this device. A sheet is opened for an open count (or started with no signal), the tallies
 * are typed in with the stock level seen next to each, and saving sends both. If stock moved in between, the server
 * keeps the tally but flags that line for review instead of overwriting anything.
 */
export function InventoryCountSheets({ slug, local }: { slug: string; local: ReturnType<typeof useLocalSheets> }) {
  const router = useRouter();
  const { state } = useOffline();
  const run = useInventoryAction(slug);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<Record<string, string>>({});
  const handled = useRef(new Set<string>());
  const { sheets, saved, update, remove } = local;

  // A sheet the server has taken is cleared from the device and the page shows the real count.
  useEffect(() => {
    for (const s of sheets) {
      if (sheetState(s, state.items) === "sent" && !handled.current.has(s.ref)) {
        handled.current.add(s.ref);
        remove(s.ref);
        toastSuccess("Count sent", `${s.locationName} is saved. Lines where stock moved are marked for review.`);
        router.refresh();
      }
    }
  }, [sheets, state.items, remove, router]);

  if (!sheets.length) return null;

  async function submit(sheet: LocalSheet, complete: boolean) {
    const progress = sheetProgress(sheet);
    if (progress.counted === 0) {
      toastError("Nothing counted yet", "Type at least one figure first.");
      return;
    }
    setBusy(sheet.ref);
    setMessage((m) => ({ ...m, [sheet.ref]: "" }));
    try {
      const result = await run(countSheetAction(sheet, complete));
      if (result.kind === "sent") {
        handled.current.add(sheet.ref);
        remove(sheet.ref);
        const flagged = Number(result.data.flagged ?? 0);
        toastSuccess(complete ? "Count finished" : "Tallies saved", flagged ? `${flagged} ${flagged === 1 ? "line needs" : "lines need"} review before posting.` : undefined);
        router.refresh();
      } else if (result.kind === "queued") {
        update(sheet.ref, (s) => ({ ...s, submittedAt: Date.now() }));
        toastSuccess("Saved on this device", "It will be sent when the connection is back. Nothing is posted to stock until a person posts the count online.");
      } else {
        setMessage((m) => ({ ...m, [sheet.ref]: result.message }));
        toastError(result.kind === "conflict" ? "This count has moved on" : "Could not save the count", result.message);
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <HmsCard
      id="inventory-count-sheets"
      title="Counting on this device"
      description="These tallies are saved on this device as you type. Saving sends each figure with the stock level you saw, so any line where stock moved is marked for review, not overwritten."
      icon={ClipboardList}
      meaning="stock"
    >
      {saved ? <SavedCopyBanner fetchedAt={saved.fetchedAt} /> : null}
      <ul className="mt-3 space-y-4">
        {sheets.map((sheet) => {
          const st = sheetState(sheet, state.items);
          const progress = sheetProgress(sheet);
          const locked = st === "waiting" || st === "sent";
          const [label, tone] = STATE_LABEL[st];
          const review = sheetItems(sheet, state.items).find((i) => i.state === "needs-review" || i.state === "failed");
          return (
            <li key={sheet.ref} className="rounded-2xl border border-slate-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
                <div>
                  <p className="font-semibold text-slate-900">
                    {sheet.locationName}
                    {st === "waiting" ? <NotSentYet /> : null}
                  </p>
                  <p className="text-xs text-slate-600">
                    {progress.counted} of {progress.total} counted &middot; started {new Date(sheet.startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    {sheet.countId ? " · open count" : " · new count"}
                  </p>
                </div>
                <HmsPill tone={tone}>{label}</HmsPill>
              </div>

              {review?.message || message[sheet.ref] ? (
                <p role="alert" className="mx-4 mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900">
                  {message[sheet.ref] || review?.message}
                </p>
              ) : null}

              <div className="overflow-x-auto px-2 py-2">
                <table className="w-full min-w-120 text-left text-sm">
                  <thead className="text-sm font-medium text-slate-600">
                    <tr className="border-b border-slate-100">
                      <th scope="col" className="px-3 py-2">Item</th>
                      <th scope="col" className="px-3 py-2 text-right">Seen on screen</th>
                      <th scope="col" className="px-3 py-2">Counted</th>
                      <th scope="col" className="px-3 py-2 text-right">Difference</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sheet.lines.map((line) => {
                      const diff = lineDifference(line);
                      return (
                        <tr key={line.itemId} className="border-t border-slate-100">
                          <td className="px-3 py-2">
                            <p className="font-medium text-slate-900">{line.name}</p>
                            <p className="text-xs text-slate-600">{line.sku}</p>
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                            {line.seenQty} {line.unit}
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="any"
                              aria-label={`Counted quantity for ${line.name}`}
                              className={`${tallyInput} disabled:bg-slate-50 disabled:text-slate-600`}
                              disabled={locked}
                              value={line.counted}
                              onChange={(e) => update(sheet.ref, (s) => setTally(s, line.itemId, e.target.value))}
                            />
                          </td>
                          <td className={`px-3 py-2 text-right tabular-nums ${diff ? "font-semibold text-rose-700" : "text-slate-600"}`}>
                            {diff == null ? (
                              <span aria-label="Not counted yet">—</span>
                            ) : diff ? (
                              <span className="inline-flex items-center justify-end gap-1">
                                <CircleAlert className="h-3.5 w-3.5" aria-hidden />
                                {diff > 0 ? `+${diff}` : diff}
                              </span>
                            ) : (
                              0
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 px-4 py-3">
                <button type="button" className={`${hmsButton.secondary} ${focusRing}`} disabled={busy === sheet.ref || st === "sent"} onClick={() => remove(sheet.ref)}>
                  {st === "waiting" ? "Remove from this screen" : "Discard sheet"}
                </button>
                {!locked ? (
                  <>
                    <button type="button" className={`${hmsButton.secondary} ${focusRing}`} disabled={busy === sheet.ref} onClick={() => void submit(sheet, false)}>
                      Save tallies
                    </button>
                    <button type="button" className={`${hmsButton.primary} ${focusRing}`} disabled={busy === sheet.ref} onClick={() => void submit(sheet, true)}>
                      Finish count
                    </button>
                  </>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </HmsCard>
  );
}
