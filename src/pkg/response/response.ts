import { Response } from "express";

export const sendSuccess = (
  res: Response,
  data: unknown,
  statusCode = 200,
): void => {
  res.status(statusCode).json({ success: true, data });
};

export const sendMessage = (
  res: Response,
  message: string,
  extra?: Record<string, unknown>,
): void => {
  res.status(200).json({ success: true, message, ...extra });
};

export const sendError = (
  res: Response,
  statusCode: number,
  code: string,
  message: string,
): void => {
  res.status(statusCode).json({ success: false, error: { code, message } });
};

export const sendPaginated = (
  res: Response,
  data: unknown[],
  pagination: { page: number; limit: number; total: number },
): void => {
  res.status(200).json({ success: true, data, pagination });
};
