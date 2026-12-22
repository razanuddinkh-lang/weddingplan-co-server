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
 * Load Helmet's CommonJS entry point. This avoids the namespace/default-import
 * typing issue that can occur with some Helmet + NodeNext configurations.
 */
const nodeRequire = createRequire(import.meta.url);
const helmet = nodeRequire("helmet") as () => RequestHandler;

const app = express();

// Vercel runs the exported Express app as a Function. Local development still
// starts a normal HTTP listener when `npm run dev` executes this file.
const isVercel = process.env.VERCEL === "1";

// Cache database/index initialization between requests in the same process.
// If initialization fails, clear the promise so a later request can retry.
let databaseInitialization: Promise<void> | null = null;

function initializeDatabase(): Promise<void> {
  if (!databaseInitialization) {
    databaseInitialization = (async () => {
      await getDb();
      await ensureIndexes();
    })().catch((error: unknown) => {
      databaseInitialization = null;
      throw error;
    });
  }

  return databaseInitialization;
}

app.disable("x-powered-by");
app.set("trust proxy", 1);

// Security headers.
app.use(helmet());

// CORS_ORIGIN can contain a comma-separated list of exact frontend origins.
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

// A simple root response helps verify that the Express deployment is online.
// Use /healthz to check the MongoDB connection as well.
app.get("/", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "WedPlan API is running",
    health: "/healthz",
  });
});

app.get("/healthz", (_req, res, next) => {
  initializeDatabase()
    .then(() => {
      res.status(200).json({
        success: true,
        message: "WedPlan API and MongoDB are connected",
        database: env.mongoDb,
      });
    })
    .catch(next);
});

// All application routes, including the Stripe webhook, need MongoDB. This
// middleware initializes the database lazily on Vercel and before local API
// requests. It does not read or modify the request body.
const requireDatabase: RequestHandler = (_req, _res, next) => {
  initializeDatabase().then(() => next()).catch(next);
};
app.use(requireDatabase);

// IMPORTANT: Stripe signature verification needs the original raw body.
// Register this route before express.json() and before the general API limiter.
app.post(
  "/api/billing/webhook",
  express.raw({ type: "application/json" }),
  stripeWebhook,
);

// Rate-limit ordinary API traffic. The explicit Stripe webhook route above
// is matched first and therefore does not pass through this limiter.
const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 150,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests. Please try again later.",
  },
});

app.use("/api", apiRateLimiter);

// Parse JSON only after the Stripe raw-body route has been registered.
app.use(express.json({ limit: "1mb" }));

// Mount all WedPlan API routes.
app.use("/api", apiRouter);

// Keep 404 and error handlers last.
app.use(notFound);
app.use(errorHandler);

if (!isVercel) {
  // Local development: start one persistent Express listener.
  const server = app.listen(env.port, () => {
    console.info(`WedPlan API listening on http://localhost:${env.port}`);
  });

  server.on("error", (error: NodeJS.ErrnoException) => {
    console.error("WedPlan API server failed to listen:", error);

    if (error.code === "EADDRINUSE") {
      console.error(
        `Port ${env.port} is already in use. Stop the other process or change PORT in server/.env.`,
      );
    }

    process.exitCode = 1;
  });
}

// Vercel detects this default export and runs Express as a Function. The named
// export is retained for tests and any existing imports that use { app }.
export default app;
export { app };
