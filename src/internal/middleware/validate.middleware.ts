import { Request, Response, NextFunction } from "express";
import { AnyZodObject, ZodError } from "zod";

// Validates request body/query/params against a Zod schema
// Returns field-level errors on failure
export const validate =
  (schema: AnyZodObject, target: "body" | "query" | "params" = "body") =>
  (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req[target]);
    if (!result.success) {
      const errors = (result.error as ZodError).errors.map((e) => ({
        field: e.path.join("."),
        message: e.message,
      }));
      res
        .status(400)
        .json({
          success: false,
          error: {
            code: "VALIDATION_ERROR",
            message: "Validation failed",
            errors,
          },
        });
      return;
    }
    req[target] = result.data;
    next();
  };
