"use client";

import { useRef } from "react";
import { Camera, X } from "lucide-react";
import { hmsButton } from "@/components/hms/hms-ui";
import { HK_PHOTO_MAX_COUNT, compressPhoto } from "@/lib/hms/pwa/offline/housekeeping-actions";

/** Up to three pictures, made small on the device before they are saved or sent. Controlled by the parent. */
export function MtPhotoPicker({
  photos,
  onChange,
  onProblem,
  disabled,
}: {
  photos: string[];
  onChange: (next: string[]) => void;
  onProblem: (message: string) => void;
  disabled?: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);

  async function add(files: FileList | null) {
    if (!files) return;
    const next = [...photos];
    for (const file of Array.from(files)) {
      if (next.length >= HK_PHOTO_MAX_COUNT) break;
      const url = await compressPhoto(file);
      if (url) next.push(url);
      else onProblem("That picture could not be made small enough. Take it again.");
    }
    onChange(next);
    if (fileRef.current) fileRef.current.value = "";
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {photos.map((p, i) => (
          <span key={i} className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p} alt={`Photo ${i + 1}`} className="h-16 w-16 rounded-lg object-cover" />
            <button
              type="button"
              aria-label={`Remove photo ${i + 1}`}
              className="absolute -right-1.5 -top-1.5 rounded-full bg-slate-800 p-0.5 text-white"
              onClick={() => onChange(photos.filter((_, j) => j !== i))}
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          </span>
        ))}
        {photos.length < HK_PHOTO_MAX_COUNT ? (
          <button type="button" disabled={disabled} className={`${hmsButton.secondary} min-h-11`} onClick={() => fileRef.current?.click()}>
            <Camera className="mr-1.5 h-4 w-4" aria-hidden />
            Add photo
          </button>
        ) : null}
        <input ref={fileRef} type="file" accept="image/*" capture="environment" multiple className="sr-only" aria-label="Add photo" data-offline-ignore onChange={(e) => void add(e.target.files)} />
      </div>
      <p className="mt-1 text-xs text-slate-500">Photos are made small before they are saved. Up to {HK_PHOTO_MAX_COUNT}.</p>
    </div>
  );
}
