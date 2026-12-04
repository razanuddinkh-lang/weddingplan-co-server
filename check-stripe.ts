import "dotenv/config";
import Stripe from "stripe";

async function checkStripe() {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  const priceId = process.env.STRIPE_PREMIUM_PRICE_ID?.trim();

  console.log("\n========== WEDPLAN STRIPE CHECK ==========\n");

  // Check environment variables
  if (!secretKey) {
    console.error("FAILED: STRIPE_SECRET_KEY is missing.");
    process.exitCode = 1;
    return;
  }

  if (!priceId) {
    console.error("FAILED: STRIPE_PREMIUM_PRICE_ID is missing.");
    process.exitCode = 1;
    return;
  }

  console.log("Secret key configured: YES");
  console.log("Secret key type:", secretKey.startsWith("sk_test_")
    ? "TEST MODE"
    : secretKey.startsWith("sk_live_")
      ? "LIVE MODE"
      : "UNKNOWN");

  console.log("Price ID configured: YES");

  try {
    // Connect to Stripe
    const stripe = new Stripe(secretKey);

    // Retrieve the actual Premium Price from Stripe
    const price = await stripe.prices.retrieve(priceId);

    console.log("\n========== STRIPE CONNECTION ==========");

    console.log("Stripe API connection: SUCCESS");
    console.log("Price ID found:", price.id);
    console.log("Price active:", price.active);
    console.log("Price mode:", price.livemode ? "LIVE" : "TEST");

    console.log(
      "Billing interval:",
      price.recurring?.interval || "NOT RECURRING"
    );

    console.log(
      "Amount:",
      price.unit_amount
        ? `${(price.unit_amount / 100).toFixed(2)} ${price.currency.toUpperCase()}`
        : "Not configured"
    );

    const isTestKey = secretKey.startsWith("sk_test_");

    const modeMatches =
      (isTestKey && !price.livemode) ||
      (secretKey.startsWith("sk_live_") && price.livemode);

    console.log(
      "API key and Price mode match:",
      modeMatches ? "YES" : "NO"
    );

    if (!price.active || !price.recurring ||
        price.recurring.interval !== "month" || !modeMatches) {
      console.warn("\nWARNING: Check your Price configuration.");
      process.exitCode = 1;
      return;
    }

    console.log("\nSUCCESS: Stripe is connected and Premium pricing is valid.");

  } catch (error) {
    console.error("\nSTRIPE CONNECTION FAILED:");

    if (error instanceof Error) {
      console.error("Error:", error.message);
    } else {
      console.error(error);
    }

    process.exitCode = 1;
  }

  console.log("\n========================================\n");
}

checkStripe();