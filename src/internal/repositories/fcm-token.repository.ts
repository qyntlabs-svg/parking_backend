import { SupabaseClient } from "@supabase/supabase-js";

export class FcmTokenRepository {
  constructor(private readonly db: SupabaseClient) {}

  /** Upsert a device token for a user (one row per user+token pair). */
  async upsert(userId: string, fcmToken: string): Promise<void> {
    const { error } = await this.db.from("fcm_tokens").upsert(
      {
        user_id: userId,
        fcm_token: fcmToken,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,fcm_token" },
    );
    if (error) throw error;
  }

  /** Remove a specific token (on logout or permission revoked). */
  async remove(userId: string, fcmToken: string): Promise<void> {
    const { error } = await this.db
      .from("fcm_tokens")
      .delete()
      .eq("user_id", userId)
      .eq("fcm_token", fcmToken);
    if (error) throw error;
  }

  /** Get all active tokens for a user (user may have multiple devices). */
  async findByUser(userId: string): Promise<string[]> {
    const { data, error } = await this.db
      .from("fcm_tokens")
      .select("fcm_token")
      .eq("user_id", userId);
    if (error) throw error;
    return (data ?? []).map((r: { fcm_token: string }) => r.fcm_token);
  }
}
