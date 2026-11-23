"use client";

import { useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import { HmsField, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { useOffline } from "@/components/hms/pwa/offline/offline-context";
import { useHousekeepingAction } from "@/components/hms/housekeeping/useHousekeepingAction";
import {
  HK_PHOTO_MAX_COUNT,
  compressPhoto,
  guestLogAction,
  issueAction,
  lostFoundAction,
} from "@/lib/hms/pwa/offline/housekeeping-actions";

export type HkQuickMode = "issue" | "lost" | "request";

const COPY: Record<HkQuickMode, { title: string; blurb: string; submit: string }> = {
  issue: { title: "Report an issue", blurb: "Something broken or wrong in a room. Maintenance gets it as a work order.", submit: "Report issue" },
  lost: { title: "Lost & found note", blurb: "Something a guest left behind. Add a photo if you can.", submit: "Log item" },
  request: { title: "Log a guest request", blurb: "Something the guest asked for while you were in the room.", submit: "Log request" },
};

/**
 * One dialog for the three small things a housekeeper logs on the go. Each one still works with no
 * connection: it is saved on the device and sent when the signal is back. Photos are shrunk first.
 */
export function HousekeepingQuickDialog({
  slug,
  mode,
  roomCode: presetRoom,
  roomCodes,
  onClose,
}: {
  slug: string;
  mode: HkQuickMode | null;
  roomCode?: string;
  roomCodes: string[];
  onClose: () => void;
}) {
  const run = useHousekeepingAction(slug);
  const { state } = useOffline();
  const [room, setRoom] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [priority, setPriority] = useState<"low" | "normal" | "high" | "urgent">("normal");
  const [photos, setPhotos] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const roomValue = room ?? presetRoom ?? "";
  const reset = () => {
    setRoom(null);
    setTitle("");
    setDetails("");
    setPriority("normal");
    setPhotos([]);
  };
  const close = () => {
    reset();
    onClose();
  };

  const addPhotos = async (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files)) {
      if (photos.length >= HK_PHOTO_MAX_COUNT) {
        toastError("Three photos at most");
        break;
      }
      const url = await compressPhoto(file);
      if (!url) {
        toastError("That photo is too big", "Take it again from a bit further away.");
        continue;
      }
      setPhotos((p) => [...p, url].slice(0, HK_PHOTO_MAX_COUNT));
    }
    if (fileRef.current) fileRef.current.value = "";
  };

  const submit = async () => {
    if (!mode) return;
    const code = roomValue.trim();
    if (mode !== "lost" && !code) return toastError("Pick a room");
    if (mode === "issue" && !title.trim()) return toastError("Say what is wrong");
    if (mode === "lost" && !details.trim()) return toastError("Say what was found");
    if (mode === "request" && !title.trim()) return toastError("Say what the guest asked for");
    const action =
      mode === "issue"
        ? issueAction(code, title.trim(), details.trim(), priority, photos)
        : mode === "lost"
          ? lostFoundAction(code, details.trim(), photos)
          : guestLogAction(code, title.trim(), details.trim());
    setBusy(true);
    try {
      const result = await run(action);
      if (result.kind === "sent") toastSuccess(`${COPY[mode].title}: saved`);
      else if (result.kind === "queued") toastSuccess("Kept on this device", "It will be sent when the connection is back.");
      else return toastError("Not saved", result.message);
      close();
    } finally {
      setBusy(false);
    }
  };

  const copy = mode ? COPY[mode] : null;
  return (
    <Dialog open={mode !== null} onOpenChange={(o) => (!o ? close() : undefined)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{copy?.title}</DialogTitle>
          <DialogDescription>
            {copy?.blurb}
            {!state.online ? " No connection: it will be kept on this device." : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <HmsField id="hk-quick-room" label="Room" optional={mode === "lost"}>
            <input
              id="hk-quick-room"
              className={hmsInput}
              list="hk-quick-rooms"
              value={roomValue}
              onChange={(e) => setRoom(e.target.value)}
              placeholder="e.g. 204"
              inputMode="text"
              autoComplete="off"
            />
            <datalist id="hk-quick-rooms">
              {roomCodes.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </HmsField>
          {mode === "issue" || mode === "request" ? (
            <HmsField id="hk-quick-title" label={mode === "issue" ? "What is wrong?" : "What did the guest ask for?"}>
              <input id="hk-quick-title" className={hmsInput} value={title} maxLength={mode === "issue" ? 200 : 120} onChange={(e) => setTitle(e.target.value)} />
            </HmsField>
          ) : null}
          {mode === "issue" ? (
            <HmsField id="hk-quick-priority" label="How urgent?">
              <select id="hk-quick-priority" className={hmsInput} value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)}>
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="urgent">Urgent: room can't be used</option>
              </select>
            </HmsField>
          ) : null}
          <HmsField id="hk-quick-details" label={mode === "lost" ? "What was found?" : "More detail"} optional={mode !== "lost"}>
            <textarea id="hk-quick-details" className={hmsInput} rows={3} value={details} maxLength={mode === "lost" ? 500 : 800} onChange={(e) => setDetails(e.target.value)} />
          </HmsField>
          {mode === "issue" || mode === "lost" ? (
            <div>
              <div className="flex flex-wrap items-center gap-2">
                {photos.map((p, i) => (
                  <div key={i} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element -- a data URL held on the device */}
                    <img src={p} alt={`Photo ${i + 1}`} className="h-16 w-16 rounded-lg object-cover" />
                    <button
                      type="button"
                      aria-label={`Remove photo ${i + 1}`}
                      className="absolute -right-1.5 -top-1.5 rounded-full bg-slate-900 p-0.5 text-white"
                      onClick={() => setPhotos((all) => all.filter((_, j) => j !== i))}
                    >
                      <X className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </div>
                ))}
                {photos.length < HK_PHOTO_MAX_COUNT ? (
                  <button type="button" className={`${hmsButton.secondary} min-h-11`} onClick={() => fileRef.current?.click()}>
                    <Camera className="mr-1.5 h-4 w-4" aria-hidden />
                    Add photo
                  </button>
                ) : null}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                capture="environment"
                multiple
                className="sr-only"
                aria-label="Add photo"
                data-offline-ignore
                onChange={(e) => void addPhotos(e.target.files)}
              />
              <p className="mt-1 text-xs text-slate-500">Photos are made small before they are saved. Up to {HK_PHOTO_MAX_COUNT}.</p>
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <button type="button" className={`${hmsButton.secondary} min-h-11`} onClick={close} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={`${hmsButton.primary} min-h-11`} onClick={() => void submit()} disabled={busy}>
            {busy ? "Saving…" : copy?.submit}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
