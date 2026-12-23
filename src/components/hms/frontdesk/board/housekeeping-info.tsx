import type { HousekeepingTaskInfo } from "@/lib/hms/front-desk-board";
import { formatBoardMoment } from "@/lib/hms/front-desk-board";
import { useHotelTimeZone } from "@/components/hms/HotelTimeZone";

export function HousekeepingInfoBlock({
  unitStatus,
  task,
}: {
  unitStatus: string;
  task: HousekeepingTaskInfo | null;
}) {
  const timeZone = useHotelTimeZone();
  const show =
    task ||
    unitStatus === "dirty" ||
    unitStatus === "cleaning_in_progress" ||
    unitStatus === "maintenance";

  if (!show) return null;

  return (
    <div className="mt-4 rounded-xl border border-slate-100 bg-slate-50/80 px-4 py-3 text-sm">
      <p className="text-sm font-medium text-slate-600">Housekeeping</p>
      <dl className="mt-2 space-y-1 text-slate-700">
        <div className="flex justify-between gap-4">
          <dt className="text-slate-500">Task status</dt>
          <dd className="font-medium capitalize">{task?.status.replace(/_/g, " ") ?? "—"}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-slate-500">Room unit</dt>
          <dd className="font-medium capitalize">{unitStatus.replace(/_/g, " ")}</dd>
        </div>
        {task?.priorityLevel && task.priorityLevel !== "normal" ? (
          <div className="flex justify-between gap-4">
            <dt className="text-slate-500">Priority</dt>
            <dd className="font-medium capitalize text-amber-700">{task.priorityLevel}</dd>
          </div>
        ) : null}
        {task?.dueBy ? (
          <div className="flex justify-between gap-4">
            <dt className="text-slate-500">Due by</dt>
            <dd className="font-medium">{formatBoardMoment(task.dueBy, timeZone)}</dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-4">
          <dt className="text-slate-500">Started</dt>
          <dd>{task?.startedAt ? formatBoardMoment(task.startedAt, timeZone) : "—"}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-slate-500">Cleaned</dt>
          <dd>{task?.completedAt ? formatBoardMoment(task.completedAt, timeZone) : "—"}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-slate-500">Inspected</dt>
          <dd>{task?.inspectedAt ? formatBoardMoment(task.inspectedAt, timeZone) : "—"}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-slate-500">Assigned</dt>
          <dd>{task?.assignedStaffId ? "Staff assigned" : "—"}</dd>
        </div>
      </dl>
    </div>
  );
}
