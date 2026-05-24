import { SupabaseClient } from "@supabase/supabase-js";
import { v4 as uuidv4 } from "uuid";
import { PartnerRepository } from "../repositories/partner.repository";
import { ParkingRepository } from "../repositories/parking.repository";
import { BookingRepository } from "../repositories/booking.repository";
import { ScanRepository } from "../repositories/scan.repository";
import { PassRepository } from "../repositories/pass.repository";
import { NotificationService } from "./notification.service";
import { AppError } from "../../pkg/errors/app-error";
import { config } from "../config/config";
import { verifyQrToken } from "../../pkg/qr/qr-token";

const ALLOWED_DOC_TYPES = ["gov_id", "business_proof", "ownership_proof"];
const ALLOWED_KYC_MIME_TYPES = ["image/jpeg", "image/png", "application/pdf"];

export class PartnerService {
  constructor(
    private readonly partnerRepo: PartnerRepository,
    private readonly parkingRepo: ParkingRepository,
    private readonly bookingRepo: BookingRepository,
    private readonly scanRepo: ScanRepository,
    private readonly passRepo: PassRepository,
    private readonly db: SupabaseClient,
    private readonly notificationService?: NotificationService,
  ) {}

  async register(userId: string, businessName: string) {
    const existing = await this.partnerRepo.findByUserId(userId);
    if (existing) {
      throw new AppError(409, "PARTNER_ALREADY_EXISTS", "User is already registered as a partner");
    }
    return this.partnerRepo.create(userId, businessName);
  }

  async uploadKycDocument(userId: string, docType: string, file: Express.Multer.File) {
    if (!ALLOWED_DOC_TYPES.includes(docType)) {
      throw new AppError(400, "INVALID_DOC_TYPE", "Invalid document type");
    }
    if (!ALLOWED_KYC_MIME_TYPES.includes(file.mimetype)) {
      throw new AppError(400, "INVALID_FILE", "File must be an image or PDF");
    }
    if (file.size > config.maxFileUploadBytes) {
      throw new AppError(400, "INVALID_FILE", "File must be under 5MB");
    }

    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }

    const ext = file.originalname.split(".").pop();
    const storagePath = `kyc/${partner.id}/${docType}.${ext}`;

    const { error } = await this.db.storage.from("partner-kyc").upload(storagePath, file.buffer, {
      contentType: file.mimetype,
      upsert: true,
    });
    if (error) throw error;

    const { data } = this.db.storage.from("partner-kyc").getPublicUrl(storagePath);
    return this.partnerRepo.addKycDocument(partner.id, docType, data.publicUrl);
  }

  async submitKyc(
    userId: string,
    body: {
      address: string;
      latitude: number;
      longitude: number;
      parking_type: string;
      accepts_two_wheeler?: boolean;
      accepts_four_wheeler?: boolean;
    },
  ) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    if (partner.kyc_status === "approved") {
      throw new AppError(400, "KYC_ALREADY_APPROVED", "KYC is already approved");
    }

    await this.partnerRepo.update(partner.id, {
      kyc_status: "pending",
      kyc_address: body.address,
      kyc_latitude: body.latitude,
      kyc_longitude: body.longitude,
      kyc_parking_type: body.parking_type,
      kyc_accepts_two_wheeler: body.accepts_two_wheeler ?? false,
      kyc_accepts_four_wheeler: body.accepts_four_wheeler ?? false,
    });

    return { kyc_status: "pending" };
  }

  async getKycStatus(userId: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    return {
      kyc_status: partner.kyc_status,
      submitted_at: partner.kyc_submitted_at ?? null,
      reviewed_at: partner.kyc_reviewed_at ?? null,
      rejection_reason: partner.rejection_reason ?? null,
    };
  }

  async setupFacility(
    userId: string,
    body: {
      total_slots: number;
      slot_prefix: string;
      hourly_rate: number;
      daily_rate?: number;
      overstay_penalty_per_hour?: number;
      qr_type?: string;
      payout_method: string;
      upi_id?: string;
      bank_account_name?: string;
      bank_account_number?: string;
      bank_ifsc?: string;
      address?: string;
      latitude?: number;
      longitude?: number;
      monthly_pass_price?: number;
      accepts_four_wheeler?: boolean;
      accepts_two_wheeler?: boolean;
    },
  ) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    if (partner.kyc_status !== "approved") {
      throw new AppError(
        403,
        "KYC_NOT_APPROVED",
        "KYC must be approved before setting up a facility",
      );
    }

    const existing = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (existing) {
      // If facility exists but has no location data, patch it from KYC
      if (!existing.latitude && partner.kyc_latitude) {
        await this.parkingRepo.updateFacility(existing.id, {
          address: partner.kyc_address ?? existing.address,
          latitude: partner.kyc_latitude,
          longitude: partner.kyc_longitude,
          parking_type: partner.kyc_parking_type ?? existing.parking_type,
          accepts_two_wheeler: partner.kyc_accepts_two_wheeler ?? existing.accepts_two_wheeler,
          accepts_four_wheeler: partner.kyc_accepts_four_wheeler ?? existing.accepts_four_wheeler,
        });
      }
      throw new AppError(
        409,
        "FACILITY_ALREADY_EXISTS",
        "Facility already configured for this partner",
      );
    }

    // Update payout info on partner record
    await this.partnerRepo.update(partner.id, {
      payout_method: body.payout_method,
      upi_id: body.upi_id ?? null,
      bank_account_name: body.bank_account_name ?? null,
      bank_account_number: body.bank_account_number ?? null,
      bank_ifsc: body.bank_ifsc ?? null,
    });

    const facility = await this.parkingRepo.createFacility({
      id: uuidv4(),
      partner_id: partner.id,
      name: partner.business_name,
      address: body.address ?? partner.kyc_address ?? null,
      latitude: body.latitude ?? partner.kyc_latitude ?? null,
      longitude: body.longitude ?? partner.kyc_longitude ?? null,
      parking_type: partner.kyc_parking_type ?? "open",
      accepts_two_wheeler: body.accepts_two_wheeler ?? partner.kyc_accepts_two_wheeler ?? true,
      accepts_four_wheeler: body.accepts_four_wheeler ?? partner.kyc_accepts_four_wheeler ?? true,
      total_slots: body.total_slots,
      slot_prefix: body.slot_prefix,
      hourly_rate: body.hourly_rate,
      daily_rate: body.daily_rate ?? null,
      monthly_pass_price: body.monthly_pass_price ?? null,
      overstay_penalty_per_hour: body.overstay_penalty_per_hour ?? 0,
      qr_type: body.qr_type ?? "per_gate",
      is_active: true,
    });

    // Auto-generate slots — if facility accepts both types, create equal split
    // If only one type, all slots are that type
    const acceptsBike = body.accepts_two_wheeler ?? partner.kyc_accepts_two_wheeler ?? false;
    const acceptsCar = body.accepts_four_wheeler ?? partner.kyc_accepts_four_wheeler ?? true;

    let slots: Record<string, unknown>[];
    if (acceptsBike && acceptsCar) {
      // Split evenly: first half bikes, second half cars
      const bikeCount = Math.floor(body.total_slots / 2);
      const carCount = body.total_slots - bikeCount;
      slots = [
        ...Array.from({ length: bikeCount }, (_, i) => ({
          id: uuidv4(),
          facility_id: facility.id,
          slot_number: `${body.slot_prefix}${i + 1}`,
          floor: 1,
          slot_type: "regular",
          vehicle_type: "two_wheeler",
          status: "available",
        })),
        ...Array.from({ length: carCount }, (_, i) => ({
          id: uuidv4(),
          facility_id: facility.id,
          slot_number: `${body.slot_prefix}${bikeCount + i + 1}`,
          floor: 1,
          slot_type: "regular",
          vehicle_type: "four_wheeler",
          status: "available",
        })),
      ];
    } else {
      const vehicleType = acceptsBike ? "two_wheeler" : "four_wheeler";
      slots = Array.from({ length: body.total_slots }, (_, i) => ({
        id: uuidv4(),
        facility_id: facility.id,
        slot_number: `${body.slot_prefix}${i + 1}`,
        floor: 1,
        slot_type: "regular",
        vehicle_type: vehicleType,
        status: "available",
      }));
    }
    await this.parkingRepo.createSlots(slots);

    return {
      facility_id: facility.id,
      total_slots: body.total_slots,
      slots_generated: slots.length,
      qr_type: facility.qr_type,
      is_active: facility.is_active,
    };
  }

  async getSetup(userId: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) {
      throw new AppError(404, "FACILITY_NOT_FOUND", "No facility configured yet");
    }

    // Auto-fix: if facility has no vehicle acceptance flags set, default to accepting all
    if (!facility.accepts_two_wheeler && !facility.accepts_four_wheeler) {
      await this.parkingRepo.updateFacility(facility.id, {
        accepts_two_wheeler: true,
        accepts_four_wheeler: true,
      });
    }

    return {
      facility_id: facility.id,
      name: facility.name,
      total_slots: facility.total_slots,
      slot_prefix: facility.slot_prefix,
      hourly_rate: facility.hourly_rate,
      daily_rate: facility.daily_rate,
      monthly_pass_price: facility.monthly_pass_price ?? null,
      overstay_penalty_per_hour: facility.overstay_penalty_per_hour,
      qr_type: facility.qr_type,
      payout_method: partner.payout_method,
      upi_id: partner.upi_id ?? null,
    };
  }

  async updateSetup(
    userId: string,
    body: {
      hourly_rate?: number;
      daily_rate?: number;
      monthly_pass_price?: number;
      overstay_penalty_per_hour?: number;
      qr_type?: string;
      payout_method?: string;
      upi_id?: string;
      address?: string;
      latitude?: number;
      longitude?: number;
    },
  ) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) {
      throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");
    }

    const facilityUpdates: Record<string, unknown> = {};
    if (body.hourly_rate !== undefined) facilityUpdates.hourly_rate = body.hourly_rate;
    if (body.daily_rate !== undefined) facilityUpdates.daily_rate = body.daily_rate;
    if (body.monthly_pass_price !== undefined)
      facilityUpdates.monthly_pass_price = body.monthly_pass_price;
    if (body.overstay_penalty_per_hour !== undefined)
      facilityUpdates.overstay_penalty_per_hour = body.overstay_penalty_per_hour;
    if (body.qr_type !== undefined) facilityUpdates.qr_type = body.qr_type;
    if (body.address !== undefined) facilityUpdates.address = body.address;
    if (body.latitude !== undefined) facilityUpdates.latitude = body.latitude;
    if (body.longitude !== undefined) facilityUpdates.longitude = body.longitude;

    if (Object.keys(facilityUpdates).length > 0) {
      await this.parkingRepo.updateFacility(facility.id, facilityUpdates);
    }

    const partnerUpdates: Record<string, unknown> = {};
    if (body.payout_method !== undefined) partnerUpdates.payout_method = body.payout_method;
    if (body.upi_id !== undefined) partnerUpdates.upi_id = body.upi_id;
    if (Object.keys(partnerUpdates).length > 0) {
      await this.partnerRepo.update(partner.id, partnerUpdates);
    }

    return { updated_at: new Date().toISOString() };
  }

  async getDashboard(userId: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) {
      throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");
    }

    // Auto-fix missing flags so facility shows up for consumers
    const needsPatch =
      (!facility.accepts_two_wheeler && !facility.accepts_four_wheeler) || !facility.is_active;
    if (needsPatch) {
      await this.parkingRepo.updateFacility(facility.id, {
        accepts_two_wheeler: facility.accepts_two_wheeler ?? true,
        accepts_four_wheeler: facility.accepts_four_wheeler ?? true,
        is_active: true,
      });
      // Fix slots with null vehicle_type — default to four_wheeler
      await this.db
        .from("parking_slots")
        .update({ vehicle_type: "four_wheeler" })
        .eq("facility_id", facility.id)
        .is("vehicle_type", null);
    }

    const occupancy = await this.parkingRepo.getOccupancy(facility.id);
    const activeBookings = await this.bookingRepo.findActiveByFacility(facility.id);

    const today = new Date().toISOString().split("T")[0];
    const dailyLog = await this.bookingRepo.findDailyLog(facility.id, today);
    const completedToday = dailyLog.filter((b) => b.status === "completed").length;
    const todayRevenue = dailyLog.reduce((sum, b) => sum + Number(b.total_amount ?? 0), 0);

    return {
      total_slots: occupancy.total_slots,
      occupied_slots: occupancy.occupied,
      available_slots: occupancy.available,
      occupancy_pct: occupancy.occupancy_pct,
      today_revenue: todayRevenue,
      active_bookings: activeBookings.length,
      completed_today: completedToday,
    };
  }

  async getActiveBookings(userId: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) {
      throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");
    }
    const bookings = await this.bookingRepo.findActiveByFacility(facility.id);
    return bookings.map((b) => {
      const elapsedMs = b.actual_entry_time
        ? Date.now() - new Date(b.actual_entry_time).getTime()
        : 0;
      const elapsedHours = Math.floor(elapsedMs / 3_600_000);
      const elapsedMins = Math.floor((elapsedMs % 3_600_000) / 60_000);
      return {
        ...b,
        elapsed: `${elapsedHours}h ${elapsedMins}m`,
      };
    });
  }

  async getDailyLog(userId: string, date: string, status?: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) {
      throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");
    }
    const entries = await this.bookingRepo.findDailyLog(facility.id, date, status);
    const totalRevenue = entries.reduce((sum, e) => sum + Number(e.total_amount ?? 0), 0);
    return {
      date,
      summary: {
        total_sessions: entries.length,
        active: entries.filter((e) => e.status === "active").length,
        completed: entries.filter((e) => e.status === "completed").length,
        total_revenue: totalRevenue,
      },
      entries,
    };
  }

  async processScan(userId: string, qrData: string, scanType: "entry" | "exit") {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) {
      throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");
    }

    let parsed: {
      type?: string;
      ref?: string;
      booking_reference?: string;
      slot_id?: string;
      ts?: number;
      token?: string;
      passId?: string;
    };
    try {
      parsed = JSON.parse(qrData);
    } catch {
      await this.scanRepo.log({
        id: uuidv4(),
        facility_id: facility.id,
        scanned_by_partner_id: partner.id,
        scan_type: scanType,
        result: "invalid",
        scanned_at: new Date().toISOString(),
      });
      return { success: false, result: "invalid", data: {} };
    }

    // Support both ref formats
    const bookingRef = parsed.ref ?? parsed.booking_reference ?? null;

    // ── Monthly pass QR ──────────────────────────────────────────────────────
    if (parsed.type === "monthly-pass" && parsed.passId) {
      return this.validatePassQr(userId, qrData);
    }

    if (!bookingRef) {
      await this.scanRepo.log({
        id: uuidv4(),
        facility_id: facility.id,
        scanned_by_partner_id: partner.id,
        scan_type: scanType,
        result: "invalid",
        scanned_at: new Date().toISOString(),
      });
      return { success: false, result: "invalid", data: {} };
    }

    const booking = await this.bookingRepo.findByReference(bookingRef);
    if (!booking || booking.facility_id !== facility.id) {
      await this.scanRepo.log({
        id: uuidv4(),
        facility_id: facility.id,
        booking_id: booking?.id ?? null,
        scanned_by_partner_id: partner.id,
        scan_type: scanType,
        result: "invalid",
        scanned_at: new Date().toISOString(),
      });
      return { success: false, result: "invalid", data: {} };
    }

    // Auto-detect entry vs exit based on booking state — ignore client-supplied scan_type
    const autoScanType: "entry" | "exit" = booking.actual_entry_time ? "exit" : "entry";

    // Validate QR token if present (new secure format)
    // Skip expiry check for exit scans — vehicle is already inside, token was valid at entry
    if (parsed.token && parsed.ts) {
      const isValid = verifyQrToken(
        bookingRef,
        parsed.token,
        parsed.ts,
        booking.qr_token_expires_at || new Date().toISOString(),
        config.jwtSecret,
        autoScanType === "exit", // skip expiry for exit
      );

      if (!isValid) {
        await this.scanRepo.log({
          id: uuidv4(),
          facility_id: facility.id,
          booking_id: booking.id,
          scanned_by_partner_id: partner.id,
          scan_type: scanType,
          result: "invalid",
          scanned_at: new Date().toISOString(),
        });
        return {
          success: false,
          result: "invalid",
          data: { reason: "QR token expired or invalid" },
        };
      }
    }

    // Guard: already completed
    if (booking.status === "completed" || booking.actual_exit_time) {
      await this.scanRepo.log({
        id: uuidv4(),
        facility_id: facility.id,
        booking_id: booking.id,
        scanned_by_partner_id: partner.id,
        scan_type: autoScanType,
        result: "already_used",
        scanned_at: new Date().toISOString(),
      });
      return {
        success: false,
        result: "already_used",
        data: { booking_reference: bookingRef, reason: "Booking already completed" },
      };
    }

    let result: string;
    let chargeApplied = 0;
    let penaltyApplied = 0;

    if (autoScanType === "entry") {
      await this.bookingRepo.update(booking.id, {
        actual_entry_time: new Date().toISOString(),
        status: "active",
      });
      await this.parkingRepo.updateSlotStatus(booking.slot_id, "occupied");
      result = "success-entry";
    } else {
      const exitTime = new Date();
      const endTime = new Date(booking.end_time);
      let penalty = 0;

      if (exitTime > endTime) {
        const overstayHours = Math.ceil((exitTime.getTime() - endTime.getTime()) / 3_600_000);
        penalty = overstayHours * Number(facility.overstay_penalty_per_hour);
        penaltyApplied = penalty;
      }

      const durationMs = exitTime.getTime() - new Date(booking.actual_entry_time!).getTime();
      const durationHours = Math.ceil(durationMs / 3_600_000);
      chargeApplied = durationHours * Number(facility.hourly_rate);

      const newTotal = chargeApplied + penalty;

      // If payment is pending (cash booking) — do NOT complete yet.
      // Return pending-cash-exit so the partner can confirm cash collected first.
      if (booking.payment_status !== "paid") {
        return {
          success: true,
          result: "pending-cash-exit",
          data: {
            booking_reference: bookingRef,
            booking_id: booking.id,
            charge: chargeApplied,
            penalty: penaltyApplied,
            total: newTotal,
            has_overstay: penalty > 0,
          },
        };
      }

      await this.bookingRepo.update(booking.id, {
        actual_exit_time: exitTime.toISOString(),
        overstay_penalty: penalty,
        total_amount: newTotal,
        status: "completed",
      });
      await this.parkingRepo.updateSlotStatus(booking.slot_id, "available");
      result = "success-exit-paid";
    }

    await this.scanRepo.log({
      id: uuidv4(),
      facility_id: facility.id,
      booking_id: booking.id,
      scanned_by_partner_id: partner.id,
      scan_type: autoScanType,
      result,
      charge_applied: chargeApplied,
      penalty_applied: penaltyApplied,
      scanned_at: new Date().toISOString(),
    });

    // Send push notification to the vehicle owner
    const notifMap: Record<string, { title: string; body: string; type: string }> = {
      "success-entry": {
        title: "Vehicle Entered",
        body: `Your vehicle has entered the parking facility. Ref: ${bookingRef}`,
        type: "VEHICLE_ENTRY",
      },
      "success-exit-paid": {
        title: "Vehicle Exited",
        body: `Your vehicle has exited. Payment complete. Ref: ${bookingRef}`,
        type: "VEHICLE_EXIT",
      },
      "success-exit-unpaid": {
        title: "Vehicle Exited – Payment Due",
        body: `Your vehicle has exited. Please pay ₹${chargeApplied} at the counter. Ref: ${bookingRef}`,
        type: "VEHICLE_EXIT_UNPAID",
      },
      overstay: {
        title: "Overstay Fine Applied",
        body: `Overstay penalty of ₹${penaltyApplied} applied. Total due: ₹${chargeApplied + penaltyApplied}. Ref: ${bookingRef}`,
        type: "OVERSTAY",
      },
    };
    const notif = notifMap[result];
    if (notif) {
      this.notificationService
        ?.send({
          userId: booking.user_id,
          title: notif.title,
          body: notif.body,
          type: notif.type,
          data: { booking_id: booking.id, booking_reference: bookingRef },
          metadata: JSON.stringify({ booking_id: booking.id }),
        })
        .catch(() => {});
    }

    return { success: true, result, data: { booking_reference: bookingRef } };
  }

  async verifyBookingManual(userId: string, bookingRef: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }

    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) {
      throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");
    }

    const booking = await this.bookingRepo.findByReference(bookingRef);
    if (!booking || booking.facility_id !== facility.id) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "Booking not found at this facility");
    }

    // Check booking status
    if (!["confirmed", "active", "pending_payment"].includes(booking.status)) {
      throw new AppError(400, "INVALID_BOOKING_STATUS", `Booking status is ${booking.status}`);
    }

    // Determine if this is entry or exit based on booking status
    const scanType = booking.actual_entry_time ? "exit" : "entry";

    // Return booking details for manual confirmation
    const vehicle = await this.db
      .from("vehicles")
      .select("registration_number, nickname")
      .eq("id", booking.vehicle_id)
      .single();

    return {
      success: true,
      data: {
        booking_reference: booking.booking_reference,
        vehicle_registration: vehicle.data?.registration_number ?? "—",
        vehicle_nickname: vehicle.data?.nickname ?? "—",
        start_time: booking.start_time,
        end_time: booking.end_time,
        actual_entry_time: booking.actual_entry_time,
        status: booking.status,
        payment_status: booking.payment_status,
        scan_type: scanType,
      },
    };
  }

  async confirmManualScan(userId: string, bookingRef: string, scanType: "entry" | "exit") {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }

    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) {
      throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");
    }

    const booking = await this.bookingRepo.findByReference(bookingRef);
    if (!booking || booking.facility_id !== facility.id) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "Booking not found at this facility");
    }

    let result: string;
    let chargeApplied = 0;
    let penaltyApplied = 0;

    if (scanType === "entry") {
      if (booking.actual_entry_time) {
        throw new AppError(400, "ALREADY_ENTERED", "Vehicle has already entered");
      }

      await this.bookingRepo.update(booking.id, {
        actual_entry_time: new Date().toISOString(),
        status: "active",
      });
      await this.parkingRepo.updateSlotStatus(booking.slot_id, "occupied");
      result = "success-entry";
    } else {
      if (!booking.actual_entry_time) {
        throw new AppError(400, "NOT_ENTERED", "Vehicle has not entered yet");
      }

      const exitTime = new Date();
      const endTime = new Date(booking.end_time);
      let penalty = 0;

      if (exitTime > endTime) {
        const overstayHours = Math.ceil((exitTime.getTime() - endTime.getTime()) / 3_600_000);
        penalty = overstayHours * Number(facility.overstay_penalty_per_hour);
        penaltyApplied = penalty;
      }

      const durationMs = exitTime.getTime() - new Date(booking.actual_entry_time).getTime();
      const durationHours = Math.ceil(durationMs / 3_600_000);
      chargeApplied = durationHours * Number(facility.hourly_rate);

      const newTotal = chargeApplied + penalty;
      await this.bookingRepo.update(booking.id, {
        actual_exit_time: exitTime.toISOString(),
        overstay_penalty: penalty,
        total_amount: newTotal,
        status: "completed",
      });
      await this.parkingRepo.updateSlotStatus(booking.slot_id, "available");

      result =
        booking.payment_status === "paid"
          ? "success-exit-paid"
          : penalty > 0
            ? "overstay"
            : "success-exit-unpaid";
    }

    await this.scanRepo.log({
      id: uuidv4(),
      facility_id: facility.id,
      booking_id: booking.id,
      scanned_by_partner_id: partner.id,
      scan_type: scanType,
      result,
      charge_applied: chargeApplied,
      penalty_applied: penaltyApplied,
      scanned_at: new Date().toISOString(),
    });

    // Send push notification to the vehicle owner
    const notifMap: Record<string, { title: string; body: string; type: string }> = {
      "success-entry": {
        title: "Vehicle Entered",
        body: `Your vehicle has entered the parking facility. Ref: ${bookingRef}`,
        type: "VEHICLE_ENTRY",
      },
      "success-exit-paid": {
        title: "Vehicle Exited",
        body: `Your vehicle has exited. Payment complete. Ref: ${bookingRef}`,
        type: "VEHICLE_EXIT",
      },
      "success-exit-unpaid": {
        title: "Vehicle Exited – Payment Due",
        body: `Your vehicle has exited. Please pay ₹${chargeApplied} at the counter. Ref: ${bookingRef}`,
        type: "VEHICLE_EXIT_UNPAID",
      },
      overstay: {
        title: "Overstay Fine Applied",
        body: `Overstay penalty of ₹${penaltyApplied} applied. Total due: ₹${chargeApplied + penaltyApplied}. Ref: ${bookingRef}`,
        type: "OVERSTAY",
      },
    };
    const notif = notifMap[result];
    if (notif) {
      this.notificationService
        ?.send({
          userId: booking.user_id,
          title: notif.title,
          body: notif.body,
          type: notif.type,
          data: { booking_id: booking.id, booking_reference: bookingRef },
          metadata: JSON.stringify({ booking_id: booking.id }),
        })
        .catch(() => {});
    }

    return { success: true, result, data: { booking_reference: bookingRef } };
  }

  /**
   * Called after partner confirms cash was collected from the customer.
   * Completes the booking and frees the slot.
   */
  async confirmCashExit(userId: string, bookingId: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");

    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");

    const booking = await this.bookingRepo.findById(bookingId);
    if (!booking || booking.facility_id !== facility.id) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "Booking not found");
    }
    if (booking.status === "completed") {
      throw new AppError(400, "ALREADY_COMPLETED", "Booking already completed");
    }
    if (!booking.actual_entry_time) {
      throw new AppError(400, "NOT_ENTERED", "Vehicle has not entered yet");
    }

    const exitTime = new Date();
    const endTime = new Date(booking.end_time);
    let penalty = 0;

    if (exitTime > endTime) {
      const overstayHours = Math.ceil((exitTime.getTime() - endTime.getTime()) / 3_600_000);
      penalty = overstayHours * Number(facility.overstay_penalty_per_hour);
    }

    const durationMs = exitTime.getTime() - new Date(booking.actual_entry_time).getTime();
    const durationHours = Math.ceil(durationMs / 3_600_000);
    const chargeApplied = durationHours * Number(facility.hourly_rate);
    const newTotal = chargeApplied + penalty;

    await this.bookingRepo.update(booking.id, {
      actual_exit_time: exitTime.toISOString(),
      overstay_penalty: penalty,
      total_amount: newTotal,
      payment_status: "paid", // cash collected by partner
      status: "completed",
    });
    await this.parkingRepo.updateSlotStatus(booking.slot_id, "available");

    // Create a cash payment record
    await this.db.from("payments").insert({
      id: uuidv4(),
      user_id: booking.user_id,
      booking_id: booking.id,
      amount: newTotal,
      currency: "INR",
      payment_method: "cash",
      status: "success",
      paid_at: exitTime.toISOString(),
    });

    const result = penalty > 0 ? "overstay" : "success-exit-unpaid";

    await this.scanRepo.log({
      id: uuidv4(),
      facility_id: facility.id,
      booking_id: booking.id,
      scanned_by_partner_id: partner.id,
      scan_type: "exit",
      result,
      charge_applied: chargeApplied,
      penalty_applied: penalty,
      scanned_at: exitTime.toISOString(),
    });

    // Notify user
    this.notificationService
      ?.send({
        userId: booking.user_id,
        title: "Vehicle Exited",
        body: `Your vehicle has exited. Cash payment of ₹${newTotal} collected. Ref: ${booking.booking_reference}`,
        type: "VEHICLE_EXIT",
        data: { booking_id: booking.id, booking_reference: booking.booking_reference },
        metadata: JSON.stringify({ booking_id: booking.id }),
      })
      .catch(() => {});

    return {
      success: true,
      result: "success-exit-unpaid",
      data: {
        booking_reference: booking.booking_reference,
        charge: chargeApplied,
        penalty,
        total: newTotal,
      },
    };
  }

  async getQrCodes(userId: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");

    const slots = await this.parkingRepo.findSlotsWithQr(facility.id);

    // Generate and persist QR data for any slots that don't have it yet
    const toUpdate = slots.filter((s: any) => !s.qr_code_data);
    for (const slot of toUpdate) {
      const qrData = JSON.stringify({
        facility_id: facility.id,
        slot_id: slot.id,
        slot_number: slot.slot_number,
        type: "slot-entry",
      });
      await this.parkingRepo.updateSlotQr(slot.id, qrData);
      (slot as any).qr_code_data = qrData;
    }

    return { qr_type: facility.qr_type, qr_codes: slots };
  }

  async getEarnings(userId: string, period: "today" | "week" | "month") {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");

    // Fix: create fresh Date objects for each period — never mutate the same instance
    const endDate = new Date().toISOString();
    let startDate: string;

    if (period === "today") {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      startDate = d.toISOString();
    } else if (period === "week") {
      startDate = new Date(Date.now() - 7 * 24 * 3_600_000).toISOString();
    } else {
      startDate = new Date(Date.now() - 30 * 24 * 3_600_000).toISOString();
    }

    const payments = await this.partnerRepo.getEarnings(facility.id, startDate, endDate);

    const totalRevenue = payments.reduce((sum, p) => sum + Number(p.amount), 0);
    const platformFee = payments.reduce((sum, p) => sum + Number(p.platform_fee ?? 0), 0);
    const partnerShare = payments.reduce((sum, p) => sum + Number(p.partner_share ?? 0), 0);
    const upiCount = payments.filter((p) => p.payment_method === "upi").length;
    const cashCount = payments.filter((p) => p.payment_method === "cash").length;
    const total = payments.length || 1;

    return {
      period,
      total_revenue: totalRevenue,
      platform_fee: platformFee,
      partner_share: partnerShare,
      total_sessions: payments.length,
      avg_per_session:
        payments.length > 0 ? Math.round((totalRevenue / payments.length) * 100) / 100 : 0,
      upi_pct: Math.round((upiCount / total) * 100),
      cash_pct: Math.round((cashCount / total) * 100),
    };
  }

  async getSlots(userId: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");
    return this.parkingRepo.findAllSlots(facility.id);
  }

  async addSlots(
    userId: string,
    body: { count: number; slot_prefix?: string; vehicle_type: "two_wheeler" | "four_wheeler" },
  ) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    if (partner.kyc_status !== "approved") {
      throw new AppError(403, "KYC_NOT_APPROVED", "KYC must be approved before managing slots");
    }
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");

    // Find current max slot number to continue numbering
    const existing = await this.parkingRepo.findAllSlots(facility.id);
    const prefix = body.slot_prefix ?? facility.slot_prefix ?? "A";

    // Extract numeric suffixes from existing slots with same prefix
    const existingNums = existing
      .filter((s: any) => s.slot_number.startsWith(prefix))
      .map((s: any) => parseInt(s.slot_number.replace(prefix, "").replace(/\D/g, ""), 10))
      .filter((n: number) => !isNaN(n));
    const startFrom = existingNums.length > 0 ? Math.max(...existingNums) + 1 : 1;

    const newSlots = Array.from({ length: body.count }, (_, i) => ({
      id: uuidv4(),
      facility_id: facility.id,
      slot_number: `${prefix}${startFrom + i}`,
      floor: 1,
      slot_type: "regular",
      vehicle_type: body.vehicle_type,
      status: "available",
    }));

    await this.parkingRepo.createSlots(newSlots);

    // Update total_slots count on facility
    await this.parkingRepo.updateFacility(facility.id, {
      total_slots: existing.length + body.count,
    });

    return { added: body.count, slots: newSlots.map((s) => s.slot_number) };
  }

  async updateSlot(
    userId: string,
    slotId: string,
    body: { vehicle_type?: string; status?: string; slot_number?: string },
  ) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");

    const slot = await this.parkingRepo.findSlotById(slotId);
    if (!slot || slot.facility_id !== facility.id) {
      throw new AppError(404, "SLOT_NOT_FOUND", "Slot not found");
    }

    const updates: Record<string, unknown> = {};
    if (body.vehicle_type) updates.vehicle_type = body.vehicle_type;
    if (body.status) updates.status = body.status;
    if (body.slot_number) updates.slot_number = body.slot_number;

    return this.parkingRepo.updateSlot(slotId, updates);
  }

  async deleteSlot(userId: string, slotId: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");

    const slot = await this.parkingRepo.findSlotById(slotId);
    if (!slot || slot.facility_id !== facility.id) {
      throw new AppError(404, "SLOT_NOT_FOUND", "Slot not found");
    }
    if (slot.status === "occupied") {
      throw new AppError(400, "SLOT_OCCUPIED", "Cannot delete an occupied slot");
    }

    // Check for any bookings referencing this slot (FK constraint)
    const { count } = await this.db
      .from("bookings")
      .select("id", { count: "exact", head: true })
      .eq("slot_id", slotId);

    if ((count ?? 0) > 0) {
      // Can't hard-delete — block it instead so history is preserved
      await this.parkingRepo.updateSlot(slotId, { status: "blocked" });
      await this.parkingRepo.updateFacility(facility.id, {
        total_slots: Math.max(0, (facility.total_slots ?? 1) - 1),
      });
      return {
        deleted: false,
        blocked: true,
        slotId,
        message: "Slot has booking history — marked as blocked instead",
      };
    }

    await this.parkingRepo.deleteSlot(slotId);
    const remaining = await this.parkingRepo.findAllSlots(facility.id);
    await this.parkingRepo.updateFacility(facility.id, { total_slots: remaining.length });
    return { deleted: true, slotId };
  }

  async getPayouts(userId: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    return this.partnerRepo.getPayouts(partner.id);
  }

  async getPaymentHistory(userId: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");

    // Get all successful payments for bookings at this facility
    const { data, error } = await this.db
      .from("payments")
      .select(
        "id, amount, payment_method, status, paid_at, booking_id, partner_share, platform_fee",
      )
      .in("status", ["success", "refunded"])
      .order("paid_at", { ascending: false })
      .limit(50);

    if (error) throw error;

    // Filter to only payments for this facility's bookings
    if (!data?.length) return [];

    const bookingIds = data.map((p: any) => p.booking_id).filter(Boolean);
    if (!bookingIds.length) return data;

    const { data: bookings } = await this.db
      .from("bookings")
      .select("id")
      .eq("facility_id", facility.id)
      .in("id", bookingIds);

    const facilityBookingIds = new Set((bookings ?? []).map((b: any) => b.id));
    return data.filter((p: any) => facilityBookingIds.has(p.booking_id));
  }

  async getPassHolders(userId: string, status?: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    const facility = await this.parkingRepo.findFacilityByPartner(partner.id);
    if (!facility) {
      throw new AppError(404, "FACILITY_NOT_FOUND", "No facility found");
    }
    const passes = await this.passRepo.findByFacility(facility.id, status);
    return passes.map((p) => ({
      ...p,
      days_remaining: Math.max(
        0,
        Math.ceil((new Date(p.end_date).getTime() - Date.now()) / 86_400_000),
      ),
    }));
  }

  async validatePassQr(userId: string, qrData: string) {
    const partner = await this.partnerRepo.findByUserId(userId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }

    let parsed: { type: string; passId: string };
    try {
      parsed = JSON.parse(qrData);
    } catch {
      return { success: false, result: "invalid", data: {} };
    }

    const pass = await this.passRepo.findByReference(parsed.passId);
    if (!pass) return { success: false, result: "invalid", data: {} };

    const isExpired = pass.status !== "active" || new Date(pass.end_date) < new Date();
    const result = isExpired ? "expired" : "valid";
    const daysRemaining = isExpired
      ? 0
      : Math.ceil((new Date(pass.end_date).getTime() - Date.now()) / 86_400_000);

    return {
      success: true,
      result,
      data: {
        pass_reference: pass.pass_reference,
        valid_until: pass.end_date,
        days_remaining: daysRemaining,
      },
    };
  }

  async approvePartner(partnerId: string) {
    const partner = await this.partnerRepo.findById(partnerId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    await this.partnerRepo.update(partnerId, {
      kyc_status: "approved",
      is_active: true,
      kyc_reviewed_at: new Date().toISOString(),
    });
    // Update user role to "partner" so JWT reflects correct role on next login
    await this.db.from("users").update({ role: "partner" }).eq("id", partner.user_id);
  }

  async rejectPartner(partnerId: string, reason: string) {
    const partner = await this.partnerRepo.findById(partnerId);
    if (!partner) {
      throw new AppError(404, "PARTNER_NOT_FOUND", "Partner not found");
    }
    await this.partnerRepo.update(partnerId, {
      kyc_status: "rejected",
      rejection_reason: reason,
      kyc_reviewed_at: new Date().toISOString(),
    });
  }

  async listPartners(kycStatus?: string) {
    return this.partnerRepo.findAll(kycStatus);
  }
}
