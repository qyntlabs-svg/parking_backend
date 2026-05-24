import { v4 as uuidv4 } from "uuid";
import { BookingRepository } from "../repositories/booking.repository";
import { ParkingRepository } from "../repositories/parking.repository";
import { PaymentService } from "./payment.service";
import { NotificationService } from "./notification.service";
import { AppError } from "../../pkg/errors/app-error";
import { config } from "../config/config";
import { generateQrToken } from "../../pkg/qr/qr-token";

const CANCELLABLE_STATUSES = ["pending", "pending_payment", "confirmed"];

const generateBookingRef = (): string => {
  const year = new Date().getFullYear();
  // Use 8 hex chars from UUID for uniqueness (16^8 = 4 billion combinations)
  const unique = uuidv4().replace(/-/g, "").slice(0, 8).toUpperCase();
  return `BK-${year}-${unique}`;
};

export class BookingService {
  constructor(
    private readonly bookingRepo: BookingRepository,
    private readonly parkingRepo: ParkingRepository,
    private readonly paymentService?: PaymentService,
    private readonly notificationService?: NotificationService,
  ) {}

  async create(
    userId: string,
    body: {
      facility_id: string;
      slot_id: string;
      vehicle_id: string;
      vehicle_type?: string;
      start_time: string;
      end_time: string;
    },
  ) {
    // Fix #16: Validate end_time > start_time on backend
    const startMs = new Date(body.start_time).getTime();
    const endMs = new Date(body.end_time).getTime();
    if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) {
      throw new AppError(400, "INVALID_TIME_RANGE", "End time must be after start time");
    }

    const facility = await this.parkingRepo.findById(body.facility_id);
    if (!facility) throw new AppError(404, "RESOURCE_NOT_FOUND", "Facility or slot not found");

    const slot = await this.parkingRepo.findSlotById(body.slot_id);
    if (!slot || slot.facility_id !== body.facility_id) {
      throw new AppError(404, "RESOURCE_NOT_FOUND", "Facility or slot not found");
    }

    // Validate vehicle type matches slot type
    if (slot.vehicle_type && body.vehicle_type && slot.vehicle_type !== body.vehicle_type) {
      throw new AppError(
        400,
        "VEHICLE_TYPE_MISMATCH",
        `This slot is for ${slot.vehicle_type === "two_wheeler" ? "bikes" : "cars"} only`,
      );
    }

    // Check overlap
    const overlap = await this.bookingRepo.hasSlotOverlap(
      body.slot_id,
      body.start_time,
      body.end_time,
    );
    if (overlap) {
      throw new AppError(
        400,
        "SLOT_UNAVAILABLE",
        "This slot is already booked for the selected time range",
      );
    }

    // Fix #15: Calculate price server-side from DB rate, not client-supplied price
    const durationHours = (endMs - startMs) / 3_600_000;
    const baseAmount = Math.ceil(durationHours * Number(facility.hourly_rate));

    // Generate QR token — expires 2 hours after booking end_time (not a fixed 24h)
    const expiryBuffer = 2 * 60 * 60; // 2 hours grace after end_time
    const expiresInSeconds = Math.max(
      expiryBuffer,
      Math.ceil((endMs - Date.now()) / 1000) + expiryBuffer,
    );
    const { token: qrToken, expires_at: qrTokenExpiresAt } = generateQrToken(
      generateBookingRef(),
      config.jwtSecret,
      expiresInSeconds,
    );

    const bookingRef = generateBookingRef();

    const booking = await this.bookingRepo.create({
      id: uuidv4(),
      user_id: userId,
      vehicle_id: body.vehicle_id,
      facility_id: body.facility_id,
      slot_id: body.slot_id,
      booking_reference: bookingRef,
      qr_token: qrToken,
      qr_token_expires_at: qrTokenExpiresAt,
      start_time: body.start_time,
      end_time: body.end_time,
      base_amount: baseAmount,
      overstay_penalty: 0,
      total_amount: baseAmount,
      status: "pending_payment", // Confirmed only after payment
      payment_status: "pending",
    });

    // NOTE: We do NOT set slot status to "occupied" here.
    // Slot availability is time-based — derived from booking overlap checks in findSlots.
    // Physical "occupied" status is only set when the partner scans the vehicle in.

    return booking;
  }

  async list(userId: string, filters: { status?: string; page?: number; limit?: number }) {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(filters.limit ?? config.defaultPageLimit, config.maxPageLimit);
    const { data, total } = await this.bookingRepo.findByUser(userId, {
      status: filters.status,
      page,
      limit,
    });
    return { data, pagination: { page, limit, total } };
  }

  async getById(id: string, userId: string) {
    const booking = await this.bookingRepo.findById(id);
    if (!booking || booking.user_id !== userId) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "No booking found with the provided ID");
    }
    return booking;
  }

  async cancel(id: string, userId: string) {
    const booking = await this.bookingRepo.findById(id);
    if (!booking || booking.user_id !== userId) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "No booking found with the provided ID");
    }
    if (!CANCELLABLE_STATUSES.includes(booking.status)) {
      throw new AppError(
        400,
        "BOOKING_NOT_CANCELLABLE",
        "Only pending or confirmed bookings can be cancelled",
      );
    }

    await this.bookingRepo.update(id, { status: "cancelled" });

    // NOTE: No slot status update needed — availability is time-based from booking overlap checks.
    // Physical slot status is only managed by partner scan in/out.

    // Fix #12: Trigger automatic Razorpay refund if payment was made
    if (booking.payment_status === "paid" && this.paymentService) {
      await this.paymentService.refundPayment(id);
    }

    // Notify user of cancellation
    this.notificationService
      ?.send({
        userId: booking.user_id,
        title: "Booking Cancelled",
        body: `Your booking ${booking.booking_reference} has been cancelled.`,
        type: "BOOKING_CANCELLED",
        data: { booking_id: id },
        metadata: JSON.stringify({ booking_id: id }),
      })
      .catch(() => {});

    return { refund_initiated: booking.payment_status === "paid" };
  }

  async extend(id: string, userId: string, newEndTime: string) {
    const booking = await this.bookingRepo.findById(id);
    if (!booking || booking.user_id !== userId) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "No booking found with the provided ID");
    }
    if (!["confirmed", "active"].includes(booking.status)) {
      throw new AppError(
        400,
        "BOOKING_NOT_EXTENDABLE",
        "Only active or confirmed bookings can be extended",
      );
    }
    // Validate new end time is actually after current end time
    if (new Date(newEndTime) <= new Date(booking.end_time)) {
      throw new AppError(400, "INVALID_TIME_RANGE", "New end time must be after current end time");
    }

    const facility = await this.parkingRepo.findById(booking.facility_id);
    const additionalHours =
      (new Date(newEndTime).getTime() - new Date(booking.end_time).getTime()) / 3_600_000;
    const additionalAmount = Math.ceil(additionalHours * Number(facility?.hourly_rate ?? 0));
    const newTotal = Number(booking.total_amount) + additionalAmount;

    await this.bookingRepo.update(id, { end_time: newEndTime, total_amount: newTotal });
    return {
      id,
      new_end_time: newEndTime,
      additional_amount: additionalAmount,
      new_total_amount: newTotal,
    };
  }
}
