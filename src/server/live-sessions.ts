import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { transportFor } from "./hue-link";
import { streamTransportFor } from "./local-streaming";

/**
 * End the user's live (active or paused) sessions and give the strip back the way it was
 * before kick-off. A running Entertainment stream is stopped first: the bridge ignores
 * REST writes while it streams. Returns how many sessions were ended, and how the strip looked
 * before the first of them, so a session started straight after can restore to that.
 */
export async function endLiveSessions(
  admin: SupabaseClient,
  userId: string,
): Promise<{ ended: number; lightSnapshot: unknown }> {
  const { data: live, error } = await admin
    .from("sessions")
    .select("id, light_snapshot")
    .eq("user_id", userId)
    .in("status", ["active", "paused"])
    .order("created_at", { ascending: true });
  if (error) throw new Error(`read sessions: ${error.message}`);
  if (!live?.length) return { ended: 0, lightSnapshot: null };

  // Best effort: a strip that can't be reached shouldn't stop the session from ending.
  const transport =
    streamTransportFor(userId) ??
    (await transportFor(admin, userId).catch(() => null))?.transport;
  for (const s of live) {
    if (transport && s.light_snapshot)
      await transport.restore(s.light_snapshot).catch(() => {});
  }

  const { error: endError } = await admin
    .from("sessions")
    .update({ status: "ended", ended_at: new Date().toISOString() })
    .in(
      "id",
      live.map((s) => s.id),
    );
  if (endError) throw new Error(`end sessions: ${endError.message}`);
  return {
    ended: live.length,
    lightSnapshot: live.find((s) => s.light_snapshot)?.light_snapshot ?? null,
  };
}
