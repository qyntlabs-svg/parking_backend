import admin from "firebase-admin";
import { logger } from "../logger/logger";

let initialized = false;

/**
 * Lazily initializes Firebase Admin SDK using the service account JSON
 * stored in the FIREBASE_SERVICE_ACCOUNT_JSON environment variable.
 * Safe to call multiple times — only initializes once.
 */
const getApp = (): admin.app.App | null => {
  if (!initialized) {
    const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!serviceAccountJson) {
      // Push notifications disabled — no service account configured
      return null;
    }
    try {
      const serviceAccount = JSON.parse(serviceAccountJson);
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
      initialized = true;
    } catch (err) {
      logger.warn(`Firebase init failed: ${err}`);
      return null;
    }
  }
  // Return null if init was skipped (no env var)
  if (!initialized) return null;
  return admin.app();
};

export interface FcmPayload {
  title: string;
  body: string;
  type: string;
  data?: Record<string, string>;
}

/**
 * Sends a push notification to a single FCM token.
 * Silently swallows errors so a failed push never breaks the main flow.
 */
export const sendPushNotification = async (
  fcmToken: string,
  payload: FcmPayload,
): Promise<void> => {
  try {
    const app = getApp();
    if (!app) return; // Firebase not configured — skip silently
    const message: admin.messaging.Message = {
      token: fcmToken,
      notification: {
        title: payload.title,
        body: payload.body,
      },
      data: {
        type: payload.type,
        ...(payload.data ?? {}),
      },
      android: {
        priority: "high",
        notification: {
          sound: "default",
          channelId: "smartpark_default",
        },
      },
      apns: {
        payload: {
          aps: {
            sound: "default",
            badge: 1,
          },
        },
      },
    };

    await app.messaging().send(message);
    logger.info(`FCM sent [${payload.type}] to token ...${fcmToken.slice(-8)}`);
  } catch (err: any) {
    // Log but never throw — push failure must not break booking/scan flows
    logger.warn(`FCM send failed: ${err?.message ?? err}`);
  }
};

/**
 * Sends to multiple tokens in one batch (up to 500 per FCM limit).
 */
export const sendPushToMany = async (fcmTokens: string[], payload: FcmPayload): Promise<void> => {
  if (!fcmTokens.length) return;
  await Promise.all(fcmTokens.map((t) => sendPushNotification(t, payload)));
};
