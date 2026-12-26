"use client";

import { useRouter } from "next/navigation";
import { useInventoryRealtime } from "@/hooks/useInventoryRealtime";
import { screenLocked } from "@/lib/hms/pwa/device-lock";

/** Reloads the page's figures when stock, requests, transfers or counts change. Half-typed forms stay as they are. */
export function InventoryLiveRefresh({ tenantId }: { tenantId: string }) {
  const router = useRouter();
  useInventoryRealtime(tenantId, () => {
    // Unlocking refreshes the page anyway.
    if (!screenLocked()) router.refresh();
  });
  return null;
}
