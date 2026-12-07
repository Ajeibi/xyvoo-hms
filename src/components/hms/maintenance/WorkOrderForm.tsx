"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { HmsAlert, HmsCard, HmsField, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { callApi } from "@/components/hms/maintenance/maint-ui";
import { MtPhotoPicker } from "@/components/hms/maintenance/MtPhotoPicker";
import { useHmsMutate } from "@/components/hms/pwa/offline/useHmsMutate";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { faultAction } from "@/lib/hms/pwa/offline/maintenance-actions";
import { PRIORITY_LABEL, WO_PRIORITIES, type CategoryRow, type Technician, type WoPriority } from "@/lib/hms/maintenance-shared";

/** `block`: the room is out of sale now (a front desk block), and which order holds it, if any. */
export type RoomChoice = { id: string; code: string; block?: { blockId: string; reason: string; heldBy: string | null } | null };
export type AssetChoice = { id: string; label: string; roomUnitId: string | null };

/** The "Report a fault" form. Anyone on staff can use it; assigning and room blocking need Maintenance access. */
export function WorkOrderForm({
  slug,
  rooms,
  assets,
  categories,
  technicians,
  canManage,
  defaults,
  onDone,
  onCancel,
}: {
  slug: string;
  rooms: RoomChoice[];
  assets: AssetChoice[];
  categories: CategoryRow[];
  technicians: Technician[];
  canManage: boolean;
  defaults?: { roomUnitId?: string; title?: string; assetId?: string; blockId?: string };
  onDone?: () => void;
  onCancel?: () => void;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(defaults?.title ?? "");
  const [description, setDescription] = useState("");
  const [where, setWhere] = useState<"room" | "area" | "asset">(defaults?.assetId ? "asset" : defaults?.roomUnitId || !defaults ? "room" : "area");
  const [roomUnitId, setRoomUnitId] = useState(defaults?.roomUnitId ?? "");
  const [area, setArea] = useState("");
  const [assetId, setAssetId] = useState(defaults?.assetId ?? "");
  const [category, setCategory] = useState("");
  const [priority, setPriority] = useState<WoPriority>("normal");
  const [technicianId, setTechnicianId] = useState("");
  const [outOfOrder, setOutOfOrder] = useState(false);
  const [linkBlock, setLinkBlock] = useState(true);
  const [backAt, setBackAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  const [savedOffline, setSavedOffline] = useState(false);
  const { state: offline } = useOffline();
  const run = useHmsMutate(slug);

  const activeTechs = technicians.filter((t) => t.active);
  const roomChosen = where === "room" ? roomUnitId : where === "asset" ? (assets.find((a) => a.id === assetId)?.roomUnitId ?? "") : "";
  // Already out of sale: the order takes over the front desk's block instead of adding a second one.
  const roomBlock = roomChosen ? (rooms.find((r) => r.id === roomChosen)?.block ?? null) : null;
  const adoptBlockId = canManage && roomBlock && !roomBlock.heldBy && linkBlock ? roomBlock.blockId : undefined;

  function pickCategory(name: string) {
    setCategory(name);
    const match = categories.find((c) => c.name === name);
    if (match) setPriority(match.defaultPriority);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!title.trim()) return setError("Say what is wrong in a few words.");
    if (where === "room" && !roomUnitId) return setError("Pick the room.");
    if (where === "area" && !area.trim()) return setError("Say which area it is in, for example 'Lobby' or 'Pool'.");
    if (where === "asset" && !assetId) return setError("Pick the equipment.");
    if (!offline.online) {
      // No signal: the fault is kept on this device and sent later. Assigning and room blocks need a connection.
      if ((canManage && technicianId) || (canManage && outOfOrder)) {
        return setError("Giving it to someone or taking a room out of order needs a connection. Raise the fault now and do that from the order later.");
      }
      const roomCode = rooms.find((r) => r.id === roomUnitId)?.code;
      const whereLabel = where === "room" ? `room ${roomCode ?? ""}` : where === "area" ? area.trim() : (assets.find((a) => a.id === assetId)?.label ?? "equipment");
      setBusy(true);
      const r = await run(
        faultAction(
          {
            title: title.trim(),
            description: description.trim() || undefined,
            category: category || undefined,
            priority,
            roomUnitId: where === "room" ? roomUnitId : undefined,
            locationText: where === "area" ? area.trim() : undefined,
            assetId: where === "asset" ? assetId : undefined,
            photos: photos.length ? photos : undefined,
          },
          whereLabel,
        ),
      );
      setBusy(false);
      if (r.kind === "queued") {
        setSavedOffline(true);
        setTitle("");
        setDescription("");
        setPhotos([]);
        return;
      }
      if (r.kind === "saved") {
        // The connection came back while saving: it went straight through.
        router.refresh();
        return;
      }
      return setError(r.message);
    }
    setBusy(true);
    const { error: err, data } = await callApi<{ roomError?: string | null; workOrder?: { id: string } }>("/api/hotel/maintenance/work-orders", "POST", {
      slug,
      title: title.trim(),
      description: description.trim() || undefined,
      category: category || undefined,
      priority,
      source: "staff",
      roomUnitId: where === "room" ? roomUnitId : undefined,
      locationText: where === "area" ? area.trim() : undefined,
      assetId: where === "asset" ? assetId : undefined,
      technicianId: canManage && technicianId ? technicianId : undefined,
      takeRoomOutOfOrder: canManage && outOfOrder && Boolean(roomChosen) && !roomBlock ? true : undefined,
      expectedBackAt: canManage && outOfOrder && backAt && !roomBlock ? new Date(backAt).toISOString() : undefined,
      adoptBlockId,
    });
    setBusy(false);
    if (err) return setError(err);
    if (data?.roomError) {
      // The order was saved; only the room block failed. Say so and open the order.
      alert(
        adoptBlockId
          ? `The work order was saved, but the front desk block could not be linked: ${data.roomError}`
          : `The work order was saved, but the room could not be taken out of order: ${data.roomError}`,
      );
    }
    onDone?.();
    if (data?.workOrder?.id) router.push(`/hms/${slug}/maintenance/orders/${data.workOrder.id}`);
    else router.refresh();
  }

  return (
    <HmsCard id="new-work-order" title="Report a fault" description="Describe the problem and where it is. Maintenance will see it straight away.">
      <form onSubmit={submit} className="space-y-4">
        {savedOffline ? (
          <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
            Fault saved on this device. It will be sent when the connection is back. You can log another.
          </p>
        ) : null}
        {!offline.online ? (
          <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            No connection. The fault will be kept on this device and sent when the signal is back.
          </p>
        ) : null}
        <HmsField id="wo-title" label="What is wrong?">
          <input id="wo-title" className={hmsInput} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="For example: Basin tap is leaking" />
        </HmsField>
        <div className="grid gap-4 sm:grid-cols-2">
          <HmsField id="wo-where" label="Where is it?">
            <select id="wo-where" className={hmsInput} value={where} onChange={(e) => setWhere(e.target.value as "room" | "area" | "asset")}>
              <option value="room">A guest room</option>
              <option value="area">A public area</option>
              <option value="asset">A piece of equipment</option>
            </select>
          </HmsField>
          {where === "room" ? (
            <HmsField id="wo-room" label="Room">
              <select id="wo-room" className={hmsInput} value={roomUnitId} onChange={(e) => setRoomUnitId(e.target.value)}>
                <option value="">Choose a room</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code}
                  </option>
                ))}
              </select>
            </HmsField>
          ) : where === "area" ? (
            <HmsField id="wo-area" label="Area">
              <input id="wo-area" className={hmsInput} value={area} onChange={(e) => setArea(e.target.value)} maxLength={200} placeholder="Lobby, pool, kitchen, car park…" />
            </HmsField>
          ) : (
            <HmsField id="wo-asset" label="Equipment">
              <select id="wo-asset" className={hmsInput} value={assetId} onChange={(e) => setAssetId(e.target.value)}>
                <option value="">Choose equipment</option>
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </HmsField>
          )}
          <HmsField id="wo-category" label="Type of problem" optional>
            <select id="wo-category" className={hmsInput} value={category} onChange={(e) => pickCategory(e.target.value)}>
              <option value="">Not sure</option>
              {categories
                .filter((c) => c.active)
                .map((c) => (
                  <option key={c.id} value={c.name}>
                    {c.name}
                  </option>
                ))}
            </select>
          </HmsField>
          <HmsField id="wo-priority" label="How urgent?">
            <select id="wo-priority" className={hmsInput} value={priority} onChange={(e) => setPriority(e.target.value as WoPriority)}>
              {WO_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABEL[p]}
                </option>
              ))}
            </select>
          </HmsField>
        </div>
        <HmsField id="wo-desc" label="More detail" optional>
          <textarea id="wo-desc" className={hmsInput} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
        </HmsField>
        <MtPhotoPicker photos={photos} onChange={setPhotos} onProblem={setError} disabled={busy} />
        {canManage && offline.online ? (
          <div className="space-y-3 rounded-xl bg-slate-50 p-3">
            <HmsField id="wo-tech" label="Give it to" optional>
              <select id="wo-tech" className={hmsInput} value={technicianId} onChange={(e) => setTechnicianId(e.target.value)}>
                <option value="">Leave unassigned</option>
                {activeTechs.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </HmsField>
            {roomBlock?.heldBy ? (
              <p className="text-sm text-slate-700">
                This room is already out of order{roomBlock.reason ? ` (${roomBlock.reason})` : ""}, held by {roomBlock.heldBy}.
              </p>
            ) : roomBlock ? (
              <label className="flex items-start gap-2 text-sm text-slate-800">
                <input type="checkbox" className="mt-1" checked={linkBlock} onChange={(e) => setLinkBlock(e.target.checked)} />
                <span>
                  The front desk has already taken this room out of order{roomBlock.reason ? ` (${roomBlock.reason})` : ""}. Link that block to this
                  order, so finishing the job puts the room back for cleaning.
                </span>
              </label>
            ) : roomChosen ? (
              <div className="space-y-2">
                <label className="flex items-start gap-2 text-sm text-slate-800">
                  <input type="checkbox" className="mt-1" checked={outOfOrder} onChange={(e) => setOutOfOrder(e.target.checked)} />
                  <span>
                    Take this room out of order. It is blocked from sale until the job is done.
                  </span>
                </label>
                {outOfOrder ? (
                  <HmsField id="wo-back" label="Expected back" optional hint="Leave empty if you don't know yet.">
                    <input id="wo-back" type="datetime-local" className={hmsInput} value={backAt} onChange={(e) => setBackAt(e.target.value)} />
                  </HmsField>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {/* Next to the button, so the message is in sight when the save is refused. */}
        <HmsAlert message={error} />
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className={hmsButton.primary}>
            {busy ? "Saving…" : "Raise work order"}
          </button>
          {onCancel ? (
            <button type="button" onClick={onCancel} className={hmsButton.secondary}>
              Cancel
            </button>
          ) : null}
        </div>
      </form>
    </HmsCard>
  );
}
