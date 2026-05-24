import { SupabaseClient } from "@supabase/supabase-js";

export class UserRepository {
  constructor(private readonly db: SupabaseClient) {}

  async findById(id: string) {
    const { data, error } = await this.db
      .from("users")
      .select(
        "id, phone, name, email, avatar_url, city, role, is_active, created_at, updated_at",
      )
      .eq("id", id)
      .single();
    if (error) throw error;
    return data;
  }

  async update(
    id: string,
    fields: { name?: string; email?: string; city?: string },
  ) {
    const { data, error } = await this.db
      .from("users")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("id, name, email, city, updated_at")
      .single();
    if (error) throw error;
    return data;
  }

  async updateAvatar(id: string, avatarUrl: string) {
    const { data, error } = await this.db
      .from("users")
      .update({ avatar_url: avatarUrl, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("avatar_url")
      .single();
    if (error) throw error;
    return data;
  }
}
