import crypto from "crypto";

/**
 * Generates a secure, time-bound QR token for a booking.
 * Token is HMAC-signed to prevent tampering.
 *
 * @param bookingRef - Booking reference (e.g., "BK-2026-A1B2C3D4")
 * @param secret - Secret key for HMAC signing (from config)
 * @param expiresInSeconds - Token expiry duration (default: 24 hours)
 * @returns Object with token and expiry timestamp
 */
export const generateQrToken = (
  bookingRef: string,
  secret: string,
  expiresInSeconds: number = 24 * 60 * 60, // 24 hours default
) => {
  const issuedAt = Date.now();
  const expiresAt = new Date(issuedAt + expiresInSeconds * 1000);

  // Create payload: ref + timestamp
  const payload = `${bookingRef}:${issuedAt}`;

  // Sign with HMAC-SHA256
  const token = crypto.createHmac("sha256", secret).update(payload).digest("hex");

  return {
    token,
    issued_at: issuedAt,
    expires_at: expiresAt.toISOString(),
  };
};

/**
 * Verifies a QR token against a booking reference.
 * Returns true if token is valid and not expired.
 *
 * @param bookingRef - Booking reference to verify against
 * @param token - Token to verify
 * @param issuedAt - Timestamp when token was issued (in milliseconds)
 * @param expiresAt - Token expiry timestamp (ISO string)
 * @param secret - Secret key for HMAC verification
 * @returns true if token is valid and not expired
 */
export const verifyQrToken = (
  bookingRef: string,
  token: string,
  issuedAt: number,
  expiresAt: string,
  secret: string,
  skipExpiryCheck = false, // set true for exit scans — vehicle already inside
): boolean => {
  // Check expiry (skip for exit — token was valid at entry)
  if (!skipExpiryCheck && new Date(expiresAt) < new Date()) {
    return false;
  }

  // Verify HMAC signature
  const payload = `${bookingRef}:${issuedAt}`;
  const expectedToken = crypto.createHmac("sha256", secret).update(payload).digest("hex");

  return token === expectedToken;
};

/**
 * Generates a QR payload object for encoding into QR code.
 * This is what gets stringified and encoded in the QR.
 *
 * @param bookingRef - Booking reference
 * @param token - QR token from database
 * @param issuedAt - Token issued timestamp (in milliseconds)
 * @returns QR payload object
 */
export const generateQrPayload = (bookingRef: string, token: string, issuedAt: number) => ({
  ref: bookingRef,
  ts: issuedAt,
  token,
});
