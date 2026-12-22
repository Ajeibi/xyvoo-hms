"use client";

import { useId, useState } from "react";
import { hmsInput } from "@/components/hms/hms-ui";
import { PosTerminalSelect } from "@/components/hms/frontdesk/PosTerminalSelect";
import { CHECKIN_PAY_METHODS, CHECKIN_PAY_METHOD_LABEL, type CheckInPayMethod, type CheckInPayment } from "@/lib/hms/checkin-payment-shared";

/**
 * An optional deposit taken at the desk while checking the guest in. It is recorded on the new bill in the
 * same step (the HMS only records it: the money is taken at the till, on the card machine or by transfer).
 */
export function CheckInDepositFieldset({ slug, currency }: { slug: string; currency: string }) {
  const ids = useId();
  const [method, setMethod] = useState<CheckInPayMethod>("cash");
  const [terminalId, setTerminalId] = useState("");

  return (
    <fieldset className="space-y-3 rounded-xl border border-slate-200 p-3 text-sm">
      <legend className="px-1 font-medium text-slate-900">Deposit taken now (optional)</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor={`${ids}-amount`} className="mb-1 block font-medium text-slate-800">
            Amount ({currency})
          </label>
          <input id={`${ids}-amount`} name="depositAmount" inputMode="decimal" placeholder="0" className={hmsInput} />
        </div>
        <div>
          <label htmlFor={`${ids}-method`} className="mb-1 block font-medium text-slate-800">
            Paid by
          </label>
          <select
            id={`${ids}-method`}
            name="depositMethod"
            value={method}
            onChange={(e) => setMethod(e.target.value as CheckInPayMethod)}
            className={hmsInput}
          >
            {CHECKIN_PAY_METHODS.map((m) => (
              <option key={m} value={m}>
                {CHECKIN_PAY_METHOD_LABEL[m]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${ids}-ref`} className="mb-1 block font-medium text-slate-800">
            Reference (optional)
          </label>
          <input id={`${ids}-ref`} name="depositReference" maxLength={120} className={hmsInput} />
        </div>
      </div>
      <PosTerminalSelect slug={slug} method={method} value={terminalId} onChange={setTerminalId} id={`${ids}-terminal`} />
      <input type="hidden" name="depositTerminalId" value={method === "pos" ? terminalId : ""} />
      <p className="text-xs text-slate-600">
        Recorded on the guest&apos;s bill when they check in. Take the money first; the HMS only records it.
      </p>
    </fieldset>
  );
}

/** The deposit typed on the form, as the check-in route takes it; undefined when none was entered. */
export function depositFromForm(form: FormData): CheckInPayment | undefined {
  const amount = Number(String(form.get("depositAmount") ?? "").replace(/,/g, "").trim());
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const method = String(form.get("depositMethod") ?? "cash") as CheckInPayMethod;
  const reference = String(form.get("depositReference") ?? "").trim();
  const terminal = String(form.get("depositTerminalId") ?? "").trim();
  return {
    amount: Math.round(amount * 100) / 100,
    method: CHECKIN_PAY_METHODS.includes(method) ? method : "cash",
    reference: reference || undefined,
    posTerminalId: method === "pos" ? terminal || null : null,
  };
}
