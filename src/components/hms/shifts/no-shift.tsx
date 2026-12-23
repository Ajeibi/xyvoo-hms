"use client";

import { createElement } from "react";
import { toast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";

/** The code a payment route sends back when the person has no money shift open. */
export const NO_OPEN_SHIFT_CODE = "no_open_shift";

export function isNoShift(data: unknown): boolean {
  return Boolean(data && typeof data === "object" && (data as { code?: unknown }).code === NO_OPEN_SHIFT_CODE);
}

export const myShiftPath = (slug: string) => `/hms/${slug}/frontdesk/shift`;

/** A "Open my shift" link to show beside a no-shift error. It opens in a new tab so the form here is kept. */
export function NoShiftLink({ slug, className = "" }: { slug: string; className?: string }) {
  return (
    <a href={myShiftPath(slug)} target="_blank" rel="noreferrer" className={`font-semibold text-blue-700 underline ${className}`}>
      Open my shift
    </a>
  );
}

/** The error toast for a payment refused because no shift is open, with a button to open it. */
export function toastNoShift(slug: string, title: string, message?: string) {
  toast({
    variant: "destructive",
    title,
    description: message || "You haven't opened your shift. Open it with your float, then record the payment.",
    action: createElement(
      ToastAction,
      { altText: "Open my shift", onClick: () => window.open(myShiftPath(slug), "_blank", "noopener") },
      "Open my shift",
    ) as never,
  });
}
