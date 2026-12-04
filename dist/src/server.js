import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { env } from "./config/env.js";
import { getDb, ensureIndexes } from "./config/db.js";
import { apiRouter } from "./routes/index.js";
import { stripeWebhook } from "./routes/billing.js";
import { errorHandler, notFound } from "./middleware/errors.js";
async function start() {
    await getDb();
    await ensureIndexes();
    const app = express();
    app.disable('x-powered-by');
    app.use(helmet());
    app.use(cors({ origin: env.corsOrigin.split(',').map(v => v.trim()), credentials: true }));
    app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
    // Stripe requires the exact raw request body for signature verification.
    app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), stripeWebhook);
    app.use(express.json({ limit: '1mb' }));
    app.use('/api', apiRouter);
    app.use(notFound);
    app.use(errorHandler);
    app.listen(env.port, () => console.log(`WedPlan API listening on http://localhost:${env.port}`));
}
start().catch(error => { console.error('Unable to start WedPlan API:', error); process.exit(1); });
