"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { formatPricingAmount } from "@/lib/hms/room-pricing";
import { BarChart3, Clock3, HandCoins, LayoutDashboard, ReceiptText, Scale, Settings, type LucideIcon } from "lucide-react";
import { hmsInput } from "@/components/hms/hms-ui";
import { HMS_MEANING, type HmsMeaning } from "@/components/hms/meaning";
import type { ReceiptRow } from "@/lib/hms/cashier/receipts";

/** Pieces every Cashier screen shares. Each screen is self-contained: nothing here knows which department mounts it. */

export const fmt = (amount: number | null | undefined, currency: string) => (amount == null ? "–" : formatPricingAmount(amount, currency));

export const METHOD_LABEL: Record<string, string> = { cash: "Cash", pos: "Card machine", card: "Card machine", transfer: "Bank transfer", direct_bill: "On account" };

export function dateTime(iso: string | null | undefined) {
  if (!iso) return "";
  return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Calls a Cashier route; returns the error text (null on success) and the data. */
export async function cashierApi<T = Record<string, unknown>>(url: string, method: "GET" | "POST" | "PUT", body?: Record<string, unknown>): Promise<{ error: string | null; data: T | null; requiresPin?: boolean; status: number }> {
  try {
    const res = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
    const json = (await res.json().catch(() => ({}))) as T & { error?: string; requiresPin?: boolean };
    if (!res.ok) return { error: json.error ?? "Something went wrong. Try again.", data: json, requiresPin: json.requiresPin, status: res.status };
    return { error: null, data: json, status: res.status };
  } catch {
    return { error: "Couldn't reach the server. Check your connection and try again.", data: null, status: 0 };
  }
}

/** A fresh reference each time a form opens, so a double click or a retry is recognised as the same payment. */
export function useClientRef(open: boolean) {
  const ref = useRef("");
  const [value, setValue] = useState("");
  useEffect(() => {
    if (open) {
      ref.current = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setValue(ref.current);
    }
  }, [open]);
  return value;
}

type Tab = { label: string; suffix: string; section: string; icon: LucideIcon; meaning: HmsMeaning };
const TABS: Tab[] = [
  { label: "Overview", suffix: "", section: "cashier", icon: LayoutDashboard, meaning: "money" },
  { label: "Settle folios", suffix: "/folios", section: "cashier-folios", icon: HandCoins, meaning: "rooms" },
  { label: "Receipts", suffix: "/receipts", section: "cashier-receipts", icon: ReceiptText, meaning: "guests" },
  { label: "Shifts", suffix: "/shifts", section: "cashier-shifts", icon: Clock3, meaning: "team" },
  { label: "Reconciliation", suffix: "/reconciliation", section: "cashier-reconciliation", icon: Scale, meaning: "stock" },
  { label: "Reports", suffix: "/reports", section: "cashier-reports", icon: BarChart3, meaning: "food" },
  { label: "Settings", suffix: "/settings", section: "cashier-settings", icon: Settings, meaning: "neutral" },
];

/** The Cashier's page tabs. A tab only shows if the person's role holds its section, so another department given those sections gets the same tabs. */
export function CashierSubNav({ slug, sections }: { slug: string; sections: string[] }) {
  const pathname = usePathname();
  const base = `/hms/${slug}/cashier`;
  return (
    <nav aria-label="Cashier pages" className="-mx-3 flex gap-2 overflow-x-auto px-3 py-1 [scrollbar-width:none] sm:mx-0 sm:px-0 [&::-webkit-scrollbar]:hidden print:hidden">
      {TABS.filter((t) => sections.includes(t.section)).map((tab) => {
        const href = `${base}${tab.suffix}`;
        const active = tab.suffix === "" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
        const tone = HMS_MEANING[tab.meaning];
        const Icon = tab.icon;
        return (
          <Link
            key={tab.label}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3.5 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              active ? `${tone.tint} border-slate-300 font-semibold text-slate-900 shadow-sm` : `border-slate-200 bg-white text-slate-700 ${tone.hoverBorder} hover:text-slate-900`
            }`}
          >
            <span aria-hidden className={`flex h-6 w-6 items-center justify-center rounded-full ${tone.iconBox}`}>
              <Icon className="h-3.5 w-3.5" />
            </span>
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** A manager's PIN, asked for when an action needs approval. */
export function PinField({ id, value, onChange, label = "Manager PIN" }: { id: string; value: string; onChange: (v: string) => void; label?: string }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-800">
        {label}
      </label>
      <input id={id} type="password" inputMode="numeric" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 12))} className={hmsInput} placeholder="Manager keys in their PIN" />
    </div>
  );
}

const esc = (s: string | null | undefined) => (s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The receipt as a standalone printable page. A reprint carries a COPY mark, a cancelled receipt a VOID mark. */
export function receiptHtml(r: ReceiptRow, copy: boolean): string {
  const row = (k: string, v: string) => `<tr><td class="k">${esc(k)}</td><td class="v">${esc(v)}</td></tr>`;
  const mark = r.voidedAt ? `<div class="mark">VOID</div>` : copy ? `<div class="mark">COPY</div>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.receiptNo)}</title><style>
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;padding:24px;color:#0f172a}
  .r{max-width:360px;margin:0 auto;position:relative}
  h1{font-size:18px;margin:0 0 2px;text-align:center}.sub{text-align:center;color:#475569;font-size:12px;margin-bottom:12px}
  table{width:100%;border-collapse:collapse;font-size:13px}td{padding:4px 0;vertical-align:top}.k{color:#475569;width:42%}.v{text-align:right;font-weight:600}
  .amt td{border-top:1px dashed #94a3b8;border-bottom:1px dashed #94a3b8;font-size:16px;padding:8px 0}
  .foot{margin-top:14px;text-align:center;font-size:12px;color:#475569}.mark{position:absolute;top:40%;left:50%;transform:translate(-50%,-50%) rotate(-18deg);font-size:64px;font-weight:800;color:rgba(185,28,28,.28);border:6px solid rgba(185,28,28,.28);padding:0 16px;letter-spacing:6px}
  </style></head><body><div class="r">${mark}<h1>${esc(r.hotelName ?? "Receipt")}</h1><div class="sub">Receipt ${esc(r.receiptNo)}${copy ? " · COPY" : ""}</div>
  <table>${row("Date", dateTime(r.issuedAt))}${r.folioNumber ? row("Folio", r.folioNumber) : ""}${r.guestName ? row("Guest", r.guestName) : ""}${r.roomCode ? row("Room", r.roomCode) : ""}${r.summary ? `<tr><td colspan="2" style="padding:6px 0;font-size:12px;color:#475569">${esc(r.summary)}</td></tr>` : ""}
  ${row("Method", METHOD_LABEL[r.method] ?? r.method)}${r.reference ? row("Reference", r.reference) : ""}
  <tr class="amt"><td class="k">Amount</td><td class="v">${esc(formatPricingAmount(r.amount, r.currency))}</td></tr>
  ${r.tendered != null && r.changeGiven > 0 ? row("Cash received", formatPricingAmount(r.tendered, r.currency)) + row("Change given", formatPricingAmount(r.changeGiven, r.currency)) : ""}
  ${row("Cashier", r.cashierName ?? "")}${r.voidedAt ? row("Cancelled", `${dateTime(r.voidedAt)}: ${r.voidReason ?? ""}`) : ""}</table>
  ${r.note ? `<div class="foot">${esc(r.note)}</div>` : ""}<div class="foot">${esc(r.footer ?? "")}</div></div></body></html>`;
}

/** Opens the receipt in a print window (the browser's print dialog also saves it as a PDF). */
export function printReceiptHtml(html: string) {
  const w = window.open("", "_blank", "width=480,height=720");
  if (!w) return false;
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 250);
  return true;
}

export function downloadReceiptHtml(r: ReceiptRow, html: string) {
  const blob = new Blob([html], { type: "text/html" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${r.receiptNo}.html`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
