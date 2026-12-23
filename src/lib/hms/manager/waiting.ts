import type { SupabaseClient } from "@supabase/supabase-js";
import { lookupActorSnapshot } from "@/lib/hms/audit";
import { money, NOTICE_TYPES, SPEND_LABEL, type DetailRow } from "@/lib/hms/manager/rules";
import { listSpendRequests } from "@/lib/hms/manager/spend";

/** One thing waiting for the general manager, whichever record it comes from. */
export type WaitingItem = {
  type: "spend" | "purchase_order" | "vendor_bill";
  id: string;
  kind: string;
  title: string;
  amount: number;
  currency: string;
  detail: DetailRow[];
  by: string | null;
  at: string;
  /** Approved and being recorded: nothing to press. */
  busy?: boolean;
  /** Why the last try to record it failed. */
  error?: string | null;
};

export type Notice = { id: string; type: string; title: string; body: string; at: string };

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Everything waiting for the manager, oldest first: held spending, purchase orders and supplier bills. */
export async function listWaiting(service: SupabaseClient, tenantId: string): Promise<{ items: WaitingItem[]; ready: boolean }> {
  const h = service.schema("hotel");
  const [spend, orders, bills] = await Promise.all([
    listSpendRequests(service, tenantId),
    h.from("purchase_orders").select("id, po_number, vendor_id, department, currency, total, manual_reason, notes, created_by, created_at").eq("tenant_id", tenantId).eq("status", "pending_approval").order("created_at").limit(200),
    h.from("vendor_bills").select("id, bill_reference, vendor_id, department, currency, total, due_date, notes, created_by, created_at").eq("tenant_id", tenantId).eq("status", "pending_approval").order("created_at").limit(200),
  ]);
  if (orders.error || bills.error) throw new Error(orders.error?.message ?? bills.error?.message);
  const records: any[] = [...orders.data, ...bills.data];
  const poIds = orders.data.map((o) => o.id as string);
  const [vendors, lines, people] = await Promise.all([
    h.from("vendors").select("id, name").eq("tenant_id", tenantId).in("id", [...new Set(records.map((r) => r.vendor_id))]),
    poIds.length ? h.from("purchase_order_lines").select("*").in("po_id", poIds).limit(2000) : Promise.resolve({ data: [] as any[] }),
    Promise.all([...new Set(records.map((r) => r.created_by).filter(Boolean))].map(async (id) => [id, (await lookupActorSnapshot(service, tenantId, id).catch(() => null))?.name ?? null] as const)),
  ]);
  const vendor = new Map((vendors.data ?? []).map((v) => [v.id, v.name as string]));
  const person = new Map(people);
  const row = (label: string, value: unknown): DetailRow[] => (value ? [{ label, value: String(value) }] : []);

  const items: WaitingItem[] = [
    ...spend.open.map((s): WaitingItem => ({ type: "spend", id: s.id, kind: SPEND_LABEL[s.kind], title: s.title, amount: s.amount, currency: s.currency, detail: s.detail, by: s.requestedByName, at: s.createdAt, busy: s.status === "processing", error: s.error })),
    ...orders.data.map((o: any): WaitingItem => ({
      type: "purchase_order",
      id: o.id,
      kind: SPEND_LABEL.purchase_order,
      title: `${o.po_number} from ${vendor.get(o.vendor_id) ?? "a supplier"}`,
      amount: Number(o.total) || 0,
      currency: o.currency,
      detail: [
        ...((lines.data ?? []) as any[]).filter((l) => l.po_id === o.id).map((l) => ({ label: `${Number(l.quantity)} × ${l.description}`, value: money(Number(l.quantity) * (Number(l.unit_cost) || 0), o.currency) })),
        ...row("For", o.department),
        ...row("Reason", o.manual_reason),
        ...row("Note", o.notes),
      ],
      by: person.get(o.created_by) ?? null,
      at: o.created_at,
    })),
    ...bills.data.map((b: any): WaitingItem => ({
      type: "vendor_bill",
      id: b.id,
      kind: SPEND_LABEL.vendor_bill,
      title: `${b.bill_reference ? `Bill ${b.bill_reference}` : "Bill"} from ${vendor.get(b.vendor_id) ?? "a supplier"}`,
      amount: Number(b.total) || 0,
      currency: b.currency,
      detail: [...row("For", b.department), ...row("Due", b.due_date), ...row("Note", b.notes)],
      by: person.get(b.created_by) ?? null,
      at: b.created_at,
    })),
  ];
  return { items: items.sort((a, b) => a.at.localeCompare(b.at)), ready: spend.ready };
}

/** What happened in the last week that the manager should know about but doesn't have to decide. */
export async function listNotices(service: SupabaseClient, tenantId: string): Promise<Notice[]> {
  const { data } = await service
    .schema("hotel")
    .from("notifications")
    .select("id, type, title, body, created_at")
    .eq("tenant_id", tenantId)
    .in("type", [...NOTICE_TYPES])
    .gte("created_at", new Date(Date.now() - 7 * 86_400_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(200);
  return (data ?? []).map((n) => ({ id: n.id as string, type: n.type as string, title: n.title as string, body: n.body as string, at: n.created_at as string }));
}
