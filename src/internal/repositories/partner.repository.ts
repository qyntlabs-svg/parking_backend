import { SupabaseClient } from "@supabase/supabase-js";

export class PartnerRepository {
  constructor(private readonly db: SupabaseClient) {}

  async findByUserId(userId: string) {
    const { data, error } = await this.db
      .from("partners")
      .select("*")
      .eq("user_id", userId)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }

  async findById(id: string) {
    const { data, error } = await this.db.from("partners").select("*").eq("id", id).single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }

  async create(userId: string, businessName: string) {
    const { data, error } = await this.db
      .from("partners")
      .insert({
        user_id: userId,
        business_name: businessName,
        kyc_status: "pending",
        is_active: false,
        platform_commission_pct: 10,
      })
      .select("id, business_name, kyc_status")
      .single();
    if (error) throw error;
    return data;
  }

  async update(id: string, fields: Record<string, unknown>) {
    const { data, error } = await this.db
      .from("partners")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return data;
  }

  async addKycDocument(partnerId: string, docType: string, fileUrl: string) {
    const { data, error } = await this.db
      .from("partner_kyc_documents")
      .insert({
        partner_id: partnerId,
        doc_type: docType,
        file_url: fileUrl,
        status: "uploaded",
      })
      .select("id, doc_type, status, uploaded_at")
      .single();
    if (error) throw error;
    return data;
  }

  async findAll(kycStatus?: string) {
    let query = this.db.from("partners").select(`
        id, business_name, kyc_status, kyc_address, rejection_reason, created_at,
        parking_facilities(name, address, latitude, longitude),
        partner_kyc_documents(id, doc_type, file_url, status, uploaded_at)
      `);
    if (kycStatus) query = query.eq("kyc_status", kycStatus);
    const { data, error } = await query.order("created_at", { ascending: false });
    if (error) throw error;

    // Flatten facility address as fallback when kyc_address is null
    return (data ?? []).map((v: any) => ({
      ...v,
      display_address: v.kyc_address ?? v.parking_facilities?.address ?? null,
      facility_name: v.parking_facilities?.name ?? null,
      parking_facilities: undefined,
    }));
  }

  async getEarnings(facilityId: string, startDate: string, endDate: string) {
    // Get bookings for this facility in the date range
    const { data: bookings } = await this.db
      .from("bookings")
      .select("id")
      .eq("facility_id", facilityId)
      .gte("created_at", startDate)
      .lte("created_at", endDate);

    if (!bookings?.length) return [];

    const bookingIds = bookings.map((b: any) => b.id);

    const { data, error } = await this.db
      .from("payments")
      .select("amount, platform_fee, partner_share, payment_method, paid_at")
      .eq("status", "success")
      .in("booking_id", bookingIds)
      .gte("paid_at", startDate)
      .lte("paid_at", endDate);
    if (error) throw error;
    return data ?? [];
  }

  async getPayouts(partnerId: string) {
    const { data, error } = await this.db
      .from("payout_transactions")
      .select("id, amount, status, reference_note, initiated_at, completed_at")
      .eq("partner_id", partnerId)
      .order("initiated_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  }
}
