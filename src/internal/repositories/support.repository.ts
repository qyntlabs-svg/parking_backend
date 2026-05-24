import { SupabaseClient } from "@supabase/supabase-js";

export class SupportRepository {
  constructor(private readonly db: SupabaseClient) {}

  async getFaqs() {
    const { data, error } = await this.db
      .from("faqs")
      .select("id, question, answer, category")
      .order("category");
    if (error) throw error;
    return data ?? [];
  }

  async createTicket(fields: Record<string, unknown>) {
    const { data, error } = await this.db
      .from("support_tickets")
      .insert(fields)
      .select("id, status, created_at")
      .single();
    if (error) throw error;
    return data;
  }

  async findTicketsByUser(userId: string) {
    const { data, error } = await this.db
      .from("support_tickets")
      .select("id, subject, status, priority, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  }

  async findTicketById(id: string) {
    const { data, error } = await this.db
      .from("support_tickets")
      .select("*")
      .eq("id", id)
      .single();
    if (error && error.code !== "PGRST116") throw error;
    return data;
  }

  async addMessage(
    ticketId: string,
    senderId: string,
    message: string,
    isStaff: boolean,
  ) {
    const { data, error } = await this.db
      .from("support_messages")
      .insert({
        ticket_id: ticketId,
        sender_id: senderId,
        message,
        is_staff: isStaff,
      })
      .select("id, sent_at")
      .single();
    if (error) throw error;
    return data;
  }
}
