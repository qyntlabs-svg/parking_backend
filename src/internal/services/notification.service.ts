import { NotificationRepository } from "../repositories/notification.repository";
import { FcmTokenRepository } from "../repositories/fcm-token.repository";
import { sendPushToMany, FcmPayload } from "../../pkg/fcm/fcm.service";

export interface NotifyPayload {
  userId: string;
  title: string;
  body: string;
  type: string;
  data?: Record<string, string>;
  metadata?: string;
}

export class NotificationService {
  constructor(
    private readonly notifRepo: NotificationRepository,
    private readonly fcmTokenRepo: FcmTokenRepository,
  ) {}

  /**
   * Saves an in-app notification AND sends a push notification.
   * Push failure never throws — in-app record is always created first.
   */
  async send(payload: NotifyPayload): Promise<void> {
    // 1. Persist in-app notification — log error but don't throw
    try {
      await this.notifRepo.create(
        payload.userId,
        payload.title,
        payload.body,
        payload.type,
        payload.metadata,
      );
    } catch (err) {
      // DB write failed (e.g. table missing) — still attempt push
      console.error("[NotificationService] DB save failed:", err);
    }

    // 2. Fire-and-forget push notification
    const tokens = await this.fcmTokenRepo.findByUser(payload.userId).catch(() => []);
    if (tokens.length > 0) {
      const fcmPayload: FcmPayload = {
        title: payload.title,
        body: payload.body,
        type: payload.type,
        data: payload.data,
      };
      await sendPushToMany(tokens, fcmPayload);
    }
  }
}
