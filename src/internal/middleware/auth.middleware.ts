import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { config } from "../config/config";
import { sendError } from "../../pkg/response/response";

export interface AuthUser {
  id: string;
  phone: string;
  role: string;
  roles: string[];
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

// Fix #22: Simple in-memory token blacklist for logout invalidation
// In production, replace with Redis for multi-process support
const revokedTokens = new Set<string>();

export const revokeToken = (token: string): void => {
  revokedTokens.add(token);
  // Auto-clean after JWT expiry window (15 min default)
  setTimeout(() => revokedTokens.delete(token), 15 * 60 * 1000);
};

export const authenticate = (req: Request, res: Response, next: NextFunction): void => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    sendError(res, 401, "UNAUTHORIZED", "Missing or invalid authentication token");
    return;
  }

  const token = authHeader.slice(7);

  // Fix #22: Reject revoked tokens
  if (revokedTokens.has(token)) {
    sendError(res, 401, "UNAUTHORIZED", "Token has been revoked");
    return;
  }

  try {
    const decoded = jwt.verify(token, config.jwtSecret) as AuthUser;
    if (!decoded.roles) {
      decoded.roles = [decoded.role];
    }
    req.user = decoded;
    next();
  } catch {
    sendError(res, 401, "UNAUTHORIZED", "Missing or invalid authentication token");
  }
};

export const requireRole =
  (...roles: string[]) =>
  (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action");
      return;
    }
    const userRoles = req.user.roles ?? [req.user.role];
    const hasRole = roles.some((r) => userRoles.includes(r));
    if (!hasRole) {
      sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action");
      return;
    }
    next();
  };
