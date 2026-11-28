"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CircleAlert, LifeBuoy, Trash2, X } from "lucide-react";

type Props = {
  tenantId: string;
  name: string;
  slug: string;
  product: "hotel" | "store";
  canSupport: boolean;
  canDelete: boolean;
};

const INPUT = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800 placeholder-slate-400 focus:border-blue-500/40 focus:outline-none focus:ring-2 focus:ring-blue-500/20";

/** Open as support (admins and owners) and delete (owners) for one hotel or store. */
export default function TenantActions({ tenantId, name, slug, product, canSupport, canDelete }: Props) {
  const router = useRouter();
  const [panel, setPanel] = useState<"support" | "delete" | null>(null);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!canSupport && !canDelete) return null;

  const open = (which: "support" | "delete") => {
    setPanel(which);
    setError("");
  };

  const startSupport = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/platform/tenants/${tenantId}/support`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Could not open support access.");
        return;
      }
      window.location.assign(data.redirectTo);
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/platform/tenants/${tenantId}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Could not delete this tenant.");
        return;
      }
      router.replace(`/admin/tenants?product=${product}`);
      router.refresh();
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-6 space-y-4">
      <div className="flex flex-wrap gap-3">
        {canSupport ? (
          <button
            type="button"
            onClick={() => open("support")}
            className="flex cursor-pointer items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-blue-700"
          >
            <LifeBuoy className="h-4 w-4" aria-hidden /> Open as support
          </button>
        ) : null}
        {canDelete ? (
          <button
            type="button"
            onClick={() => open("delete")}
            className="flex cursor-pointer items-center gap-2 rounded-lg border border-red-200 bg-white px-4 py-2.5 text-sm font-medium text-red-600 hover:bg-red-50"
          >
            <Trash2 className="h-4 w-4" aria-hidden /> Delete {product === "hotel" ? "hotel" : "store"}
          </button>
        ) : null}
      </div>

      {panel === "support" ? (
        <form onSubmit={startSupport} className="rounded-xl border border-blue-200 bg-blue-50/50 p-5">
          <PanelHeader title={`Open ${name} as support`} onClose={() => setPanel(null)} />
          <p className="mt-1 text-sm text-slate-600">
            You get admin access to this {product === "hotel" ? "hotel's HMS" : "store's dashboard"} for 60 minutes. A banner shows while you&apos;re in, and
            everything you do is logged under your own name.
          </p>
          <label htmlFor="support-reason" className="mt-4 block text-xs font-medium text-slate-600">
            Why do you need access?
          </label>
          <textarea
            id="support-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            required
            minLength={5}
            maxLength={300}
            placeholder="e.g. Owner asked us to fix their room rates (call on 28 Nov)"
            className={`${INPUT} mt-1.5`}
          />
          <ErrorLine message={error} />
          <button
            type="submit"
            disabled={busy || reason.trim().length < 5}
            className="mt-4 flex cursor-pointer items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <LifeBuoy className="h-4 w-4" aria-hidden /> {busy ? "Opening…" : "Open as support"}
          </button>
        </form>
      ) : null}

      {panel === "delete" ? (
        <form onSubmit={remove} className="rounded-xl border border-red-200 bg-red-50/60 p-5">
          <PanelHeader title={`Delete ${name}`} onClose={() => setPanel(null)} danger />
          <div className="mt-2 flex gap-2 text-sm text-red-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden />
            <p>
              This permanently deletes the {product === "hotel" ? "hotel" : "store"} and everything in it
              {product === "hotel" ? " (rooms, bookings, guests, accounts, staff)" : " (products, orders, customers, website)"}. Logins that belong only
              to it are deleted too. It can&apos;t be undone.
            </p>
          </div>
          <label htmlFor="delete-confirm" className="mt-4 block text-xs font-medium text-slate-700">
            Type <span className="font-mono font-semibold">{slug}</span> to confirm
          </label>
          <input
            id="delete-confirm"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className={`${INPUT} mt-1.5 font-mono`}
          />
          <ErrorLine message={error} />
          <button
            type="submit"
            disabled={busy || confirm.trim().toLowerCase() !== slug.toLowerCase()}
            className="mt-4 flex cursor-pointer items-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Trash2 className="h-4 w-4" aria-hidden /> {busy ? "Deleting…" : "Delete permanently"}
          </button>
        </form>
      ) : null}
    </section>
  );
}

function PanelHeader({ title, onClose, danger }: { title: string; onClose: () => void; danger?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <h2 className={`text-base font-semibold ${danger ? "text-red-800" : "text-slate-900"}`}>{title}</h2>
      <button type="button" onClick={onClose} aria-label="Close" className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-slate-500 hover:bg-white/70">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

function ErrorLine({ message }: { message: string }) {
  if (!message) return null;
  return (
    <p role="alert" className="mt-3 flex gap-2 text-sm text-red-700">
      <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      {message}
    </p>
  );
}
