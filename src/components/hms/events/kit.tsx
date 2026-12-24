"use client";

import { useCallback, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HmsAlert, HmsPill, hmsButton, hmsInput } from "@/components/hms/hms-ui";
import { EVENT_STAGE_LABEL, type EventStage } from "@/lib/hms/events/shared";
import { compressPhoto } from "@/lib/hms/pwa/offline/housekeeping-actions";

/* Small pieces every events screen shares: sending a change, asking for a PIN, and form parts. */

export type Answer = Record<string, unknown> & { error?: string; code?: string; requiresManagerApproval?: boolean };

/** Sends one request. Never throws: a dropped connection comes back as an error to show. */
export async function postEvent(url: string, body: object): Promise<Answer> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => ({}))) as Answer;
    if (!res.ok) return { ...json, error: json.error ?? "That didn't save. Try again." };
    return json;
  } catch {
    return { error: "You seem to be offline. Check the connection and try again." };
  }
}

/**
 * Runs a change against one address. When it needs a manager, `pin` turns on and the same change
 * is sent again with the PIN.
 */
export function useEventAction(url: string, slug: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [needsPin, setNeedsPin] = useState(false);
  const working = useRef(false);

  const reset = useCallback(() => {
    setError("");
    setNeedsPin(false);
  }, []);

  const send = useCallback(
    async (body: object, opts: { refresh?: boolean } = {}): Promise<Answer | null> => {
      if (working.current) return null;
      working.current = true;
      setBusy(true);
      setError("");
      const answer = await postEvent(url, { slug, ...body });
      working.current = false;
      setBusy(false);
      if (answer.error) {
        setNeedsPin(Boolean(answer.requiresManagerApproval));
        // Waiting for Accounts is shown by its own panel, not as a mistake.
        if (answer.code !== "awaiting_confirmation") setError(answer.error);
        return answer;
      }
      setNeedsPin(false);
      if (opts.refresh !== false) router.refresh();
      return answer;
    },
    [router, slug, url],
  );
  return { busy, error, needsPin, send, reset, setError };
}

export type EventAction = ReturnType<typeof useEventAction>;

/** A form in a window: title, fields, the PIN box when a manager must agree, and the buttons. */
export function EventDialog({
  title,
  description,
  action,
  submit,
  onSubmit,
  onClose,
  children,
  wide = false,
  disabled = false,
  danger = false,
}: {
  title: string;
  description?: string;
  action: EventAction;
  submit: string;
  /** Called with the PIN once one was asked for. */
  onSubmit: (pin?: string) => void;
  onClose: () => void;
  children?: React.ReactNode;
  wide?: boolean;
  disabled?: boolean;
  danger?: boolean;
}) {
  const id = useId();
  const [pin, setPin] = useState("");
  const close = () => {
    if (action.busy) return;
    action.reset();
    onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className={`max-h-[92vh] overflow-y-auto ${wide ? "sm:max-w-3xl" : "sm:max-w-lg"}`}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className={description ? undefined : "sr-only"}>{description ?? title}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(action.needsPin ? pin : undefined);
          }}
        >
          {children}
          <HmsAlert message={action.error} />
          {action.needsPin ? (
            <Field id={`${id}-pin`} label="Manager's or head of department's PIN">
              <input id={`${id}-pin`} type="password" inputMode="numeric" autoComplete="off" autoFocus value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} maxLength={12} className={hmsInput} />
            </Field>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={hmsButton.secondary} onClick={close} disabled={action.busy}>
              Cancel
            </button>
            <button type="submit" className={`${hmsButton.primary} ${danger ? "!bg-red-700" : ""}`} disabled={action.busy || disabled || (action.needsPin && pin.length < 4)}>
              {action.busy ? "Saving…" : action.needsPin ? "Approve and save" : submit}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Field({ id, label, hint, optional, children }: { id: string; label: string; hint?: React.ReactNode; optional?: boolean; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-800">
        {label} {optional ? <span className="font-normal text-slate-500">(optional)</span> : null}
      </label>
      {children}
      {hint ? <p className="mt-1 text-xs text-slate-600">{hint}</p> : null}
    </div>
  );
}

/** A number box that can be empty while typing. */
export function NumberInput({ id, value, onChange, decimals = true, ...rest }: { id?: string; value: string; onChange: (v: string) => void; decimals?: boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange" | "value">) {
  return <input id={id} inputMode={decimals ? "decimal" : "numeric"} value={value} onChange={(e) => onChange(e.target.value.replace(decimals ? /[^\d.]/g : /\D/g, ""))} className={hmsInput} {...rest} />;
}
export const num = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? 0 : Number(v));
export const numOrNull = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));
export const show = (n: number | null | undefined) => (n == null ? "" : String(n));

export function Check({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <label className="flex items-start gap-2 text-sm text-slate-800">
      <input type="checkbox" className="mt-0.5 h-4 w-4" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

/** Two or more buttons where one is chosen. */
export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)} className={`min-h-10 rounded-xl border px-3 py-2 text-sm font-medium ${value === o.value ? "border-sky-600 bg-sky-50 text-sky-900" : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const STAGE_TONE: Record<EventStage, "slate" | "green" | "amber" | "red" | "blue"> = {
  enquiry: "slate", quoted: "blue", confirmed: "green", in_progress: "green", finished: "amber", closed: "slate", lost: "slate", cancelled: "red",
};
export const StagePill = ({ stage }: { stage: EventStage }) => <HmsPill tone={STAGE_TONE[stage]}>{EVENT_STAGE_LABEL[stage]}</HmsPill>;

/** Pictures are made small on the device, stored at once, and kept as their addresses. */
export function EventPhotos({ slug, photos, onChange, max = 6, label = "Add photo" }: { slug: string; photos: string[]; onChange: (next: string[]) => void; max?: number; label?: string }) {
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function add(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setError("");
    const next = [...photos];
    for (const f of Array.from(files)) {
      if (next.length >= max) break;
      const small = await compressPhoto(f);
      const answer = small ? await postEvent("/api/hotel/events/photos", { slug, photo: small }) : { error: "That picture could not be made small enough. Try another." };
      if (answer.error) setError(answer.error);
      else next.push(String((answer as Answer).url));
    }
    onChange(next);
    setBusy(false);
    if (file.current) file.current.value = "";
  }
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {photos.map((p, i) => (
          <span key={p} className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p} alt={`Photo ${i + 1}`} className="h-16 w-16 rounded-lg object-cover" />
            <button type="button" aria-label={`Remove photo ${i + 1}`} className="absolute -right-1.5 -top-1.5 rounded-full bg-slate-800 p-1 text-white" onClick={() => onChange(photos.filter((x) => x !== p))}>
              <X className="h-3 w-3" aria-hidden />
            </button>
          </span>
        ))}
        {photos.length < max ? (
          <button type="button" disabled={busy} className={hmsButton.small} onClick={() => file.current?.click()}>
            <Camera className="h-4 w-4" aria-hidden />
            {busy ? "Adding…" : label}
          </button>
        ) : null}
        <input ref={file} type="file" accept="image/*" multiple className="sr-only" tabIndex={-1} aria-label={label} onChange={(e) => void add(e.target.files)} />
      </div>
      {error ? <p role="alert" className="mt-1 text-sm text-red-700">{error}</p> : null}
    </div>
  );
}
