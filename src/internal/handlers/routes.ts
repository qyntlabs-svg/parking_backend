import express, { Application, Router } from "express";

// Helper to safely extract a string path param (Express params are always strings at runtime)
const param = (p: string | string[]): string => (Array.isArray(p) ? p[0] : p);
import multer from "multer";
import { SupabaseClient } from "@supabase/supabase-js";
import { authenticate, requireRole, revokeToken } from "../middleware/auth.middleware";
import { validate } from "../middleware/validate.middleware";
import { sendSuccess, sendMessage, sendPaginated } from "../../pkg/response/response";
import { config } from "../config/config";

// Repositories
import { AuthRepository } from "../repositories/auth.repository";
import { UserRepository } from "../repositories/user.repository";
import { VehicleRepository } from "../repositories/vehicle.repository";
import { ParkingRepository } from "../repositories/parking.repository";
import { BookingRepository } from "../repositories/booking.repository";
import { PassRepository } from "../repositories/pass.repository";
import { PaymentRepository } from "../repositories/payment.repository";
import { NotificationRepository } from "../repositories/notification.repository";
import { SupportRepository } from "../repositories/support.repository";
import { PartnerRepository } from "../repositories/partner.repository";
import { ScanRepository } from "../repositories/scan.repository";

// Services
import { AuthService } from "../services/auth.service";
import { UserService } from "../services/user.service";
import { VehicleService } from "../services/vehicle.service";
import { ParkingService } from "../services/parking.service";
import { BookingService } from "../services/booking.service";
import { PassService } from "../services/pass.service";
import { PaymentService } from "../services/payment.service";
import { PartnerService } from "../services/partner.service";

import { FcmTokenRepository } from "../repositories/fcm-token.repository";
import { NotificationService } from "../services/notification.service";

// Zod schemas
import { z } from "zod";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxFileUploadBytes },
});

// ─── Validation Schemas ───────────────────────────────────────────────────────

const updateProfileSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.string().email().optional(),
  city: z.string().min(1).optional(),
});

const addVehicleSchema = z.object({
  registration_number: z.string().min(1),
  vehicle_type: z.enum(["two_wheeler", "four_wheeler"]),
  nickname: z.string().optional(),
  model: z.string().optional(),
  color_hsl: z.string().optional(),
  is_default: z.boolean().optional(),
});

const updateVehicleSchema = z.object({
  nickname: z.string().optional(),
  model: z.string().optional(),
  color_hsl: z.string().optional(),
});

const toggleActiveSchema = z.object({ is_active: z.boolean() });

const createBookingSchema = z.object({
  facility_id: z.string().uuid(),
  slot_id: z.string().uuid(),
  vehicle_id: z.string().uuid(),
  vehicle_type: z.enum(["two_wheeler", "four_wheeler"]).optional(),
  start_time: z.string().datetime(),
  end_time: z.string().datetime(),
});

const extendBookingSchema = z.object({ new_end_time: z.string().datetime() });

const purchasePassSchema = z.object({
  facility_id: z.string().uuid(),
  vehicle_id: z.string().uuid(),
  duration_months: z.union([z.literal(1), z.literal(3), z.literal(6)]),
  payment_id: z.string().optional(), // optional — cash payments use "cash" string
});

const createOrderSchema = z.object({
  amount: z.number().int().positive(),
  currency: z.string().default("INR"),
  booking_id: z.string().uuid().optional().nullable(),
  pass_id: z.string().uuid().optional().nullable(),
});

const verifyPaymentSchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
  booking_id: z.string().uuid().optional().nullable(),
  pass_id: z.string().uuid().optional().nullable(),
});

const cashConfirmSchema = z.object({
  booking_id: z.string().uuid(),
  amount: z.number().positive(),
});

const partnerRegisterSchema = z.object({ business_name: z.string().min(1) });

const submitKycSchema = z.object({
  address: z.string().min(1),
  latitude: z.number(),
  longitude: z.number(),
  parking_type: z.enum(["open", "covered"]),
  accepts_two_wheeler: z.boolean().optional(),
  accepts_four_wheeler: z.boolean().optional(),
});

const partnerSetupSchema = z.object({
  total_slots: z.number().int().positive(),
  slot_prefix: z.string().min(1),
  hourly_rate: z.number().positive(),
  daily_rate: z.number().positive().optional(),
  monthly_pass_price: z.number().nonnegative().optional(),
  overstay_penalty_per_hour: z.number().nonnegative().optional(),
  qr_type: z.enum(["per_gate", "per_slot"]).optional(),
  payout_method: z.enum(["upi", "bank"]),
  upi_id: z.string().optional(),
  bank_account_name: z.string().optional(),
  bank_account_number: z.string().optional(),
  bank_ifsc: z.string().optional(),
  address: z.string().min(1).optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  accepts_four_wheeler: z.boolean().optional(),
  accepts_two_wheeler: z.boolean().optional(),
});

const updateSetupSchema = z.object({
  hourly_rate: z.number().positive().optional(),
  daily_rate: z.number().positive().optional(),
  monthly_pass_price: z.number().nonnegative().optional(),
  overstay_penalty_per_hour: z.number().nonnegative().optional(),
  qr_type: z.enum(["per_gate", "per_slot"]).optional(),
  payout_method: z.enum(["upi", "bank"]).optional(),
  upi_id: z.string().optional(),
  address: z.string().min(1).optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  // Required fields forwarded by PartnerPinMapScreen (existing values, not changed)
  total_slots: z.number().int().positive().optional(),
  slot_prefix: z.string().optional(),
});

const scanSchema = z.object({
  qr_data: z.string().min(1),
  scan_type: z.enum(["entry", "exit"]),
});

const createTicketSchema = z.object({
  subject: z.string().min(1),
  description: z.string().min(1),
  booking_id: z.string().uuid().optional().nullable(),
  priority: z.enum(["low", "medium", "high"]).default("medium"),
});

const replyTicketSchema = z.object({ message: z.string().min(1) });

const rejectPartnerSchema = z.object({ reason: z.string().min(1) });

// ─── Route Setup ─────────────────────────────────────────────────────────────

export const setupRoutes = (app: Application, db: SupabaseClient): void => {
  // Repositories
  const authRepo = new AuthRepository(db);
  const userRepo = new UserRepository(db);
  const vehicleRepo = new VehicleRepository(db);
  const parkingRepo = new ParkingRepository(db);
  const bookingRepo = new BookingRepository(db);
  const passRepo = new PassRepository(db);
  const paymentRepo = new PaymentRepository(db);
  const notificationRepo = new NotificationRepository(db);
  const supportRepo = new SupportRepository(db);
  const partnerRepo = new PartnerRepository(db);
  const scanRepo = new ScanRepository(db);
  const fcmTokenRepo = new FcmTokenRepository(db);
  const notificationService = new NotificationService(notificationRepo, fcmTokenRepo);

  // Services — paymentService must be created before bookingService
  const authService = new AuthService(authRepo);
  const userService = new UserService(userRepo, db);
  const vehicleService = new VehicleService(vehicleRepo);
  const parkingService = new ParkingService(parkingRepo);
  const passService = new PassService(passRepo, parkingRepo, vehicleRepo, db);
  const paymentService = new PaymentService(
    paymentRepo,
    bookingRepo,
    partnerRepo,
    parkingRepo,
    notificationService,
  );
  const bookingService = new BookingService(
    bookingRepo,
    parkingRepo,
    paymentService,
    notificationService,
  );
  const partnerService = new PartnerService(
    partnerRepo,
    parkingRepo,
    bookingRepo,
    scanRepo,
    passRepo,
    db,
    notificationService,
  );

  const api = Router();

  // ── Auth ──────────────────────────────────────────────────────────────────
  const authRouter = Router();
  authRouter.post("/logout", authenticate, (req, res) => {
    const token = req.headers.authorization?.slice(7);
    if (token) revokeToken(token);
    sendMessage(res, "Logged out successfully");
  });

  // MSG91 Widget verification — POST /auth/verify-msg91
  authRouter.post(
    "/verify-msg91",
    validate(z.object({ accessToken: z.string().min(1) })),
    async (req, res, next) => {
      try {
        const result = await authService.verifyMsg91Token(req.body.accessToken);
        res.status(200).json({ success: true, ...result });
      } catch (err) {
        next(err);
      }
    },
  );

  api.use("/auth", authRouter);

  // ── User Profile ──────────────────────────────────────────────────────────
  const userRouter = Router();
  userRouter.use(authenticate);
  userRouter.get("/profile", async (req, res, next) => {
    try {
      sendSuccess(res, await userService.getProfile(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  userRouter.put("/profile", validate(updateProfileSchema), async (req, res, next) => {
    try {
      sendSuccess(res, await userService.updateProfile(req.user!.id, req.body));
    } catch (err) {
      next(err);
    }
  });
  userRouter.post("/profile/avatar", upload.single("avatar"), async (req, res, next) => {
    try {
      if (!req.file) {
        res.status(400).json({
          success: false,
          error: { code: "INVALID_FILE", message: "No file uploaded" },
        });
        return;
      }
      sendSuccess(res, await userService.uploadAvatar(req.user!.id, req.file));
    } catch (err) {
      next(err);
    }
  });
  api.use("/user", userRouter);

  // ── Vehicles ──────────────────────────────────────────────────────────────
  const vehicleRouter = Router();
  vehicleRouter.use(authenticate);
  vehicleRouter.get("/", async (req, res, next) => {
    try {
      sendSuccess(res, await vehicleService.list(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  vehicleRouter.post("/", validate(addVehicleSchema), async (req, res, next) => {
    try {
      sendSuccess(res, await vehicleService.add(req.user!.id, req.body), 201);
    } catch (err) {
      next(err);
    }
  });
  vehicleRouter.put("/:id", validate(updateVehicleSchema), async (req, res, next) => {
    try {
      sendSuccess(res, await vehicleService.update(param(req.params.id), req.user!.id, req.body));
    } catch (err) {
      next(err);
    }
  });
  vehicleRouter.delete("/:id", async (req, res, next) => {
    try {
      await vehicleService.remove(param(req.params.id), req.user!.id);
      sendMessage(res, "Vehicle removed");
    } catch (err) {
      next(err);
    }
  });
  vehicleRouter.patch("/:id/set-default", async (req, res, next) => {
    try {
      await vehicleService.setDefault(param(req.params.id), req.user!.id);
      sendMessage(res, "Default vehicle updated");
    } catch (err) {
      next(err);
    }
  });
  vehicleRouter.patch(
    "/:id/toggle-active",
    validate(toggleActiveSchema),
    async (req, res, next) => {
      try {
        sendSuccess(
          res,
          await vehicleService.toggleActive(param(req.params.id), req.user!.id, req.body.is_active),
        );
      } catch (err) {
        next(err);
      }
    },
  );
  api.use("/vehicles", vehicleRouter);

  // ── Parking ───────────────────────────────────────────────────────────────
  const parkingRouter = Router();
  parkingRouter.get("/", authenticate, async (req, res, next) => {
    try {
      const { lat, lng, radius_km, vehicle_type, available, min_price, max_price } =
        req.query as Record<string, string>;
      const result = await parkingService.listFacilities({
        lat: lat ? parseFloat(lat) : undefined,
        lng: lng ? parseFloat(lng) : undefined,
        radiusKm: radius_km ? parseFloat(radius_km) : undefined,
        vehicleType: vehicle_type,
        available: available === "true",
        minPrice: min_price ? parseFloat(min_price) : undefined,
        maxPrice: max_price ? parseFloat(max_price) : undefined,
      });
      sendSuccess(res, result);
    } catch (err) {
      next(err);
    }
  });
  parkingRouter.get("/:id", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, await parkingService.getFacilityDetail(param(req.params.id)));
    } catch (err) {
      next(err);
    }
  });
  parkingRouter.get("/:id/slots", authenticate, async (req, res, next) => {
    try {
      const { vehicle_type, floor, start_time, end_time } = req.query as Record<string, string>;
      sendSuccess(
        res,
        await parkingService.getSlots(param(req.params.id), {
          vehicleType: vehicle_type,
          floor: floor ? parseInt(floor, 10) : undefined,
          startTime: start_time,
          endTime: end_time,
        }),
      );
    } catch (err) {
      next(err);
    }
  });
  parkingRouter.get("/:id/occupancy", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, await parkingService.getOccupancy(param(req.params.id)));
    } catch (err) {
      next(err);
    }
  });
  api.use("/parking", parkingRouter);

  // ── Bookings ──────────────────────────────────────────────────────────────
  const bookingRouter = Router();
  bookingRouter.use(authenticate);
  bookingRouter.post("/", validate(createBookingSchema), async (req, res, next) => {
    try {
      sendSuccess(res, await bookingService.create(req.user!.id, req.body), 201);
    } catch (err) {
      next(err);
    }
  });
  bookingRouter.get("/", async (req, res, next) => {
    try {
      const { status, page, limit } = req.query as Record<string, string>;
      const result = await bookingService.list(req.user!.id, {
        status,
        page: page ? parseInt(page, 10) : 1,
        limit: limit ? parseInt(limit, 10) : config.defaultPageLimit,
      });
      sendPaginated(res, result.data as unknown[], result.pagination);
    } catch (err) {
      next(err);
    }
  });
  bookingRouter.get("/:id", async (req, res, next) => {
    try {
      sendSuccess(res, await bookingService.getById(param(req.params.id), req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  bookingRouter.patch("/:id/cancel", async (req, res, next) => {
    try {
      const r = await bookingService.cancel(param(req.params.id), req.user!.id);
      sendMessage(res, "Booking cancelled", r);
    } catch (err) {
      next(err);
    }
  });
  bookingRouter.patch("/:id/extend", validate(extendBookingSchema), async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await bookingService.extend(param(req.params.id), req.user!.id, req.body.new_end_time),
      );
    } catch (err) {
      next(err);
    }
  });
  api.use("/bookings", bookingRouter);

  // ── Monthly Passes ────────────────────────────────────────────────────────
  const passRouter = Router();
  passRouter.use(authenticate);
  passRouter.get("/monthly/available", async (req, res, next) => {
    try {
      const { lat, lng } = req.query as Record<string, string>;
      sendSuccess(
        res,
        await passService.getAvailable(
          lat ? parseFloat(lat) : undefined,
          lng ? parseFloat(lng) : undefined,
        ),
      );
    } catch (err) {
      next(err);
    }
  });
  passRouter.post("/monthly", validate(purchasePassSchema), async (req, res, next) => {
    try {
      sendSuccess(res, await passService.purchase(req.user!.id, req.body), 201);
    } catch (err) {
      next(err);
    }
  });
  passRouter.get("/monthly/active", async (req, res, next) => {
    try {
      sendSuccess(res, await passService.getActive(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  passRouter.get("/monthly/history", async (req, res, next) => {
    try {
      sendSuccess(res, await passService.getHistory(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  passRouter.patch("/monthly/:id/cancel", async (req, res, next) => {
    try {
      const r = await passService.cancel(param(req.params.id), req.user!.id);
      sendMessage(res, "Pass cancelled", r);
    } catch (err) {
      next(err);
    }
  });
  api.use("/passes", passRouter);

  // ── Payments ──────────────────────────────────────────────────────────────
  const paymentRouter = Router();
  // Order creation requires auth; verify does not (handles app-resume token loss)
  paymentRouter.post(
    "/razorpay/order",
    authenticate,
    validate(createOrderSchema),
    async (req, res, next) => {
      try {
        sendSuccess(res, await paymentService.createOrder(req.user!.id, req.body), 201);
      } catch (err) {
        next(err);
      }
    },
  );
  paymentRouter.post("/razorpay/verify", validate(verifyPaymentSchema), async (req, res, next) => {
    try {
      const userId = req.user?.id ?? "anonymous";
      sendSuccess(res, await paymentService.verifyPayment(userId, req.body));
    } catch (err) {
      next(err);
    }
  });
  paymentRouter.post(
    "/cash/confirm",
    authenticate,
    validate(cashConfirmSchema),
    async (req, res, next) => {
      try {
        sendSuccess(res, await paymentService.confirmCash(req.user!.id, req.body));
      } catch (err) {
        next(err);
      }
    },
  );
  paymentRouter.get("/history", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, await paymentService.getHistory(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  api.use("/payments", paymentRouter);

  // ── Razorpay Payment Callback — accepts both GET and POST ────────────────
  const razorpayCallback = (req: any, res: any) => {
    const params = { ...req.query, ...req.body } as Record<string, string>;
    const { razorpay_payment_id, razorpay_order_id, razorpay_signature, error_code } = params;
    if (error_code || !razorpay_payment_id) {
      res.redirect(`smartpark://payment?status=failed&error=${error_code ?? "cancelled"}`);
    } else {
      res.redirect(
        `smartpark://payment?status=success&payment_id=${razorpay_payment_id}&order_id=${razorpay_order_id}&signature=${razorpay_signature}`,
      );
    }
  };
  app.get("/v1/payments/callback", razorpayCallback);
  app.post("/v1/payments/callback", razorpayCallback);

  // ── Razorpay Webhook (no auth — verified by signature) ───────────────────
  app.post("/v1/payments/webhook", express.raw({ type: "application/json" }), async (req, res) => {
    try {
      const signature = req.headers["x-razorpay-signature"] as string;
      if (!signature) {
        res.status(400).json({ success: false, error: "Missing signature" });
        return;
      }
      await paymentService.handleWebhook(req.body.toString(), signature);
      res.status(200).json({ success: true });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // ── Notifications ─────────────────────────────────────────────────────────
  const notifRouter = Router();
  notifRouter.use(authenticate);
  notifRouter.get("/", async (req, res, next) => {
    try {
      const unreadOnly = req.query.unread_only === "true";
      sendSuccess(res, await notificationRepo.findByUser(req.user!.id, unreadOnly));
    } catch (err) {
      next(err);
    }
  });
  notifRouter.patch("/read-all", async (req, res, next) => {
    try {
      await notificationRepo.markAllRead(req.user!.id);
      sendMessage(res, "All notifications marked as read");
    } catch (err) {
      next(err);
    }
  });
  notifRouter.patch("/:id/read", async (req, res, next) => {
    try {
      await notificationRepo.markOneRead(param(req.params.id), req.user!.id);
      sendMessage(res, "Notification marked as read");
    } catch (err) {
      next(err);
    }
  });
  notifRouter.delete("/:id", async (req, res, next) => {
    try {
      await notificationRepo.delete(param(req.params.id), req.user!.id);
      sendMessage(res, "Notification deleted");
    } catch (err) {
      next(err);
    }
  });
  api.use("/notifications", notifRouter);

  // ── Device Token (FCM) ────────────────────────────────────────────────────
  const deviceRouter = Router();
  deviceRouter.use(authenticate);
  deviceRouter.post(
    "/register",
    validate(z.object({ fcm_token: z.string().min(1) })),
    async (req, res, next) => {
      try {
        await fcmTokenRepo.upsert(req.user!.id, req.body.fcm_token);
        sendMessage(res, "Device token registered");
      } catch (err) {
        next(err);
      }
    },
  );
  deviceRouter.delete(
    "/unregister",
    validate(z.object({ fcm_token: z.string().min(1) })),
    async (req, res, next) => {
      try {
        await fcmTokenRepo.remove(req.user!.id, req.body.fcm_token);
        sendMessage(res, "Device token removed");
      } catch (err) {
        next(err);
      }
    },
  );
  api.use("/device", deviceRouter);

  // ── Partner ────────────────────────────────────────────────────────────────
  const partnerRouter = Router();
  partnerRouter.use(authenticate);
  partnerRouter.post("/register", validate(partnerRegisterSchema), async (req, res, next) => {
    try {
      sendSuccess(res, await partnerService.register(req.user!.id, req.body.business_name), 201);
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.post("/kyc/documents", upload.single("file"), async (req, res, next) => {
    try {
      if (!req.file) {
        res.status(400).json({
          success: false,
          error: { code: "INVALID_FILE", message: "No file uploaded" },
        });
        return;
      }
      sendSuccess(
        res,
        await partnerService.uploadKycDocument(req.user!.id, req.body.doc_type, req.file),
      );
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.post("/kyc/submit", validate(submitKycSchema), async (req, res, next) => {
    try {
      const r = await partnerService.submitKyc(req.user!.id, req.body);
      sendMessage(res, "KYC submitted for review", r);
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.get("/kyc/status", async (req, res, next) => {
    try {
      sendSuccess(res, await partnerService.getKycStatus(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  // ── Partner status check (used by frontend to determine routing) ──────────
  partnerRouter.get("/status", async (req, res, next) => {
    try {
      const partner = await partnerRepo.findByUserId(req.user!.id);
      if (!partner) {
        res.status(200).json({
          success: true,
          data: { registered: false, kyc_status: null, is_active: false },
        });
        return;
      }
      res.status(200).json({
        success: true,
        data: {
          registered: true,
          kyc_status: partner.kyc_status,
          is_active: partner.is_active,
          rejection_reason: partner.rejection_reason ?? null,
        },
      });
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.post("/setup", validate(partnerSetupSchema), async (req, res, next) => {
    try {
      sendSuccess(res, await partnerService.setupFacility(req.user!.id, req.body), 201);
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.get("/setup", async (req, res, next) => {
    try {
      sendSuccess(res, await partnerService.getSetup(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.put("/setup", validate(updateSetupSchema), async (req, res, next) => {
    try {
      sendMessage(res, "Setup updated", await partnerService.updateSetup(req.user!.id, req.body));
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.get("/dashboard", requireRole("partner"), async (req, res, next) => {
    try {
      sendSuccess(res, await partnerService.getDashboard(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.get("/bookings/active", requireRole("partner"), async (req, res, next) => {
    try {
      sendSuccess(res, await partnerService.getActiveBookings(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.get("/bookings/daily-log", requireRole("partner"), async (req, res, next) => {
    try {
      const { date, status } = req.query as Record<string, string>;
      const logDate = date ?? new Date().toISOString().split("T")[0];
      sendSuccess(res, await partnerService.getDailyLog(req.user!.id, logDate, status));
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.post(
    "/scan",
    requireRole("partner"),
    validate(scanSchema),
    async (req, res, next) => {
      try {
        const result = await partnerService.processScan(
          req.user!.id,
          req.body.qr_data,
          req.body.scan_type,
        );
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );
  partnerRouter.post(
    "/verify-booking",
    requireRole("partner"),
    validate(z.object({ ref: z.string().min(1) })),
    async (req, res, next) => {
      try {
        const result = await partnerService.verifyBookingManual(req.user!.id, req.body.ref);
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );
  partnerRouter.post(
    "/confirm-cash-exit",
    requireRole("partner"),
    validate(z.object({ booking_id: z.string().uuid() })),
    async (req, res, next) => {
      try {
        const result = await partnerService.confirmCashExit(req.user!.id, req.body.booking_id);
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );
  partnerRouter.post(
    "/confirm-scan",
    requireRole("partner"),
    validate(
      z.object({
        ref: z.string().min(1),
        scan_type: z.enum(["entry", "exit"]),
      }),
    ),
    async (req, res, next) => {
      try {
        const result = await partnerService.confirmManualScan(
          req.user!.id,
          req.body.ref,
          req.body.scan_type,
        );
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );
  partnerRouter.get("/slots", requireRole("partner"), async (req, res, next) => {
    try {
      sendSuccess(res, await partnerService.getSlots(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.post(
    "/slots",
    requireRole("partner"),
    validate(
      z.object({
        count: z.number().int().positive().max(200),
        slot_prefix: z.string().optional(),
        vehicle_type: z.enum(["two_wheeler", "four_wheeler"]),
      }),
    ),
    async (req, res, next) => {
      try {
        sendSuccess(res, await partnerService.addSlots(req.user!.id, req.body), 201);
      } catch (err) {
        next(err);
      }
    },
  );
  partnerRouter.patch(
    "/slots/:slotId",
    requireRole("partner"),
    validate(
      z.object({
        vehicle_type: z.enum(["two_wheeler", "four_wheeler"]).optional(),
        status: z.enum(["available", "blocked"]).optional(),
        slot_number: z.string().optional(),
      }),
    ),
    async (req, res, next) => {
      try {
        sendSuccess(
          res,
          await partnerService.updateSlot(req.user!.id, param(req.params.slotId), req.body),
        );
      } catch (err) {
        next(err);
      }
    },
  );
  partnerRouter.delete("/slots/:slotId", requireRole("partner"), async (req, res, next) => {
    try {
      sendSuccess(res, await partnerService.deleteSlot(req.user!.id, param(req.params.slotId)));
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.get("/qr", requireRole("partner"), async (req, res, next) => {
    try {
      sendSuccess(res, await partnerService.getQrCodes(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.get("/earnings", requireRole("partner"), async (req, res, next) => {
    try {
      const period = (req.query.period as "today" | "week" | "month") ?? "today";
      sendSuccess(res, await partnerService.getEarnings(req.user!.id, period));
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.get("/earnings/payments", requireRole("partner"), async (req, res, next) => {
    try {
      sendSuccess(res, await partnerService.getPaymentHistory(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.get("/payouts", requireRole("partner"), async (req, res, next) => {
    try {
      sendSuccess(res, await partnerService.getPayouts(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.get("/passes/monthly", requireRole("partner"), async (req, res, next) => {
    try {
      sendSuccess(
        res,
        await partnerService.getPassHolders(req.user!.id, req.query.status as string),
      );
    } catch (err) {
      next(err);
    }
  });
  partnerRouter.post("/passes/validate", requireRole("partner"), async (req, res, next) => {
    try {
      res.status(200).json(await partnerService.validatePassQr(req.user!.id, req.body.qr_data));
    } catch (err) {
      next(err);
    }
  });
  api.use("/partner", partnerRouter);

  // ── Support ───────────────────────────────────────────────────────────────
  const supportRouter = Router();
  supportRouter.get("/faq", async (_req, res, next) => {
    try {
      sendSuccess(res, await supportRepo.getFaqs());
    } catch (err) {
      next(err);
    }
  });
  supportRouter.post(
    "/tickets",
    authenticate,
    validate(createTicketSchema),
    async (req, res, next) => {
      try {
        const ticket = await supportRepo.createTicket({
          ...req.body,
          user_id: req.user!.id,
        });
        sendSuccess(
          res,
          {
            ticket_id: ticket.id,
            status: ticket.status,
            created_at: ticket.created_at,
          },
          201,
        );
      } catch (err) {
        next(err);
      }
    },
  );
  supportRouter.get("/tickets", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, await supportRepo.findTicketsByUser(req.user!.id));
    } catch (err) {
      next(err);
    }
  });
  supportRouter.post(
    "/tickets/:id/reply",
    authenticate,
    validate(replyTicketSchema),
    async (req, res, next) => {
      try {
        const msg = await supportRepo.addMessage(
          param(req.params.id),
          req.user!.id,
          req.body.message,
          false,
        );
        sendSuccess(res, { message_id: msg.id, sent_at: msg.sent_at }, 201);
      } catch (err) {
        next(err);
      }
    },
  );
  api.use("/support", supportRouter);

  // ── Admin ─────────────────────────────────────────────────────────────────
  const adminRouter = Router();
  adminRouter.use(authenticate, requireRole("admin"));
  adminRouter.get("/partners", async (req, res, next) => {
    try {
      sendSuccess(res, await partnerService.listPartners(req.query.kyc_status as string));
    } catch (err) {
      next(err);
    }
  });
  adminRouter.patch("/partners/:id/approve", async (req, res, next) => {
    try {
      await partnerService.approvePartner(param(req.params.id));
      sendMessage(res, "Partner approved");
    } catch (err) {
      next(err);
    }
  });
  adminRouter.patch(
    "/partners/:id/reject",
    validate(rejectPartnerSchema),
    async (req, res, next) => {
      try {
        await partnerService.rejectPartner(param(req.params.id), req.body.reason);
        sendMessage(res, "Partner rejected");
      } catch (err) {
        next(err);
      }
    },
  );
  adminRouter.get("/analytics", async (_req, res, next) => {
    try {
      // Aggregate counts from DB
      const [users, partners, bookings, payments, passes] = await Promise.all([
        db.from("users").select("*", { count: "exact", head: true }),
        db.from("partners").select("*", { count: "exact", head: true }),
        db.from("bookings").select("*", { count: "exact", head: true }),
        db.from("payments").select("amount, platform_fee").eq("status", "success"),
        db
          .from("monthly_passes")
          .select("*", { count: "exact", head: true })
          .eq("status", "active"),
      ]);
      const totalRevenue = (payments.data ?? []).reduce((s, p) => s + Number(p.amount), 0);
      const platformFee = (payments.data ?? []).reduce(
        (s, p) => s + Number(p.platform_fee ?? 0),
        0,
      );
      sendSuccess(res, {
        total_users: users.count ?? 0,
        total_partners: partners.count ?? 0,
        total_bookings: bookings.count ?? 0,
        total_revenue: totalRevenue,
        platform_fee_collected: platformFee,
        active_passes: passes.count ?? 0,
      });
    } catch (err) {
      next(err);
    }
  });
  api.use("/admin", adminRouter);

  app.use("/v1", api);
};
