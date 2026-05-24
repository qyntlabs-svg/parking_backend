import { SupabaseClient } from "@supabase/supabase-js";

export class VehicleRepository {
  constructor(private readonly db: SupabaseClient) {}

  async findAllByUser(userId: string) {
    const { data, error } = await this.db
      .from("vehicles")
      .select(
        "id, registration_number, nickname, model, color_hsl, vehicle_type, is_default, is_active, created_at",
      )
      .eq("user_id", userId)
      .eq("is_active", true)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data;
  }

  async findById(id: string, userId: string) {
    const { data, error } = await this.db
      .from("vehicles")
      .select("*")
      .eq("id", id)
      .eq("user_id", userId)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }

  async findByRegistration(registrationNumber: string) {
    const { data, error } = await this.db
      .from("vehicles")
      .select("id")
      .eq("registration_number", registrationNumber)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }

  async create(userId: string, fields: Record<string, unknown>) {
    const { data, error } = await this.db
      .from("vehicles")
      .insert({ user_id: userId, ...fields, is_active: true })
      .select("id, registration_number, vehicle_type, is_default, created_at")
      .single();
    if (error) throw error;
    return data;
  }

  async update(id: string, userId: string, fields: Record<string, unknown>) {
    const { data, error } = await this.db
      .from("vehicles")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("user_id", userId)
      .select("id, nickname, updated_at")
      .single();
    if (error) throw error;
    return data;
  }

  async softDelete(id: string, userId: string) {
    const { error } = await this.db
      .from("vehicles")
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("user_id", userId);
    if (error) throw error;
  }

  async clearDefault(userId: string) {
    const { error } = await this.db
      .from("vehicles")
      .update({ is_default: false })
      .eq("user_id", userId);
    if (error) throw error;
  }

  async setDefault(id: string, userId: string) {
    const { error } = await this.db
      .from("vehicles")
      .update({ is_default: true, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("user_id", userId);
    if (error) throw error;
  }

  async toggleActive(id: string, userId: string, isActive: boolean) {
    const { data, error } = await this.db
      .from("vehicles")
      .update({ is_active: isActive, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("user_id", userId)
      .select("id, is_active")
      .single();
    if (error) throw error;
    return data;
  }

  async hasActiveBookings(id: string): Promise<boolean> {
    const { count, error } = await this.db
      .from("bookings")
      .select("*", { count: "exact", head: true })
      .eq("vehicle_id", id)
      .in("status", ["pending", "confirmed", "active"]);
    if (error) throw error;
    return (count ?? 0) > 0;
  }
}
