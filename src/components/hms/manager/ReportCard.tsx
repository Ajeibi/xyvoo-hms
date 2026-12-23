import { HmsPill } from "@/components/hms/hms-ui";
import type { Figure } from "@/lib/hms/manager/department-reports";

export function Figures({ figures }: { figures: Figure[] }) {
  return (
    <dl className="divide-y divide-slate-100 text-sm">
      {figures.map((f) => (
        <div key={f.label} className="flex justify-between gap-4 py-1.5">
          <dt className="text-slate-600">{f.label}</dt>
          <dd className={`text-right font-semibold tabular-nums ${f.watch ? "text-amber-700" : "text-slate-900"}`}>{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ReportCard({ label, figures, note, sentByName, auto, time }: { label: string; figures: Figure[]; note: string | null; sentByName: string | null; auto: boolean; time: string }) {
  return (
    <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5" data-testid="department-report">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-heading text-base font-semibold text-slate-900">{label}</h3>
        <HmsPill tone={auto ? "slate" : "green"}>{auto ? "Sent automatically" : `${sentByName ?? "Head"}, ${time}`}</HmsPill>
      </div>
      <p className={`mt-2 whitespace-pre-wrap break-words text-sm ${note ? "rounded-lg bg-blue-50 px-3 py-2 text-slate-900" : "text-slate-500"}`}>{note || "No note from the head of department."}</p>
      <div className="mt-3">
        <Figures figures={figures} />
      </div>
    </section>
  );
}
