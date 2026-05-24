import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { config } from "../internal/config/config";
import { getSupabaseClient } from "../internal/db/supabase";
import { setupRoutes } from "../internal/handlers/routes";
import { requestLogger } from "../internal/middleware/request-logger.middleware";
import { errorHandler, notFoundHandler } from "../internal/middleware/error.middleware";
import { logger } from "../pkg/logger/logger";

const app = express();

// Trust Railway's proxy — required for rate limiting and IP detection behind load balancer
app.set("trust proxy", 1);

// Security headers
app.use(helmet());

// CORS — explicit origin only, no wildcard in production
app.use(cors({ origin: config.corsOrigin, credentials: true }));

// Body parsing with size limit to prevent payload attacks
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

// Request logging
app.use(requestLogger);

// Global rate limiter (per IP)
app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 500,
    standardHeaders: true,
    legacyHeaders: false,
  }),
);

// Health check — no auth required
app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok", timestamp: new Date().toISOString() });
});

// Log every incoming request for debugging
app.use((req, _res, next) => {
  console.log(
    `[REQ] ${req.method} ${req.path} — body keys: ${Object.keys(req.body ?? {}).join(", ") || "none"}`,
  );
  next();
});

// API routes
const db = getSupabaseClient();
setupRoutes(app, db);

// 404 and error handlers — must be last
app.use(notFoundHandler);
app.use(errorHandler);

// Graceful shutdown
const server = app.listen(config.port, () => {
  logger.info(`Smart Park API running on port ${config.port} [${config.nodeEnv}]`);
});

const shutdown = (signal: string) => {
  logger.info(`${signal} received — shutting down gracefully`);
  server.close(() => {
    logger.info("Server closed");
    process.exit(0);
  });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
