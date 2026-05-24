import { createLogger, format, transports } from "winston";

// Redact sensitive fields from logs
const REDACTED = "[REDACTED]";
const SENSITIVE_KEYS = [
  "token",
  "password",
  "otp",
  "authorization",
  "razorpay_signature",
  "razorpay_key_secret",
  "service_role_key",
];

const redactSensitive = format((info) => {
  const sanitize = (obj: Record<string, unknown>): Record<string, unknown> => {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (SENSITIVE_KEYS.some((k) => key.toLowerCase().includes(k))) {
        result[key] = REDACTED;
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        result[key] = sanitize(value as Record<string, unknown>);
      } else {
        result[key] = value;
      }
    }
    return result;
  };
  return Object.assign(
    info,
    sanitize(info as unknown as Record<string, unknown>),
  );
});

export const logger = createLogger({
  level: process.env.LOG_LEVEL || "info",
  format: format.combine(
    redactSensitive(),
    format.timestamp(),
    format.errors({ stack: true }),
    process.env.NODE_ENV === "production" ? format.json() : format.simple(),
  ),
  transports: [new transports.Console()],
});
