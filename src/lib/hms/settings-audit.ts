import type { SupabaseClient } from "@supabase/supabase-js";
import { recordAudit } from "@/lib/hms/audit";
import type { HotelRoomTypeSetup } from "@/lib/hms/room-pricing";

/*
 * Settings changes in the activity log. Give the setting before and after, keyed by the words staff
 * know it by ("Tax rate", "Deluxe price"). Only what changed is kept, along with one readable line
 * (`summary`) for the Activity page. Never pass a PIN, API key or other secret: pass "set" or "changed".
 */

export type SettingValues = Record<string, string | number | boolean | null | undefined>;

const SUMMARY_MAX = 400;

const show = (v: SettingValues[string]) => {
  if (v === null || v === undefined || v === "") return "none";
  if (typeof v === "boolean") return v ? "on" : "off";
  return typeof v === "number" ? v.toLocaleString("en-US", { maximumFractionDigits: 4 }) : v;
};
const same = (a: SettingValues[string], b: SettingValues[string]) => (a === "" || a == null ? null : a) === (b === "" || b == null ? null : b);

/** What changed, as { before, after, summary }. Null when nothing did. */
export function settingChanges(before: SettingValues, after: SettingValues) {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => !same(before[k], after[k]));
  if (keys.length === 0) return null;
  const pick = (from: SettingValues) => Object.fromEntries(keys.map((k) => [k, from[k] ?? null]));
  const line = keys.map((k) => `${k}: ${show(before[k])} → ${show(after[k])}`).join("; ");
  return { before: pick(before), after: pick(after), summary: line.length > SUMMARY_MAX ? `${line.slice(0, SUMMARY_MAX - 1)}…` : line };
}

/**
 * Writes the change to the activity log. With both `before` and `after`, nothing is written when they
 * are the same. With only one of them (something added or removed), `name` says what it was.
 */
export async function recordSettingChange(
  service: SupabaseClient,
  p: {
    tenantId: string;
    /** Leave out when `service` came from requireHotelApiMember; it already knows who is signed in. */
    actorUserId?: string;
    action: string;
    entityType: string;
    entityId?: string | null;
    /** Which one it was, when there are several: a discount code, a card machine. */
    name?: string;
    before?: SettingValues;
    after?: SettingValues;
  },
): Promise<void> {
  const changes = settingChanges(p.before ?? {}, p.after ?? {});
  const isEdit = Boolean(p.before && p.after);
  if (!changes && (isEdit || !p.name)) return;
  await recordAudit(service, {
    tenantId: p.tenantId,
    ...(p.actorUserId ? { actor: { userId: p.actorUserId } } : {}),
    action: p.action,
    entityType: p.entityType,
    entityId: p.entityId ?? null,
    before: changes?.before ?? null,
    after: { ...(changes?.after ?? {}), summary: [p.name, isEdit ? changes?.summary : null].filter(Boolean).join(" · ") },
  });
}

/** The line the Activity page shows under an action, when the log kept one. */
export function settingSummary(after: Record<string, unknown> | null): string {
  return typeof after?.summary === "string" ? after.summary : "";
}

/** Room types as settings: one value for each thing that can change on each type. */
export function roomTypeSettings(types: HotelRoomTypeSetup[], names: HotelRoomTypeSetup[] = types): SettingValues {
  const out: SettingValues = {};
  const label = (t: HotelRoomTypeSetup) => {
    const name = names.find((n) => n.id === t.id)?.name ?? t.name;
    return names.filter((n) => n.name === name).length > 1 ? `${name} (${t.id})` : name;
  };
  for (const t of types) {
    const l = label(t);
    out[`${l} name`] = t.name;
    out[`${l} short name`] = t.shortLabel;
    out[`${l} price`] = t.baseRate;
    out[`${l} rooms`] = t.rooms;
    out[`${l} most guests`] = t.maxOccupancy;
    out[`${l} meals`] = t.boardBasis;
  }
  return out;
}
