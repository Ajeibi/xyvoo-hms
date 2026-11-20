/**
 * HMS_PWA: the department apps (install, offline, push badges).
 *
 * Every feature is on for every plan while features are being built. Once the tiers are
 * decided, set HMS_PWA_GATING=on and change HMS_PWA_PLANS below: that is the only place.
 * Same switch pattern as STORE_PLAN_GATING in src/lib/store/features.ts.
 */
export type HmsPwaPlan = "free" | "standard" | "enterprise";

/** The plans that get the department apps once gating is on. */
export const HMS_PWA_PLANS: readonly HmsPwaPlan[] = ["standard", "enterprise"];

export function hmsPwaGatingOn() {
  return process.env.HMS_PWA_GATING === "on";
}

export function hmsPwaEnabled(plan?: string | null) {
  if (!hmsPwaGatingOn()) return true;
  return (HMS_PWA_PLANS as readonly string[]).includes(plan ?? "free");
}
