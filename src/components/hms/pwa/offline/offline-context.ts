"use client";

import { createContext, useContext } from "react";
import type { OfflineManager, OfflineState } from "@/lib/hms/pwa/offline/offline-manager";

export type OfflineCtx = {
  manager: OfflineManager | null;
  state: OfflineState;
  openQueue: () => void;
};

export const emptyOfflineState: OfflineState = {
  ready: false,
  online: true,
  asOf: null,
  fromCopy: false,
  slow: false,
  live: null,
  changedSince: null,
  syncing: false,
  counts: { pending: 0, sending: 0, review: 0, failed: 0, total: 0 },
  items: [],
  lastSyncAt: null,
  lastMessage: null,
  offsetMs: null,
  clockOff: false,
  updateReady: false,
  updateRequired: false,
  updateBlocked: null,
  wiped: false,
  warmedAt: null,
  storageTip: null,
};

export const OfflineContext = createContext<OfflineCtx>({ manager: null, state: emptyOfflineState, openQueue: () => undefined });

export const useOffline = () => useContext(OfflineContext);
