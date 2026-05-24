import { SupabaseClient } from "@supabase/supabase-js";

export class ScanRepository {
  constructor(private readonly db: SupabaseClient) {}

  async log(fields: Record<string, unknown>) {
    const { error } = await this.db.from("scan_logs").insert(fields);
    if (error) throw error;
  }
}
