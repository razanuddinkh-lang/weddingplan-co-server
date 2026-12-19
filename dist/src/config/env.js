export const env = {
    nodeEnv: process.env.NODE_ENV || "development",
    port: Number(process.env.PORT || 5000),
    mongoUri: process.env.MONGODB_URI || "",
    mongoDb: process.env.MONGODB_DB || "weddingplan",
    betterAuthUrl: (process.env.BETTER_AUTH_URL || "http://localhost:3000").replace(/\/$/, ""),
    corsOrigin: process.env.CORS_ORIGIN || "http://localhost:3000",
    appUrl: process.env.APP_URL || "http://localhost:3000",
    imgbbApiKey: process.env.IMGBB_API_KEY || "",
    stripeSecretKey: (process.env.STRIPE_SECRET_KEY || "").trim(),
    stripeWebhookSecret: (process.env.STRIPE_WEBHOOK_SECRET || "").trim(),
    stripePremiumPriceId: (process.env.STRIPE_PREMIUM_PRICE_ID || "").trim(),
};
if (!env.mongoUri)
    throw new Error("MONGODB_URI is required in server/.env");
