import { SupabaseClient } from "@supabase/supabase-js";

export class AuthRepository {
  constructor(private readonly db: SupabaseClient) {}

  async findUserByPhone(phone: string) {
    const { data, error } = await this.db
      .from("users")
      .select("id, phone, name, role, is_active, created_at")
      .eq("phone", phone)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }

  async createUser(phone: string) {
    const { data, error } = await this.db
      .from("users")
      .insert({ phone, role: "user", is_active: true })
      .select("id, phone, name, role, is_active, created_at")
      .single();
    if (error) throw error;
    return data;
  }

  async findPartnerByUserId(userId: string) {
    const { data, error } = await this.db
      .from("partners")
      .select("id, kyc_status, is_active")
      .eq("user_id", userId)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }
}
