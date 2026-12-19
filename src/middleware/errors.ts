import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { HttpError } from "../utils/http-error.js";
export const notFound: RequestHandler = (_req, res) => res.status(404).json({ success: false, message: "API route not found." });
export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  console.error("[WedPlan API Error]", error);
  if (error instanceof ZodError) return res.status(400).json({ success: false, message: "Please check the submitted fields.", errors: error.flatten() });
  if (error instanceof HttpError) return res.status(error.statusCode).json({ success: false, message: error.message });

  const details = process.env.NODE_ENV === "development" && error instanceof Error
    ? error.message
    : undefined;
  return res.status(500).json({
    success: false,
    message: "An unexpected server error occurred.",
    ...(details ? { details } : {}),
  });
};
