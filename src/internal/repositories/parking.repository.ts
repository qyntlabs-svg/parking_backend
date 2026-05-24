import { SupabaseClient } from "@supabase/supabase-js";

export class ParkingRepository {
  constructor(private readonly db: SupabaseClient) {}

  async findFacilities(filters: {
    lat?: number;
    lng?: number;
    radiusKm?: number;
    vehicleType?: string;
    available?: boolean;
    minPrice?: number;
    maxPrice?: number;
  }) {
    let query = this.db
      .from("parking_facilities")
      .select(
        `
        id, name, address, latitude, longitude, parking_type,
        total_slots, hourly_rate, accepts_two_wheeler, accepts_four_wheeler, is_active,
        parking_slots(status)
      `,
      )
      .eq("is_active", true);

    // Vehicle type filter — treat null acceptance flags as "accepts all"
    if (filters.vehicleType === "two_wheeler") {
      query = query.or("accepts_two_wheeler.eq.true,accepts_two_wheeler.is.null");
    }
    if (filters.vehicleType === "four_wheeler") {
      query = query.or("accepts_four_wheeler.eq.true,accepts_four_wheeler.is.null");
    }
    if (filters.minPrice !== undefined) query = query.gte("hourly_rate", filters.minPrice);
    if (filters.maxPrice !== undefined) query = query.lte("hourly_rate", filters.maxPrice);

    const { data, error } = await query;
    if (error) throw error;

    return (data ?? []).map((f: any) => {
      const slots: { status: string }[] = f.parking_slots ?? [];
      const available_slots = slots.filter((s) => s.status === "available").length;
      const { parking_slots, ...rest } = f;
      return { ...rest, available_slots };
    });
  }

  async findById(id: string) {
    const { data, error } = await this.db
      .from("parking_facilities")
      .select(
        `
        id, name, address, latitude, longitude, parking_type, total_slots,
        slot_prefix, hourly_rate, daily_rate, overstay_penalty_per_hour,
        monthly_pass_price, accepts_two_wheeler, accepts_four_wheeler,
        qr_type, is_active, partner_id, created_at, updated_at
      `,
      )
      .eq("id", id)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }

  async findPhotos(facilityId: string) {
    const { data, error } = await this.db
      .from("parking_photos")
      .select("photo_url, display_order")
      .eq("facility_id", facilityId)
      .order("display_order");
    if (error) throw error;
    return data ?? [];
  }

  async findSlots(
    facilityId: string,
    filters: { vehicleType?: string; floor?: number; startTime?: string; endTime?: string },
  ) {
    const { data: facility } = await this.db
      .from("parking_facilities")
      .select("hourly_rate")
      .eq("id", facilityId)
      .single();

    let query = this.db
      .from("parking_slots")
      .select("id, slot_number, floor, slot_type, vehicle_type, status")
      .eq("facility_id", facilityId);

    if (filters.vehicleType) query = query.eq("vehicle_type", filters.vehicleType);
    if (filters.floor !== undefined) query = query.eq("floor", filters.floor);

    const { data, error } = await query.order("slot_number");
    if (error) throw error;

    const price = Number(facility?.hourly_rate ?? 0);
    const slots = (data ?? []).map((s) => ({ ...s, price }));

    // If time range provided, check which slots have overlapping bookings
    if (filters.startTime && filters.endTime) {
      const { data: bookedSlots } = await this.db
        .from("bookings")
        .select("slot_id")
        .eq("facility_id", facilityId)
        .in("status", ["pending", "confirmed", "active"])
        .lt("start_time", filters.endTime)
        .gt("end_time", filters.startTime);

      const bookedSlotIds = new Set((bookedSlots ?? []).map((b: any) => b.slot_id));

      return slots.map((s) => ({
        ...s,
        // Override status: if slot is physically blocked keep it, otherwise derive from bookings
        status:
          s.status === "blocked" ? "blocked" : bookedSlotIds.has(s.id) ? "occupied" : "available",
      }));
    }

    return slots;
  }

  async getOccupancy(facilityId: string) {
    const { data: facility, error: fErr } = await this.db
      .from("parking_facilities")
      .select("total_slots")
      .eq("id", facilityId)
      .single();
    if (fErr) throw fErr;

    const { count: occupied, error: sErr } = await this.db
      .from("parking_slots")
      .select("*", { count: "exact", head: true })
      .eq("facility_id", facilityId)
      .eq("status", "occupied");
    if (sErr) throw sErr;

    const total = facility?.total_slots ?? 0;
    const occupiedCount = occupied ?? 0;
    return {
      facility_id: facilityId,
      total_slots: total,
      occupied: occupiedCount,
      available: total - occupiedCount,
      occupancy_pct: total > 0 ? Math.round((occupiedCount / total) * 100) : 0,
      updated_at: new Date().toISOString(),
    };
  }

  async findFacilityByPartner(partnerId: string) {
    const { data, error } = await this.db
      .from("parking_facilities")
      .select("*")
      .eq("partner_id", partnerId)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }

  async createFacility(fields: Record<string, unknown>) {
    const { data, error } = await this.db
      .from("parking_facilities")
      .insert(fields)
      .select("*")
      .single();
    if (error) throw error;
    return data;
  }

  async updateFacility(id: string, fields: Record<string, unknown>) {
    const { data, error } = await this.db
      .from("parking_facilities")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return data;
  }

  async createSlots(slots: Record<string, unknown>[]) {
    const { error } = await this.db.from("parking_slots").insert(slots);
    if (error) throw error;
  }

  async findSlotById(slotId: string) {
    const { data, error } = await this.db
      .from("parking_slots")
      .select("*")
      .eq("id", slotId)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }

  async updateSlotStatus(slotId: string, status: string) {
    const { error } = await this.db.from("parking_slots").update({ status }).eq("id", slotId);
    if (error) throw error;
  }

  async findSlotsWithQr(facilityId: string) {
    const { data, error } = await this.db
      .from("parking_slots")
      .select("id, slot_number, qr_code_data")
      .eq("facility_id", facilityId);
    if (error) throw error;
    return data ?? [];
  }

  async updateSlotQr(slotId: string, qrCodeData: string) {
    const { error } = await this.db
      .from("parking_slots")
      .update({ qr_code_data: qrCodeData })
      .eq("id", slotId);
    if (error) throw error;
  }

  async findAllSlots(facilityId: string) {
    const { data, error } = await this.db
      .from("parking_slots")
      .select("id, slot_number, floor, slot_type, vehicle_type, status")
      .eq("facility_id", facilityId)
      .order("slot_number");
    if (error) throw error;
    return data ?? [];
  }

  async updateSlot(slotId: string, fields: Record<string, unknown>) {
    const { data, error } = await this.db
      .from("parking_slots")
      .update(fields)
      .eq("id", slotId)
      .select("*")
      .single();
    if (error) throw error;
    return data;
  }

  async deleteSlot(slotId: string) {
    const { error } = await this.db.from("parking_slots").delete().eq("id", slotId);
    if (error) throw error;
  }
}
