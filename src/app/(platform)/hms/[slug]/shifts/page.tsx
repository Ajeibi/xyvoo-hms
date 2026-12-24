import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AlertTriangle, Users } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsCard, HmsEmptyState, HmsPage, HmsPageHeader, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getHotelTimeZone } from "@/lib/hms/business-date";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { departmentsForRoles, SHIFT_DEPARTMENTS } from "@/lib/hms/shifts/departments";
import { listOpenDutyShifts, shiftLabel } from "@/lib/hms/shifts/duty";
import { loadShiftSettings } from "@/lib/hms/shifts/money-shift";
import { buildBoard } from "@/lib/hms/shifts/board";
import { describeActions, loadShiftHistory, totalsByPerson } from "@/lib/hms/shifts/history";
import { listDepartmentNotes } from "@/lib/hms/shifts/handover";
import { openFor, openTooLong } from "@/lib/hms/shifts/open-for";
import { ShiftSettingsForm } from "@/components/hms/shifts/ShiftSettingsForm";
import { FrontDeskShiftNotes } from "@/components/hms/frontdesk/board/FrontDeskShiftNotes";

export const metadata: Metadata = { title: "Shifts" };

const naira = (v: number) => `₦${v.toLocaleString("en-NG", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`;
const signed = (v: number) => (v === 0 ? "₦0" : `${v > 0 ? "+" : "−"}${naira(Math.abs(v))}`);
const END_LABEL: Record<string, string> = { normal: "Ended", auto_closed: "Auto-closed", manager_closed: "Closed by manager" };
const HOLDS: Record<string, string> = { drawer: "Drawer", till: "F&B till", pos: "Till" };
const DAYS = [1, 7, 14, 30];

/**
 * Shifts for managers: who is on now (with the cash each drawer or till should hold), each department's handover
 * notes, and shift history per department and per person (hours, what was done, money, variances). Owners and admins
 * see every department and change the settings; a head of department sees their own departments.
 */
export default async function ShiftsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const pick = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const access = await getHmsAccessContext(slug);
  if (!access.userId) redirect(access.homePath);
  if (access.staffLevel === "staff" && !access.canAccessAllDepartments) redirect(access.homePath);
  const tenant = await getHotelTenantBySlug(slug);
  const isAdmin = access.canAccessAllDepartments;

  let body = <HmsEmptyState icon={Users} title="Hotel not found" description="Check the address." />;
  if (tenant) {
    const service = createServerSupabaseClient();
    const mine: string[] = isAdmin ? SHIFT_DEPARTMENTS.map((d) => d.key) : departmentsForRoles(access.departmentRoles);
    // Points of sale belong to F&B for a head of department.
    const visibleDepts = isAdmin || mine.includes("fb") ? [...mine, "outlet"] : mine;
    const dept = visibleDepts.includes(pick("dept")) ? pick("dept") : "";
    const days = DAYS.includes(Number(pick("days"))) ? Number(pick("days")) : 7;
    const person = /^[0-9a-f-]{36}$/.test(pick("person")) ? pick("person") : "";
    const notesDept = SHIFT_DEPARTMENTS.some((d) => d.key === pick("notes") && mine.includes(d.key)) ? pick("notes") : (mine.includes("frontdesk") ? "frontdesk" : (mine[0] ?? "frontdesk"));

    const [settings, open, timeZone, history, notes] = await Promise.all([
      loadShiftSettings(service, tenant.id),
      listOpenDutyShifts(service, tenant.id),
      getHotelTimeZone(service, tenant.id).catch(() => "UTC"),
      loadShiftHistory(service, tenant.id, { departments: dept ? [dept] : isAdmin ? null : visibleDepts, userId: person || null, days, withMoney: true }),
      listDepartmentNotes(service, tenant.id, { departments: [notesDept], sinceDays: 7 }),
    ]);
    const visibleOpen = isAdmin ? open : open.filter((s) => visibleDepts.includes(s.department));
    const board = await buildBoard(service, tenant.id, visibleOpen, true);
    // Duty shifts end by themselves; a drawer or till stays open until someone counts it, so those are called out.
    const leftOpen = (p: { holds: string | null; startedAt: string }) => Boolean(p.holds) && openTooLong(p.startedAt, settings.autoCloseHours);
    const forgotten = board.flatMap((g) => g.people).filter(leftOpen);
    const thisYear = new Date().toLocaleDateString("en-GB", { timeZone, year: "numeric" });
    const people = totalsByPerson(history);
    const at = (iso: string) => {
      const year = new Date(iso).toLocaleDateString("en-GB", { timeZone, year: "numeric" }) === thisYear ? {} : ({ year: "numeric" } as const);
      return new Date(iso).toLocaleString("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", ...year, hour: "2-digit", minute: "2-digit" });
    };
    const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" });
    const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { timeZone });
    const link = (q: Record<string, string>) => {
      const all = { dept, days: String(days), person, notes: notesDept, ...q };
      const s = new URLSearchParams(Object.entries(all).filter(([, v]) => v));
      return `/hms/${slug}/shifts?${s.toString()}`;
    };
    const personName = person ? (history.find((h) => h.userId === person)?.userName ?? "This person") : null;

    body = (
      <>
        <HmsPageHeader eyebrow={access.roleLabel} title="Shifts" description="Who is on shift now, the notes each department leaves the next shift, and what every shift did." />

        <HmsCard
          title="Who's on now"
          description={visibleOpen.length ? `${visibleOpen.length} ${visibleOpen.length === 1 ? "person" : "people"} on shift. "Should hold" is for managers only: staff count their cash blind.` : undefined}
        >
          {forgotten.length > 0 ? (
            <div role="status" className="mb-4 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>
                {forgotten.length === 1 ? "1 drawer or till has" : `${forgotten.length} drawers or tills have`} been open longer than {settings.autoCloseHours} hours. Count the cash and close {forgotten.length === 1 ? "it" : "them"}: they never close by themselves.
              </p>
            </div>
          ) : null}
          {board.length === 0 ? (
            <p className="text-sm text-slate-600">Nobody is on shift right now.</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {board.map((g) => (
                <section key={g.department} className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
                  <h3 className="text-sm font-semibold text-slate-900">
                    {g.label} <span className="font-normal text-slate-500">· {g.people.length} on</span>
                  </h3>
                  <ul className="mt-3 space-y-2">
                    {g.people.map((p) => (
                      <li key={p.id} className={`rounded-lg border bg-white px-3 py-2 text-sm ${leftOpen(p) ? "border-amber-400" : "border-slate-200"}`}>
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <a href={link({ person: p.userId, dept: "" })} className="font-medium text-slate-900 hover:underline">
                            {p.userName ?? "Unnamed staff"}
                          </a>
                          <span className="text-xs text-slate-600">
                            since {at(p.startedAt)} ({openFor(p.startedAt)})
                          </span>
                        </div>
                        {leftOpen(p) ? <p className="mt-1 text-xs font-semibold text-amber-800">Left open: count and close it</p> : null}
                        {p.holds ? (
                          <p className="mt-1 text-xs text-slate-700">
                            Holds a {HOLDS[p.holds].toLowerCase()}
                            {p.shouldHold !== null ? (
                              <>
                                {" · should hold "}
                                <span className="font-semibold tabular-nums text-slate-900">{naira(p.shouldHold)}</span>
                              </>
                            ) : null}
                          </p>
                        ) : null}
                        {p.unplanned ? <p className="mt-1 text-xs text-amber-700">Unplanned: not on the rota</p> : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </HmsCard>

        {mine.length > 0 ? (
          <div className="space-y-3">
            <nav aria-label="Department notes" className="flex flex-wrap gap-2">
              {SHIFT_DEPARTMENTS.filter((d) => mine.includes(d.key)).map((d) => (
                <a
                  key={d.key}
                  href={`${link({ notes: d.key })}#shift-notes`}
                  aria-current={d.key === notesDept ? "page" : undefined}
                  className={`rounded-full border px-3 py-1 text-sm ${d.key === notesDept ? "border-blue-300 bg-blue-50 font-medium text-blue-800" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"}`}
                >
                  {d.label}
                </a>
              ))}
            </nav>
            <FrontDeskShiftNotes key={notesDept} slug={slug} notes={notes} department={notesDept} title={`${shiftLabel(notesDept)} handover notes`} sectionId="shift-notes" />
          </div>
        ) : null}

        <HmsCard
          title="Shift history"
          description={`${personName ? `${personName}'s shifts` : dept ? `${shiftLabel(dept)} shifts` : "Every shift"} started in the last ${days === 1 ? "day" : `${days} days`}: hours, what was done on each, and the cash counted.`}
        >
          <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
            <label className="text-sm">
              <span className="mb-1 block text-slate-600">Department</span>
              <select name="dept" defaultValue={dept} className={hmsInput}>
                <option value="">All departments</option>
                {visibleDepts.map((d) => (
                  <option key={d} value={d}>
                    {shiftLabel(d)}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-slate-600">Period</span>
              <select name="days" defaultValue={String(days)} className={hmsInput}>
                {DAYS.map((d) => (
                  <option key={d} value={d}>
                    {d === 1 ? "Last day" : `Last ${d} days`}
                  </option>
                ))}
              </select>
            </label>
            {person ? <input type="hidden" name="person" value={person} /> : null}
            <input type="hidden" name="notes" value={notesDept} />
            <button type="submit" className={hmsButton.secondary}>
              Show
            </button>
            {person ? (
              <a href={link({ person: "" })} className={hmsButton.quiet}>
                Everyone
              </a>
            ) : null}
          </form>

          {history.length === 0 ? (
            <p className="text-sm text-slate-600">No shifts in this period.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[56rem] text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                    <th className="py-2 pr-3 font-medium">Person</th>
                    <th className="py-2 pr-3 font-medium">Department</th>
                    <th className="py-2 pr-3 font-medium">Shift</th>
                    <th className="py-2 pr-3 text-right font-medium">Hours</th>
                    <th className="py-2 pr-3 font-medium">What was done</th>
                    <th className="py-2 pr-3 text-right font-medium">Float</th>
                    <th className="py-2 pr-3 text-right font-medium">Should hold</th>
                    <th className="py-2 pr-3 text-right font-medium">Counted</th>
                    <th className="py-2 text-right font-medium">Variance</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.id} className="border-t border-slate-100 align-top">
                      <td className="py-2 pr-3">
                        <a href={link({ person: h.userId })} className="font-medium text-slate-900 hover:underline">
                          {h.userName ?? "Unnamed staff"}
                        </a>
                        {h.unplanned ? <span className="block text-xs text-amber-700">Unplanned</span> : null}
                      </td>
                      <td className="py-2 pr-3 text-slate-700">{h.label}</td>
                      <td className="py-2 pr-3 text-slate-700">
                        {at(h.startedAt)} – {h.endedAt ? (day(h.startedAt) === day(h.endedAt) ? clock(h.endedAt) : at(h.endedAt)) : "now"}
                        <span className={`block text-xs ${h.endKind === "auto_closed" ? "text-amber-700" : "text-slate-500"}`}>
                          {h.endKind ? `${END_LABEL[h.endKind]}${h.endKind === "manager_closed" && h.endedByName ? ` (${h.endedByName})` : ""}` : "On shift"}
                        </span>
                        {h.handoverNote ? <span className="mt-1 block max-w-xs whitespace-pre-wrap text-xs text-slate-600">Note: {h.handoverNote}</span> : null}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums text-slate-900">{h.hours !== null ? h.hours.toFixed(1) : "–"}</td>
                      <td className="py-2 pr-3 text-slate-700">{describeActions(h.actions) || "–"}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-slate-700">{h.money ? naira(h.money.float) : "–"}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-slate-700">{h.money?.expected != null ? naira(h.money.expected) : "–"}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-slate-700">{h.money ? (h.money.open ? "Still open" : h.money.counted != null ? naira(h.money.counted) : "–") : "–"}</td>
                      <td className={`py-2 text-right tabular-nums ${h.money?.variance ? (h.money.variance < 0 ? "font-semibold text-red-700" : "font-semibold text-amber-700") : "text-slate-700"}`}>
                        {h.money?.variance != null && !h.money.open ? signed(h.money.variance) : "–"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </HmsCard>

        {people.length > 0 ? (
          <HmsCard title="Per person" description="Totals for the shifts above. Hours count ended shifts only.">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[36rem] text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                    <th className="py-2 pr-3 font-medium">Person</th>
                    <th className="py-2 pr-3 text-right font-medium">Shifts</th>
                    <th className="py-2 pr-3 text-right font-medium">Hours</th>
                    <th className="py-2 pr-3 text-right font-medium">Actions</th>
                    <th className="py-2 pr-3 text-right font-medium">Auto-closed</th>
                    <th className="py-2 text-right font-medium">Variance</th>
                  </tr>
                </thead>
                <tbody>
                  {people.map((p) => (
                    <tr key={p.userId} className="border-t border-slate-100">
                      <td className="py-2 pr-3">
                        <a href={link({ person: p.userId })} className="font-medium text-slate-900 hover:underline">
                          {p.userName}
                        </a>
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{p.shifts}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{p.hours.toFixed(1)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{p.actions}</td>
                      <td className={`py-2 pr-3 text-right tabular-nums ${p.autoClosed ? "text-amber-700" : ""}`}>{p.autoClosed}</td>
                      <td className={`py-2 text-right tabular-nums ${p.variance < 0 ? "font-semibold text-red-700" : p.variance > 0 ? "font-semibold text-amber-700" : ""}`}>{signed(p.variance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </HmsCard>
        ) : null}

        {isAdmin ? <ShiftSettingsForm slug={slug} initial={settings} /> : null}
      </>
    );
  }
  return (
    <HMSLayout slug={slug}>
      <HmsPage wide>{body}</HmsPage>
    </HMSLayout>
  );
}
