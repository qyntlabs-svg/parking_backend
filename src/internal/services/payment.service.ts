import Razorpay from "razorpay";
import crypto from "crypto";
import { v4 as uuidv4 } from "uuid";
import { PaymentRepository } from "../repositories/payment.repository";
import { BookingRepository } from "../repositories/booking.repository";
import { PartnerRepository } from "../repositories/partner.repository";
import { ParkingRepository } from "../repositories/parking.repository";
import { NotificationService } from "./notification.service";
import { AppError } from "../../pkg/errors/app-error";
import { config } from "../config/config";

export class PaymentService {
  private readonly razorpay: Razorpay;

  constructor(
    private readonly paymentRepo: PaymentRepository,
    private readonly bookingRepo: BookingRepository,
    private readonly partnerRepo: PartnerRepository,
    private readonly parkingRepo: ParkingRepository,
    private readonly notificationService?: NotificationService,
  ) {
    this.razorpay = new Razorpay({
      key_id: config.razorpayKeyId,
      key_secret: config.razorpayKeySecret,
    });
  }

  async createOrder(
    userId: string,
    body: { amount: number; currency: string; booking_id?: string | null; pass_id?: string | null },
  ) {
    // Fix #3: Validate amount against actual booking amount server-side
    if (body.booking_id) {
      const booking = await this.bookingRepo.findById(body.booking_id);
      if (!booking) throw new AppError(404, "BOOKING_NOT_FOUND", "Booking not found");
      if (booking.user_id !== userId) throw new AppError(403, "FORBIDDEN", "Not your booking");

      const expectedPaise = booking.total_amount * 100;
      // Allow ±1 paise rounding tolerance
      if (Math.abs(body.amount - expectedPaise) > 1) {
        throw new AppError(400, "AMOUNT_MISMATCH", "Payment amount does not match booking total");
      }
    }

    const order = await this.razorpay.orders.create({
      amount: body.amount,
      currency: body.currency,
      receipt: uuidv4(),
    });

    await this.paymentRepo.create({
      id: uuidv4(),
      user_id: userId,
      booking_id: body.booking_id ?? null,
      pass_id: body.pass_id ?? null,
      razorpay_order_id: order.id,
      amount: body.amount / 100,
      currency: body.currency,
      status: "pending",
    });

    return {
      razorpay_order_id: order.id,
      amount: body.amount,
      currency: body.currency,
      key_id: config.razorpayKeyId,
    };
  }

  async verifyPayment(
    _userId: string,
    body: {
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
      booking_id?: string | null;
      pass_id?: string | null;
    },
  ) {
    const expectedSignature = crypto
      .createHmac("sha256", config.razorpayKeySecret)
      .update(`${body.razorpay_order_id}|${body.razorpay_payment_id}`)
      .digest("hex");

    if (expectedSignature !== body.razorpay_signature) {
      throw new AppError(
        400,
        "SIGNATURE_MISMATCH",
        "Razorpay payment signature verification failed",
      );
    }

    // Fix 5: Find payment by order_id — no user auth dependency
    const payment = await this.paymentRepo.findByOrderId(body.razorpay_order_id);
    if (!payment) throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment record not found");

    // Prevent double-processing
    if (payment.status === "success") {
      return {
        payment_id: payment.id,
        status: "success",
        amount: payment.amount,
        paid_at: payment.paid_at,
      };
    }

    let platformFee = 0;
    let partnerShare = payment.amount;

    // Use booking_id from payment record if not provided (handles app-resume case)
    const bookingId = body.booking_id ?? payment.booking_id;

    if (bookingId) {
      const booking = await this.bookingRepo.findById(bookingId);
      if (booking) {
        const facility = await this.parkingRepo.findById(booking.facility_id);
        if (facility) {
          const partner = await this.partnerRepo.findById(facility.partner_id);
          if (partner) {
            platformFee =
              Math.round(payment.amount * (partner.platform_commission_pct / 100) * 100) / 100;
            partnerShare = Math.round((payment.amount - platformFee) * 100) / 100;
          }
        }
        await this.bookingRepo.update(bookingId, { payment_status: "paid", status: "confirmed" });

        // Notify user that booking is confirmed after payment
        this.notificationService
          ?.send({
            userId: booking.user_id,
            title: "Booking Confirmed",
            body: `Payment successful. Your parking slot is reserved. Ref: ${booking.booking_reference}`,
            type: "BOOKING_CONFIRMED",
            data: { booking_id: bookingId, booking_reference: booking.booking_reference },
            metadata: JSON.stringify({ booking_id: bookingId }),
          })
          .catch(() => {});
      }
    }

    const updated = await this.paymentRepo.update(payment.id, {
      razorpay_payment_id: body.razorpay_payment_id,
      razorpay_signature: body.razorpay_signature,
      status: "success",
      platform_fee: platformFee,
      partner_share: partnerShare,
      paid_at: new Date().toISOString(),
    });

    return {
      payment_id: updated.id,
      status: "success",
      amount: updated.amount,
      paid_at: updated.paid_at,
    };
  }

  // Fix #12: Automatic Razorpay refund on booking cancellation
  async refundPayment(bookingId: string): Promise<void> {
    const payment = await this.paymentRepo.findByBookingId(bookingId);
    if (!payment || payment.status !== "success" || !payment.razorpay_payment_id) return;

    try {
      await this.razorpay.payments.refund(payment.razorpay_payment_id, {
        amount: Math.round(payment.amount * 100), // back to paise
        speed: "normal",
        notes: { reason: "Booking cancelled by user" },
      });
      await this.paymentRepo.update(payment.id, { status: "refunded" });
    } catch (err) {
      // Log but don't throw — booking is already cancelled, refund can be retried manually
      console.error("[Refund failed]", err);
    }
  }

  async confirmCash(userId: string, body: { booking_id: string; amount: number }) {
    const booking = await this.bookingRepo.findById(body.booking_id);
    if (!booking)
      throw new AppError(404, "BOOKING_NOT_FOUND", "No booking found with the provided ID");
    if (booking.user_id !== userId) throw new AppError(403, "FORBIDDEN", "Not your booking");

    // Cash booking: confirm the slot reservation but keep payment_status = "pending"
    // Actual cash collection is confirmed by the partner at exit via /partner/confirm-cash-exit
    await this.bookingRepo.update(body.booking_id, {
      status: "confirmed",
      payment_status: "pending", // NOT paid yet — partner collects at exit
    });

    return { payment_method: "cash", status: "confirmed" };
  }

  async handleWebhook(rawBody: string, signature: string): Promise<void> {
    // Verify webhook signature
    const expectedSignature = crypto
      .createHmac("sha256", config.razorpayKeySecret)
      .update(rawBody)
      .digest("hex");

    if (expectedSignature !== signature) {
      throw new AppError(400, "INVALID_WEBHOOK_SIGNATURE", "Webhook signature verification failed");
    }

    const event = JSON.parse(rawBody);
    const eventType: string = event.event;
    const paymentEntity = event.payload?.payment?.entity;

    if (!paymentEntity) return;

    const orderId: string = paymentEntity.order_id;
    const paymentId: string = paymentEntity.id;

    const payment = await this.paymentRepo.findByOrderId(orderId);
    if (!payment) return; // Not our payment

    if (eventType === "payment.captured" || eventType === "payment.authorized") {
      // Already processed via verify endpoint — skip if already success
      if (payment.status === "success") return;

      let platformFee = 0;
      let partnerShare = payment.amount;

      if (payment.booking_id) {
        const booking = await this.bookingRepo.findById(payment.booking_id);
        if (booking) {
          const facility = await this.parkingRepo.findById(booking.facility_id);
          if (facility) {
            const partner = await this.partnerRepo.findById(facility.partner_id);
            if (partner) {
              platformFee =
                Math.round(payment.amount * (partner.platform_commission_pct / 100) * 100) / 100;
              partnerShare = Math.round((payment.amount - platformFee) * 100) / 100;
            }
          }
          // Confirm booking via webhook (handles app-closed scenario)
          await this.bookingRepo.update(payment.booking_id, {
            payment_status: "paid",
            status: "confirmed",
          });

          // Notify user via webhook path too
          this.notificationService
            ?.send({
              userId: booking.user_id,
              title: "Booking Confirmed",
              body: `Payment successful. Your parking slot is reserved. Ref: ${booking.booking_reference}`,
              type: "BOOKING_CONFIRMED",
              data: {
                booking_id: payment.booking_id,
                booking_reference: booking.booking_reference,
              },
              metadata: JSON.stringify({ booking_id: payment.booking_id }),
            })
            .catch(() => {});
        }
      }

      await this.paymentRepo.update(payment.id, {
        razorpay_payment_id: paymentId,
        status: "success",
        platform_fee: platformFee,
        partner_share: partnerShare,
        paid_at: new Date().toISOString(),
      });
    } else if (eventType === "payment.failed") {
      // Release slot — mark booking as failed
      if (payment.booking_id) {
        await this.bookingRepo.update(payment.booking_id, {
          status: "failed",
          payment_status: "pending",
        });
      }
      await this.paymentRepo.update(payment.id, { status: "failed" });
    }
  }

  async getHistory(userId: string) {
    return this.paymentRepo.findByUser(userId);
  }
}
