import { Request, Response, NextFunction } from "express";
import { AppError } from "../../pkg/errors/app-error";
import { sendError } from "../../pkg/response/response";
import { logger } from "../../pkg/logger/logger";

export const errorHandler = (
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction,
): void => {
  if (err instanceof AppError) {
    sendError(res, err.statusCode, err.code, err.message);
    return;
  }

  // Log full error server-side but never expose stack to client
  logger.error({
    message: err.message,
    stack: err.stack,
    path: req.path,
    method: req.method,
  });

  // In development, also print to console for easy debugging
  if (process.env.NODE_ENV !== "production") {
    console.error("[ERROR DETAIL]", err);
  }

  sendError(res, 500, "INTERNAL_ERROR", "An unexpected error occurred");
};

export const notFoundHandler = (req: Request, res: Response): void => {
  sendError(res, 404, "NOT_FOUND", `Route ${req.method} ${req.path} not found`);
};
