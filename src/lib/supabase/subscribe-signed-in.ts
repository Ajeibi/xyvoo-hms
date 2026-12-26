import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

/**
 * Starts a live channel once the person's sign-in is attached to the connection. Subscribing straight away after a
 * full page load joins as a visitor, and the database then sends that channel nothing. Returns a function that stops
 * it if it hasn't started yet.
 */
export function subscribeSignedIn(supabase: SupabaseClient, channel: RealtimeChannel, onStatus: (status: string) => void) {
  let stopped = false;
  void supabase.realtime
    .setAuth()
    .catch(() => undefined)
    .then(() => {
      if (!stopped) channel.subscribe(onStatus);
    });
  return () => {
    stopped = true;
  };
}
