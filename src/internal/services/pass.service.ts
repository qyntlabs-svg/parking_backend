import { v4 as uuidv4 } from "uuid";
import crypto from "crypto";
import { SupabaseClient } from "@supabase/supabase-js";
import { PassRepository } from "../repositories/pass.repository";
import { ParkingRepository } from "../repositories/parking.repository";
import { VehicleRepository } from "../repositories/vehicle.repository";
import { AppError } from "../../pkg/errors/app-error";

const DISCOUNT_BY_MONTHS: Record<number, number> = { 1: 0, 3: 5, 6: 10 };

const generatePassRef = (): string => {
  const year = new Date().getFullYear();
  const seq = crypto.randomInt(10000, 99999);
  return `MP-${year}-${seq}`;
};

const addMonths = (date: Date, months: number): Date => {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
};

export class PassService {
  constructor(
    private readonly passRepo: PassRepository,
    private readonly parkingRepo: ParkingRepository,
    private readonly vehicleRepo: VehicleRepository,
    private readonly db: SupabaseClient,
  ) {}

  async getAvailable(lat?: number, lng?: number) {
    return this.passRepo.findAvailableFacilities(lat, lng);
  }

  async purchase(
    userId: string,
    body: {
      facility_id: string;
      vehicle_id: string;
      duration_months: number;
      payment_id?: string;
    },
  ) {
    const facility = await this.parkingRepo.findById(body.facility_id);
    if (!facility)
      throw new AppError(
        404,
        "FACILITY_NOT_FOUND",
        "No parking facility found with the provided ID",
      );

    // Validate vehicle belongs to user
    const vehicle = await this.vehicleRepo.findById(body.vehicle_id, userId);
    if (!vehicle)
      throw new AppError(404, "VEHICLE_NOT_FOUND", "Vehicle not found or does not belong to you");

    const discountPct = DISCOUNT_BY_MONTHS[body.duration_months] ?? 0;
    const basePrice = Number(facility.monthly_pass_price) * body.duration_months;
    const amountPaid = Math.round(basePrice * (1 - discountPct / 100) * 100) / 100;

    // Find an available slot for this vehicle type
    const vehicleType = vehicle.vehicle_type ?? "four_wheeler";
    const { data: availableSlots } = await this.db
      .from("parking_slots")
      .select("id")
      .eq("facility_id", body.facility_id)
      .eq("vehicle_type", vehicleType)
      .eq("status", "available")
      .limit(20);

    // Exclude slots already assigned to an active pass
    const { data: usedSlotIds } = await this.db
      .from("monthly_passes")
      .select("slot_id")
      .eq("facility_id", body.facility_id)
      .eq("status", "active")
      .not("slot_id", "is", null);

    const usedIds = new Set((usedSlotIds ?? []).map((r: any) => r.slot_id));
    const assignedSlot = (availableSlots ?? []).find((s: any) => !usedIds.has(s.id));
    const slotId = assignedSlot?.id ?? null;

    // If user already has an active pass for this facility — extend its end_date (renewal)
    const existingPasses = await this.passRepo.findActiveByUser(userId);
    const existing = existingPasses.find((p: any) => p.facility_id === body.facility_id);

    if (existing) {
      // Renewal: extend end_date from existing pass end, update start_date to day after
      const renewStart = new Date(existing.end_date);
      renewStart.setDate(renewStart.getDate() + 1);
      const newEnd = addMonths(new Date(existing.end_date), body.duration_months);
      return this.passRepo.update(existing.id, {
        start_date: renewStart.toISOString().split("T")[0],
        end_date: newEnd.toISOString().split("T")[0],
        amount_paid: Number(existing.amount_paid) + amountPaid,
        // Keep existing slot assignment on renewal
      });
    }

    // New pass
    return this.passRepo.create({
      id: uuidv4(),
      user_id: userId,
      vehicle_id: body.vehicle_id,
      facility_id: body.facility_id,
      slot_id: slotId, // assigned slot (null if none available)
      pass_reference: generatePassRef(),
      duration_months: body.duration_months,
      amount_paid: amountPaid,
      discount_pct: discountPct,
      start_date: new Date().toISOString().split("T")[0],
      end_date: addMonths(new Date(), body.duration_months).toISOString().split("T")[0],
      status: "active",
    });
  }

  async getActive(userId: string) {
    const passes = await this.passRepo.findActiveByUser(userId);
    return passes.map((p: any) => ({
      ...p,
      days_remaining: Math.max(
        0,
        Math.ceil((new Date(p.end_date).getTime() - Date.now()) / 86_400_000),
      ),
    }));
  }

  async getHistory(userId: string) {
    return this.passRepo.findHistoryByUser(userId);
  }

  async cancel(id: string, userId: string) {
    const pass = await this.passRepo.findById(id);
    if (!pass || pass.user_id !== userId) {
      throw new AppError(404, "PASS_NOT_FOUND", "No pass found with the provided ID");
    }
    if (pass.status !== "active") {
      throw new AppError(400, "PASS_NOT_CANCELLABLE", "Only active passes can be cancelled");
    }
    await this.passRepo.update(id, { status: "cancelled" });
    return { refund_initiated: true };
  }
}
