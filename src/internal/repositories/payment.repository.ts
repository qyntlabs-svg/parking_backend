import { SupabaseClient } from "@supabase/supabase-js";

export class PaymentRepository {
  constructor(private readonly db: SupabaseClient) {}

  async create(fields: Record<string, unknown>) {
    const { data, error } = await this.db.from("payments").insert(fields).select("*").single();
    if (error) throw error;
    return data;
  }

  async findByOrderId(razorpayOrderId: string) {
    const { data, error } = await this.db
      .from("payments")
      .select("*")
      .eq("razorpay_order_id", razorpayOrderId)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }

  async update(id: string, fields: Record<string, unknown>) {
    const { data, error } = await this.db
      .from("payments")
      .update(fields)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return data;
  }

  async findByUser(userId: string) {
    const { data, error } = await this.db
      .from("payments")
      .select("id, amount, payment_method, status, paid_at, booking_id, pass_id")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  }

  async findByBookingId(bookingId: string) {
    const { data, error } = await this.db
      .from("payments")
      .select("id, amount, status, razorpay_payment_id")
      .eq("booking_id", bookingId)
      .eq("status", "success")
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }
}
