export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const Errors = {
  UNAUTHORIZED: () =>
    new AppError(
      401,
      "UNAUTHORIZED",
      "Missing or invalid authentication token",
    ),
  FORBIDDEN: () =>
    new AppError(
      403,
      "FORBIDDEN",
      "You do not have permission to perform this action",
    ),
  NOT_FOUND: (msg: string) => new AppError(404, "NOT_FOUND", msg),
  BAD_REQUEST: (code: string, msg: string) => new AppError(400, code, msg),
  CONFLICT: (code: string, msg: string) => new AppError(409, code, msg),
  TOO_MANY_REQUESTS: () =>
    new AppError(
      429,
      "TOO_MANY_REQUESTS",
      "Too many requests. Please wait before retrying",
    ),
  INTERNAL: () =>
    new AppError(500, "INTERNAL_ERROR", "An unexpected error occurred"),
};
