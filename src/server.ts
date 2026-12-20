import "dotenv/config";

import { createRequire } from "node:module";
import express, { type RequestHandler } from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";

import { env } from "./config/env.js";
import { getDb, ensureIndexes } from "./config/db.js";
import { apiRouter } from "./routes/index.js";
import { stripeWebhook } from "./routes/billing.js";
import { errorHandler, notFound } from "./middleware/errors.js";

/**
 * Helmet 8 exposes separate ESM and CommonJS entry points. Loading its
 * CommonJS entry point with createRequire avoids conditional-export typing
 * problems seen in some NodeNext/Vercel TypeScript build environments.
 * At runtime `require("helmet")` returns Helmet's callable middleware factory.
 */
const nodeRequire = createRequire(import.meta.url);
const helmet = nodeRequire("helmet") as () => RequestHandler;

const app = express();

async function start(): Promise<void> {
  // Do not accept traffic until MongoDB and the required indexes are ready.
  await getDb();
  await ensureIndexes();

  app.disable("x-powered-by");

  // Security headers.
  app.use(helmet());

  // CORS: CORS_ORIGIN may contain a comma-separated list of exact origins.
  const allowedOrigins = env.corsOrigin
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    }),
  );

  // IMPORTANT: Stripe signature verification requires the original raw body.
  // Register this endpoint before express.json() and before the normal API
  // rate limiter so that Stripe's webhook payload is not parsed or rewritten.
  app.post(
    "/api/billing/webhook",
    express.raw({ type: "application/json" }),
    stripeWebhook,
  );

  // Limit regular API requests. Stripe webhooks above intentionally bypass it.
  const apiRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: {
      success: false,
      message: "Too many requests. Please try again later.",
    },
  });

  app.use("/api", apiRateLimiter);

  // Parse JSON only after the Stripe raw-body endpoint has been registered.
  app.use(express.json({ limit: "1mb" }));

  // Mount the application API routes.
  app.use("/api", apiRouter);

  // Keep 404 and error handlers last.
  app.use(notFound);
  app.use(errorHandler);

  const server = app.listen(env.port, () => {
    console.info(`WedPlan API listening on port ${env.port}`);
  });

  server.on("error", (error: NodeJS.ErrnoException) => {
    console.error("WedPlan API server failed to listen:", error);
    process.exitCode = 1;
  });
}

start().catch((error: unknown) => {
  console.error("Unable to start WedPlan API:", error);
  process.exit(1);
});

export { app };
