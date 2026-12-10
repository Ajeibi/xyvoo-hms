"use client";

import { useCallback, useEffect, useState } from "react";
import { toastError, toastSuccess } from "@/lib/app-toast";
import type { RateBook } from "@/lib/hms/rates/types";
import { useHmsMutate } from "@/components/hms/pwa/offline/useHmsMutate";

export type Company = { id: string; name: string };

/** The hotel's rate book for a revenue screen, with a helper to change it and refresh. */
export function useRateBook(slug: string) {
  const [book, setBook] = useState<RateBook | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [failed, setFailed] = useState(false);
  const mutate = useHmsMutate(slug);

  const apply = (data: { book?: RateBook; companies?: Company[]; canManage?: boolean }) => {
    if (data.book) setBook(data.book);
    if (data.companies) setCompanies(data.companies);
    setCanManage(Boolean(data.canManage));
  };

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/hotel/rates?slug=${encodeURIComponent(slug)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((data) => {
        if (!cancelled) apply(data);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  /**
   * Send a change. Returns true when it was saved. A plan change goes through the offline write path (OF-9):
   * with no connection it waits on the device, and if someone else changed the plan meanwhile both versions go
   * to Needs attention to pick one.
   */
  const change = useCallback(
    async (body: Record<string, unknown>, done: string): Promise<boolean> => {
      if (body.action === "plan") {
        const plan = (body.plan ?? {}) as { id?: string; name?: string };
        const seen = plan.id ? book?.plans.find((p) => p.id === plan.id) : undefined;
        const r = await mutate({
          endpoint: "/api/hotel/rates",
          payload: body,
          kind: "settings-rate-plan",
          label: `Rate plan: ${plan.name ?? seen?.name ?? "new plan"}`,
          recordKey: plan.id ? `rate-plan:${plan.id}` : undefined,
          baseVersion: seen?.updatedAt ?? null,
          offline: "queue",
        });
        if (r.kind === "refused") {
          toastError("Not saved", r.message);
          return false;
        }
        if (r.kind === "queued") {
          toastSuccess("Saved on this device", "It will be sent when you are back online.");
          return true;
        }
        apply(r.data as { book?: RateBook; companies?: Company[]; canManage?: boolean });
        toastSuccess("Saved", done);
        return true;
      }
      const res = await fetch("/api/hotel/rates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, ...body }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toastError("Not saved", data.error ?? "Please try again.");
        return false;
      }
      apply(data);
      toastSuccess("Saved", done);
      return true;
    },
    [slug, book, mutate],
  );

  return { book, companies, canManage, failed, change };
}
