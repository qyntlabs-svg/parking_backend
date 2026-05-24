import { SupabaseClient } from "@supabase/supabase-js";

export class PassRepository {
  constructor(private readonly db: SupabaseClient) {}

  async create(fields: Record<string, unknown>) {
    const { data, error } = await this.db
      .from("monthly_passes")
      .insert(fields)
      .select("*")
      .single();
    if (error) throw error;
    return data;
  }

  async findActiveByUser(userId: string) {
    const { data, error } = await this.db
      .from("monthly_passes")
      .select(
        `
        id, pass_reference, start_date, end_date, status, amount_paid, facility_id, slot_id,
        parking_facilities(name, address), vehicles(registration_number, nickname),
        parking_slots(slot_number)
      `,
      )
      .eq("user_id", userId)
      .eq("status", "active")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return (data ?? []).map((p: any) => ({
      ...p,
      facility_name: p.parking_facilities?.name ?? null,
      facility_address: p.parking_facilities?.address ?? null,
      vehicle_registration: p.vehicles?.registration_number ?? null,
      vehicle_nickname: p.vehicles?.nickname ?? null,
      slot_number: p.parking_slots?.slot_number ?? null,
      parking_facilities: undefined,
      vehicles: undefined,
      parking_slots: undefined,
    }));
  }

  async findById(id: string) {
    const { data, error } = await this.db.from("monthly_passes").select("*").eq("id", id).single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }

  async findHistoryByUser(userId: string) {
    const { data, error } = await this.db
      .from("monthly_passes")
      .select(
        `
        id, pass_reference, start_date, end_date, amount_paid, status,
        parking_facilities(name)
      `,
      )
      .eq("user_id", userId)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  }

  async update(id: string, fields: Record<string, unknown>) {
    const { data, error } = await this.db
      .from("monthly_passes")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return data;
  }

  async findAvailableFacilities(_lat?: number, _lng?: number) {
    const { data, error } = await this.db
      .from("parking_facilities")
      .select("id, name, address, monthly_pass_price, latitude, longitude, total_slots")
      .eq("is_active", true)
      .not("monthly_pass_price", "is", null)
      .gt("monthly_pass_price", 0);
    if (error) throw error;
    const facilities = data ?? [];
    // Count active passes per facility to show real available slots
    const result = await Promise.all(
      facilities.map(async (f: any) => {
        const { count } = await this.db
          .from("monthly_passes")
          .select("id", { count: "exact", head: true })
          .eq("facility_id", f.id)
          .eq("status", "active");
        return { ...f, available_slots: Math.max(0, f.total_slots - (count ?? 0)) };
      }),
    );
    return result;
  }

  async findByFacility(facilityId: string, status?: string) {
    let query = this.db
      .from("monthly_passes")
      .select(
        `
        pass_reference, start_date, end_date, status,
        vehicles(registration_number, nickname), parking_slots(slot_number)
      `,
      )
      .eq("facility_id", facilityId);

    if (status) query = query.eq("status", status);

    const { data, error } = await query.order("created_at", {
      ascending: false,
    });
    if (error) throw error;
    return data ?? [];
  }

  async findByReference(reference: string) {
    const { data, error } = await this.db
      .from("monthly_passes")
      .select(
        `
        pass_reference, end_date, status,
        vehicles(registration_number), parking_slots(slot_number)
      `,
      )
      .eq("pass_reference", reference)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }
}
