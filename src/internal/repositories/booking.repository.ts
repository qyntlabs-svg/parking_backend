import { SupabaseClient } from "@supabase/supabase-js";

export class BookingRepository {
  constructor(private readonly db: SupabaseClient) {}

  async create(fields: Record<string, unknown>) {
    const { data, error } = await this.db
      .from("bookings")
      .insert(fields)
      .select(
        "id, booking_reference, qr_token, base_amount, total_amount, status, payment_status, created_at",
      )
      .single();
    if (error) throw error;
    return data;
  }

  async findById(id: string) {
    const { data, error } = await this.db
      .from("bookings")
      .select(
        `
        id, booking_reference, qr_token, start_time, end_time, actual_entry_time, actual_exit_time,
        base_amount, overstay_penalty, total_amount, status, payment_status,
        created_at, updated_at, user_id, vehicle_id, facility_id, slot_id
      `,
      )
      .eq("id", id)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }

  async findByUser(userId: string, filters: { status?: string; page: number; limit: number }) {
    const from = (filters.page - 1) * filters.limit;
    const to = from + filters.limit - 1;

    let query = this.db
      .from("bookings")
      .select(
        `
        id, booking_reference, qr_token, start_time, end_time, total_amount, status, payment_status,
        created_at,
        parking_facilities(name), parking_slots(slot_number), vehicles(registration_number, nickname)
      `,
        { count: "exact" },
      )
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .range(from, to);

    if (filters.status) query = query.eq("status", filters.status);

    const { data, error, count } = await query;
    if (error) throw error;

    // Fix #37: Flatten Supabase nested join objects to top-level fields
    const flattened = (data ?? []).map((b: any) => ({
      ...b,
      facility_name: b.parking_facilities?.name ?? null,
      slot_number: b.parking_slots?.slot_number ?? null,
      vehicle_registration: b.vehicles?.registration_number ?? null,
      vehicle_nickname: b.vehicles?.nickname ?? null,
      parking_facilities: undefined,
      parking_slots: undefined,
      vehicles: undefined,
    }));

    return { data: flattened, total: count ?? 0 };
  }

  async update(id: string, fields: Record<string, unknown>) {
    const { data, error } = await this.db
      .from("bookings")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return data;
  }

  async hasSlotOverlap(slotId: string, startTime: string, endTime: string, excludeId?: string) {
    // First expire any pending_payment bookings older than 10 minutes
    const expiryTime = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    await this.db
      .from("bookings")
      .update({ status: "expired" })
      .eq("slot_id", slotId)
      .eq("status", "pending_payment")
      .lt("created_at", expiryTime);

    let query = this.db
      .from("bookings")
      .select("id", { count: "exact", head: true })
      .eq("slot_id", slotId)
      .in("status", ["pending_payment", "confirmed", "active"])
      .lt("start_time", endTime)
      .gt("end_time", startTime);

    if (excludeId) query = query.neq("id", excludeId);

    const { count, error } = await query;
    if (error) throw error;
    return (count ?? 0) > 0;
  }

  async findActiveByFacility(facilityId: string) {
    const now = new Date().toISOString();
    const { data, error } = await this.db
      .from("bookings")
      .select(
        `
        id, booking_reference, start_time, end_time, actual_entry_time, payment_status, status,
        vehicles(registration_number, nickname), parking_slots(slot_number)
      `,
      )
      .eq("facility_id", facilityId)
      .or(
        `status.eq.active,` +
          `and(status.eq.confirmed,end_time.gte.${now}),` +
          `and(status.eq.pending_payment,end_time.gte.${now})`,
      )
      .order("start_time", { ascending: true });
    if (error) throw error;
    return (data ?? []).map((b: any) => ({
      ...b,
      vehicle_registration: b.vehicles?.registration_number ?? null,
      vehicle_nickname: b.vehicles?.nickname ?? null,
      slot_number: b.parking_slots?.slot_number ?? null,
      entry_time: b.actual_entry_time,
      vehicles: undefined,
      parking_slots: undefined,
    }));
  }

  async findDailyLog(facilityId: string, date: string, status?: string) {
    // Use local date boundaries (IST = UTC+5:30)
    const startOfDay = `${date}T00:00:00+05:30`;
    const endOfDay = `${date}T23:59:59+05:30`;

    let query = this.db
      .from("bookings")
      .select(
        `
        id, booking_reference, actual_entry_time, actual_exit_time,
        total_amount, payment_status, status,
        vehicles(registration_number, nickname), parking_slots(slot_number)
      `,
      )
      .eq("facility_id", facilityId)
      .gte("created_at", startOfDay)
      .lte("created_at", endOfDay);

    if (status && status !== "all") query = query.eq("status", status);

    const { data, error } = await query.order("created_at", { ascending: false });
    if (error) throw error;
    return (data ?? []).map((b: any) => ({
      ...b,
      vehicle_registration: b.vehicles?.registration_number ?? null,
      slot_number: b.parking_slots?.slot_number ?? null,
      vehicles: undefined,
      parking_slots: undefined,
    }));
  }

  async findByReference(reference: string) {
    const { data, error } = await this.db
      .from("bookings")
      .select("*, qr_token")
      .eq("booking_reference", reference)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }
}
