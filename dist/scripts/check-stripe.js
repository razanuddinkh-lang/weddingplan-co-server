import "dotenv/config";
import Stripe from "stripe";
async function main() {
    const secretKey = (process.env.STRIPE_SECRET_KEY || "").trim();
    const priceId = (process.env.STRIPE_PREMIUM_PRICE_ID || "").trim();
    const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET || "").trim();
    console.log("\n===== WedPlan Stripe configuration check =====");
    console.log("Secret key configured:", Boolean(secretKey));
    console.log("Secret key mode:", secretKey.startsWith("sk_test_") ? "test" : secretKey.startsWith("sk_live_") ? "live" : "unknown/missing");
    console.log("Premium Price ID configured:", Boolean(priceId));
    console.log("Webhook secret configured:", Boolean(webhookSecret));
    if (!secretKey || !priceId) {
        console.error("FAILED: STRIPE_SECRET_KEY and STRIPE_PREMIUM_PRICE_ID are required in server/.env.");
        process.exitCode = 1;
        return;
    }
    try {
        const stripe = new Stripe(secretKey);
        const price = await stripe.prices.retrieve(priceId);
        const keyIsTest = secretKey.startsWith("sk_test_");
        const modeMatches = keyIsTest ? !price.livemode : secretKey.startsWith("sk_live_") && price.livemode;
        const monthly = price.recurring?.interval === "month";
        console.log("Stripe API connection: SUCCESS");
        console.log("Price ID:", price.id);
        console.log("Price active:", price.active);
        console.log("Price mode:", price.livemode ? "live" : "test");
        console.log("Price matches API key mode:", modeMatches);
        console.log("Billing interval:", price.recurring?.interval || "one-time");
        console.log("Amount:", price.unit_amount === null ? "custom/variable" : `${((price.unit_amount || 0) / 100).toFixed(2)} ${price.currency.toUpperCase()}`);
        if (!price.active || !monthly || !modeMatches) {
            console.error("FAILED: Price must be active, recurring monthly, and in the same mode as the API key.");
            process.exitCode = 1;
            return;
        }
        console.log("RESULT: Stripe API and WedPlan Premium Price are configured correctly.");
        if (!webhookSecret) {
            console.warn("WARNING: STRIPE_WEBHOOK_SECRET is missing. Checkout can be created, but webhook delivery cannot activate Premium.");
        }
        else {
            console.log("Webhook signing secret: configured (value not displayed)");
        }
    }
    catch (error) {
        console.error("Stripe check failed:", error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
    console.log("==============================================\n");
}
void main();
