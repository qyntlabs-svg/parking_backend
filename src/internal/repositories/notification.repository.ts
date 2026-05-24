import { SupabaseClient } from "@supabase/supabase-js";

export class NotificationRepository {
  constructor(private readonly db: SupabaseClient) {}

  async findByUser(userId: string, unreadOnly?: boolean) {
    let query = this.db
      .from("notifications")
      .select("id, title, body, type, is_read, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });

    if (unreadOnly) query = query.eq("is_read", false);

    const { data, error } = await query;
    if (error) throw error;
    return data ?? [];
  }

  async markAllRead(userId: string) {
    const { error } = await this.db
      .from("notifications")
      .update({ is_read: true })
      .eq("user_id", userId);
    if (error) throw error;
  }

  async markOneRead(id: string, userId: string) {
    const { error } = await this.db
      .from("notifications")
      .update({ is_read: true })
      .eq("id", id)
      .eq("user_id", userId);
    if (error) throw error;
  }

  async delete(id: string, userId: string) {
    const { error } = await this.db
      .from("notifications")
      .delete()
      .eq("id", id)
      .eq("user_id", userId);
    if (error) throw error;
  }

  async create(
    userId: string,
    title: string,
    body: string,
    type: string,
    metadata?: string,
  ) {
    const { error } = await this.db
      .from("notifications")
      .insert({ user_id: userId, title, body, type, metadata, is_read: false });
    if (error) throw error;
  }
}
