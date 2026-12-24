import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CalendarDays, ClipboardList, Filter, ShieldAlert, ShieldCheck, Users } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsCard, HmsEmptyState, HmsPage, HmsPageHeader, HmsStatStrip, HmsStatTile, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTimeZone, hotelLocalDate, zonedDayBounds } from "@/lib/hms/business-date";
import { DEFAULT_FB_TIME_ZONE } from "@/lib/hms/fb-price-rules";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getDepartmentLoginsForTenant } from "@/lib/hms/department-logins";
import { CREATABLE_DEPARTMENT_ROLES } from "@/lib/hms/role-sections";
import { loadOutlets, outletInfos } from "@/lib/hms/outlets";
import { departmentLabel, outletKey, type OutletInfo } from "@/lib/hms/outlet-keys";
import { settingSummary } from "@/lib/hms/settings-audit";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { ROOM_ORDER_ABUSE_ACTIONS, ROOM_ORDER_ACTION_LABELS, roomOrderAuditDetail } from "@/lib/hms/room-orders/abuse";

export const metadata: Metadata = { title: "Activity" };

type Row = {
  id: string;
  created_at: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  actor_user_id: string | null;
  actor_name?: string | null;
  approver_name?: string | null;
  department?: string | null;
  device?: string | null;
  after_state: Record<string, unknown> | null;
};

const plainLabel = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const label = (s: string) => ROOM_ORDER_ACTION_LABELS[s] ?? plainLabel(s);
const ENTITY_LABELS: Record<string, string> = { room_unit: "Room", fb_order: "Order", room_order: "Room ordering" };
const entityLabel = (s: string) => ENTITY_LABELS[s] ?? plainLabel(s);

/** Who did what, when, and who approved it. Owners and admins see everyone; a head of department their own department. */
export default async function ActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" && sp[k] ? (sp[k] as string) : "");
  const access = await getHmsAccessContext(slug);
  if (access.userId && access.staffLevel === "staff" && !access.canAccessAllDepartments) redirect(access.homePath);

  const tenant = await getHotelTenantBySlug(slug);
  const isAdmin = access.canAccessAllDepartments;
  // A head of department only ever sees their own department, whatever the address says.
  const department = isAdmin ? one("department") : (access.departmentRole ?? "");
  const person = one("person");
  const action = one("action");
  // "Abuse checks": room ordering locks and rate-limit hits together (owners and admins only).
  const abuse = isAdmin && one("abuse") === "1";
  const day = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(one(k)) ? one(k) : "");
  const from = day("from");
  const to = day("to");

  let rows: Row[] = [];
  let actions: string[] = [];
  let timeZone = DEFAULT_FB_TIME_ZONE;
  let people: { userId: string; fullName: string; departmentRole: string }[] = [];
  let outlets: OutletInfo[] = [];
  let abuseWeek = 0;
  if (tenant) {
    outlets = outletInfos(await loadOutlets(tenant.id));
    const service = createServerSupabaseClient();
    timeZone = await getHotelTimeZone(service, tenant.id);
    const logins = await getDepartmentLoginsForTenant(tenant.id, { includeSuspended: true });
    people = logins.filter((l) => isAdmin || access.departmentRoles.includes(l.departmentRole));

    const build = (columns: string, byDepartment: boolean) => {
      let q = service.schema("hotel").from("audit_logs").select(columns).eq("tenant_id", tenant.id);
      // Rows keep the department they were done in; a head of a merged department sees every department they hold.
      if (byDepartment && !isAdmin && access.departmentRoles.length > 1) q = q.in("department", access.departmentRoles);
      else if (byDepartment && department) q = q.eq("department", department);
      if (person) q = q.eq("actor_user_id", person);
      if (abuse) q = q.in("action", [...ROOM_ORDER_ABUSE_ACTIONS]);
      else if (action) q = q.eq("action", action);
      // The dates are days at the hotel, not UTC days.
      if (from) q = q.gte("created_at", zonedDayBounds(from, timeZone).start);
      if (to) q = q.lt("created_at", zonedDayBounds(to, timeZone).end);
      return q.order("created_at", { ascending: false }).limit(200);
    };
    const full = await build(
      "id, created_at, action, entity_type, entity_id, actor_user_id, actor_name, approver_name, department, device, after_state",
      true,
    );
    if (!full.error) rows = (full.data ?? []) as unknown as Row[];
    else if (isAdmin) {
      // Before the activity-log migration: the original columns only (a head of department sees nothing until it runs).
      const legacy = await build("id, created_at, action, entity_type, entity_id, actor_user_id, after_state", false);
      rows = (legacy.data ?? []) as unknown as Row[];
    }
    const recent = await service
      .schema("hotel")
      .from("audit_logs")
      .select("action")
      .eq("tenant_id", tenant.id)
      .order("created_at", { ascending: false })
      .limit(1000);
    actions = [...new Set((recent.data ?? []).map((r) => r.action as string))].sort();
    if (isAdmin) {
      const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
      const { count } = await service
        .schema("hotel")
        .from("audit_logs")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenant.id)
        .in("action", [...ROOM_ORDER_ABUSE_ACTIONS])
        .gte("created_at", since);
      abuseWeek = count ?? 0;
    }
  }
  const nameOf = new Map(people.map((p) => [p.userId, p.fullName]));
  const who = (r: Row) =>
    r.actor_name ||
    (r.actor_user_id ? nameOf.get(r.actor_user_id) : null) ||
    (r.after_state?._actor_name as string | undefined) ||
    (!r.actor_user_id && r.action === "room_order_placed" ? "Guest (in-room ordering)" : "") ||
    (!r.actor_user_id && (ROOM_ORDER_ABUSE_ACTIONS as readonly string[]).includes(r.action) ? "Unknown visitor" : "") ||
    "";
  const approver = (r: Row) => r.approver_name || (r.after_state?._approver_name as string | undefined) || "";
  const today = hotelLocalDate(new Date(), timeZone);
  const todayCount = rows.filter((r) => hotelLocalDate(new Date(r.created_at), timeZone) === today).length;
  const peopleCount = new Set(rows.map(who).filter(Boolean)).size;
  const approvals = rows.filter((r) => approver(r)).length;
  const filtered = Boolean(person || action || abuse || from || to || (isAdmin && department));
  const initials = (name: string) =>
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("");

  return (
    <HMSLayout slug={slug} requiredSection="activity">
      <HmsPage wide>
        <HmsPageHeader
          eyebrow={isAdmin ? "Hotel" : access.roleLabel}
          meaning="team"
          title="Activity"
          description="Who did what, when, and who approved it."
        />
        <HmsStatStrip label="Activity at a glance">
          <HmsStatTile label="Actions shown" value={rows.length} hint={rows.length === 200 ? "The latest 200. Filter to see older ones." : filtered ? "Matching your filters" : "Newest first"} icon={ClipboardList} meaning="team" />
          <HmsStatTile label="Today" value={todayCount} hint="Actions taken since midnight" icon={CalendarDays} meaning="guests" />
          <HmsStatTile label="People" value={peopleCount} hint="Different people in this list" icon={Users} meaning="care" />
          <HmsStatTile label="Approved by a manager" value={approvals} hint="Voids, refunds and discounts signed off" icon={ShieldCheck} meaning="money" />
          {isAdmin ? (
            <HmsStatTile
              label="Room ordering alerts"
              value={abuseWeek}
              hint="Locked rooms and rate-limit hits, last 7 days"
              icon={ShieldAlert}
              meaning="care"
            />
          ) : null}
        </HmsStatStrip>
        {isAdmin ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-slate-600">Abuse checks:</span>
            {abuse ? (
              <a href={`/hms/${slug}/activity`} className={hmsButton.secondary}>
                Show everything
              </a>
            ) : (
              <a href={`/hms/${slug}/activity?abuse=1`} className={hmsButton.secondary}>
                Locked rooms and rate-limit hits
              </a>
            )}
          </div>
        ) : null}
        <HmsCard title="Filter" icon={Filter} meaning="team">
        <form method="get" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <label className="text-sm">
            <span className="mb-1 block font-medium text-slate-700">Person</span>
            <select name="person" defaultValue={person} className={hmsInput}>
              <option value="">Everyone</option>
              {people.map((p) => (
                <option key={p.userId} value={p.userId}>
                  {p.fullName}
                </option>
              ))}
            </select>
          </label>
          {isAdmin ? (
            <label className="text-sm">
              <span className="mb-1 block font-medium text-slate-700">Department</span>
              <select name="department" defaultValue={department} className={hmsInput}>
                <option value="">All</option>
                {[...CREATABLE_DEPARTMENT_ROLES, ...outlets.map((o) => outletKey(o.id))].map((d) => (
                  <option key={d} value={d}>
                    {departmentLabel(d, outlets)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="text-sm">
            <span className="mb-1 block font-medium text-slate-700">Action</span>
            <select name="action" defaultValue={action} className={hmsInput}>
              <option value="">All</option>
              {actions.map((a) => (
                <option key={a} value={a}>
                  {label(a)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block font-medium text-slate-700">From</span>
            <input type="date" name="from" defaultValue={from} className={hmsInput} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block font-medium text-slate-700">To</span>
            <input type="date" name="to" defaultValue={to} className={hmsInput} />
          </label>
          <div className="flex items-end gap-2">
            <button type="submit" className={hmsButton.primary}>
              Filter
            </button>
            <a href={`/hms/${slug}/activity`} className={hmsButton.secondary}>
              Clear
            </a>
          </div>
        </form>
        </HmsCard>

        {rows.length === 0 ? (
          <HmsEmptyState icon={ClipboardList} meaning="team" title="Nothing logged yet" description="Actions your team takes will appear here as they happen." />
        ) : (
          <HmsCard flush title="Log" description={`${rows.length} ${rows.length === 1 ? "action" : "actions"}, newest first.`} icon={ClipboardList} meaning="team">
            <div className="overflow-x-auto">
              <table data-stack className="w-full min-w-[720px] text-sm">
                <caption className="sr-only">Recent activity, newest first</caption>
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-left">
                    {["When", "Who", "Department", "What", "Approved by"].map((h) => (
                      <th key={h} scope="col" className="px-4 py-3 font-semibold text-slate-700">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td data-label="When" className="whitespace-nowrap px-4 py-2.5 text-slate-700">
                        {new Date(r.created_at).toLocaleString("en-GB", { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                      </td>
                      <td data-label="Who" className="px-4 py-2.5 font-medium text-slate-900">
                        {who(r) ? (
                          <span className="inline-flex items-center gap-2">
                            <span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-100">
                              {initials(who(r))}
                            </span>
                            {who(r)}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td data-label="Department" className="px-4 py-2.5 text-slate-700">{r.department ? departmentLabel(r.department, outlets) : "—"}</td>
                      <td data-label="What" className="px-4 py-2.5 text-slate-900">
                        <span className="font-medium">{label(r.action)}</span>
                        <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{entityLabel(r.entity_type)}</span>
                        {settingSummary(r.after_state) ? (
                          <span className="mt-0.5 block text-xs text-slate-600">{settingSummary(r.after_state)}</span>
                        ) : null}
                        {roomOrderAuditDetail(r.action, r.after_state) ? (
                          <span className="mt-0.5 block text-xs text-slate-600">{roomOrderAuditDetail(r.action, r.after_state)}</span>
                        ) : null}
                      </td>
                      <td data-label="Approved by" className="px-4 py-2.5 text-slate-700">
                        {approver(r) || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </HmsCard>
        )}
      </HmsPage>
    </HMSLayout>
  );
}
