"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { UserPlus } from "lucide-react";
import { HmsAlert, HmsCard, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { callHr } from "@/components/hms/hr/hr-ui";
import { formatDay, isoToLocalDate } from "@/lib/hms/hr/hr-shared";

type Person = { userId: string; name: string; departments: string[]; shifts: number; lastStartedAt: string };
type StaffRecord = { id: string; name: string; department: string | null };

/**
 * People who start shifts with a login that has no staff record, so their hours never reach the Time page or payroll.
 * HR links the login to a record that is already there, or adds the person.
 */
export function NotInHrCard({ slug, people, records, departments }: { slug: string; people: Person[]; records: StaffRecord[]; departments: string[] }) {
  const router = useRouter();
  const [pick, setPick] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  if (people.length === 0) return null;

  async function save(p: Person) {
    const recordId = pick[p.userId] ?? "";
    setBusy(p.userId);
    setError("");
    const [first, ...rest] = p.name.trim().split(/\s+/);
    const department = departments.find((d) => p.departments.some((x) => x.toLowerCase() === d.toLowerCase())) ?? null;
    const { error: err } = recordId
      ? await callHr(`/api/hotel/hr/employees/${recordId}`, "PATCH", { slug, action: "details", userId: p.userId })
      : await callHr("/api/hotel/hr/employees", "POST", { slug, firstName: first, lastName: rest.join(" ") || "Staff", department, employmentType: "full_time", userId: p.userId });
    setBusy(null);
    if (err) setError(err);
    else router.refresh();
  }

  return (
    <HmsCard title="Not in HR yet" icon={UserPlus} meaning="attention" description="They start shifts, but their login has no staff record, so their hours don't reach the Time page or payroll. Link each one to their record, or add them. It counts from their next shift.">
      <HmsAlert message={error} />
      <ul className="divide-y divide-slate-100">
        {people.map((p) => (
          <li key={p.userId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <span>
              <span className="block font-semibold text-slate-900">{p.name}</span>
              <span className="text-slate-600">
                {p.departments.join(", ")} · {p.shifts} {p.shifts === 1 ? "shift" : "shifts"}, last started {formatDay(isoToLocalDate(p.lastStartedAt))}
              </span>
            </span>
            <span className="flex w-full items-center gap-2 sm:w-auto">
              <select aria-label={`Staff record for ${p.name}`} className={`${hmsInput} min-w-0 sm:w-64`} value={pick[p.userId] ?? ""} onChange={(e) => setPick({ ...pick, [p.userId]: e.target.value })}>
                <option value="">Add as new staff</option>
                {records.map((r) => (
                  <option key={r.id} value={r.id}>
                    Link to {r.name}
                    {r.department ? ` (${r.department})` : ""}
                  </option>
                ))}
              </select>
              <button type="button" className={`${hmsButton.small} shrink-0`} disabled={busy !== null} onClick={() => void save(p)}>
                {busy === p.userId ? "Saving…" : pick[p.userId] ? "Link" : "Add"}
              </button>
            </span>
          </li>
        ))}
      </ul>
    </HmsCard>
  );
}
