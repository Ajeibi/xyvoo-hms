"use client";

import { useEffect, useRef, useState } from "react";
import { ImagePlus, Images, Trash2 } from "lucide-react";
import { HmsCard, hmsButton } from "@/components/hms/hms-ui";
import { toastError, toastSuccess } from "@/lib/app-toast";

type Photo = { path: string; url: string };
type State = { hero: Photo[]; gallery: Photo[]; rooms: { id: string; name: string; photos: Photo[] }[] };

/** Photos for the hotel's public website: the main photo, one set per room type, and a gallery. Owners and admins. */
export function WebsitePhotosCard({ slug }: { slug: string }) {
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const api = "/api/hotel/website/photos";

  useEffect(() => {
    let alive = true;
    fetch(`${api}?slug=${encodeURIComponent(slug)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => alive && data && setState(data))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [slug]);

  async function upload(slot: string, files: FileList | null) {
    if (!files?.length) return;
    setBusy(slot);
    try {
      for (const file of Array.from(files)) {
        const form = new FormData();
        form.set("slug", slug);
        form.set("slot", slot);
        form.set("file", file);
        const res = await fetch(api, { method: "POST", body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toastError("Could not add the photo", data.error ?? "Try again.");
          break;
        }
        setState(data);
        toastSuccess("Photo added.");
      }
    } finally {
      setBusy(null);
    }
  }

  async function remove(photo: Photo) {
    setBusy(photo.path);
    try {
      const res = await fetch(api, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, path: photo.path }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return toastError("Could not remove the photo", data.error ?? "Try again.");
      setState(data);
      toastSuccess("Photo removed.");
    } finally {
      setBusy(null);
    }
  }

  if (!state) return null;

  const spot = (slot: string, title: string, hint: string, photos: Photo[], single = false) => (
    <section key={slot} className="space-y-2">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        <p className="text-xs text-slate-500">{hint}</p>
      </div>
      <div className="flex flex-wrap gap-3">
        {photos.map((p) => (
          <div key={p.path} className="relative h-24 w-36 overflow-hidden rounded-lg border border-slate-200">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.url} alt="" className="h-full w-full object-cover" />
            <button type="button" className="absolute right-1 top-1 rounded-md bg-white/90 p-1 text-red-700 shadow" aria-label="Remove photo" disabled={busy !== null} onClick={() => void remove(p)}>
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          </div>
        ))}
        {!(single && photos.length >= 1) ? (
          <label className={`flex h-24 w-36 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 text-xs text-slate-600 hover:bg-slate-50 ${busy === slot ? "opacity-60" : ""}`}>
            <ImagePlus className="h-5 w-5" aria-hidden />
            {busy === slot ? "Uploading…" : "Add photo"}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple={!single}
              className="sr-only"
              disabled={busy !== null}
              onChange={(e) => {
                void upload(slot, e.target.files);
                e.target.value = "";
              }}
            />
          </label>
        ) : null}
      </div>
    </section>
  );

  return (
    <HmsCard id="website-photos" title="Website photos" icon={Images} meaning="neutral">
      <div className="space-y-6">
        <p className="text-sm text-slate-600">Photos shown on your website. JPG, PNG or WebP, up to 5MB each. Spots without a photo keep the template&apos;s grey placeholder.</p>
        {spot("hero", "Main photo", "The large picture at the top of your home page.", state.hero, true)}
        {state.rooms.map((r) => spot(`room-${r.id}`, r.name, "Shown on this room's card and page. The first photo is the cover.", r.photos))}
        {spot("gallery", "Gallery and other pictures", "Fills the gallery page and the other picture spots: restaurant, lobby, pool and so on.", state.gallery)}
        <p className="text-xs text-slate-500">
          Changes show on your website within a minute.{" "}
          <button type="button" className={`${hmsButton.secondary} ml-1`} onClick={() => window.location.reload()}>
            Refresh
          </button>
        </p>
      </div>
    </HmsCard>
  );
}
