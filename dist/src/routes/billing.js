import { Router } from "express";
import Stripe from "stripe";
import { env } from "../config/env.js";
import { getDb } from "../config/db.js";
import { requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/async-handler.js";
import { HttpError } from "../utils/http-error.js";
import { findUserById, updateUserById } from "../utils/user-store.js";
export const billingRouter = Router();
let stripeClient;
export function getStripe() {
    if (!env.stripeSecretKey) {
        throw new HttpError(503, "Stripe is not configured. Add STRIPE_SECRET_KEY to server/.env.");
    }
    if (!stripeClient)
        stripeClient = new Stripe(env.stripeSecretKey);
    return stripeClient;
}
billingRouter.get("/me", requireRole("vendor"), asyncHandler(async (req, res) => {
    const db = await getDb();
    const user = await findUserById(db, req.auth.userId, {
        subscriptionPlan: 1,
        subscriptionExpiresAt: 1,
    });
    res.json({
        success: true,
        data: {
            subscriptionPlan: req.auth.subscriptionPlan,
            subscriptionExpiresAt: user?.subscriptionExpiresAt,
        },
    });
}));
billingRouter.post("/checkout", requireRole("vendor"), asyncHandler(async (req, res) => {
    if (!env.stripePremiumPriceId) {
        throw new HttpError(503, "Premium pricing is not configured. Add STRIPE_PREMIUM_PRICE_ID.");
    }
    if (req.auth.subscriptionPlan === "premium") {
        throw new HttpError(409, "Your Premium plan is already active.");
    }
    const stripe = getStripe();
    const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        line_items: [{ price: env.stripePremiumPriceId, quantity: 1 }],
        customer_email: req.auth.email,
        client_reference_id: req.auth.userId,
        metadata: { vendorId: req.auth.userId, plan: "premium" },
        subscription_data: {
            metadata: { vendorId: req.auth.userId, plan: "premium" },
        },
        success_url: `${env.appUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${env.appUrl}/payment/cancel`,
    });
    if (!session.url)
        throw new HttpError(502, "Stripe did not return a checkout URL.");
    res.json({ success: true, url: session.url });
}));
export async function stripeWebhook(req, res) {
    let event;
    try {
        if (!env.stripeWebhookSecret)
            throw new Error("Webhook secret missing");
        const signature = req.headers["stripe-signature"];
        if (!signature)
            throw new Error("Stripe signature missing");
        event = getStripe().webhooks.constructEvent(req.body, signature, env.stripeWebhookSecret);
    }
    catch (error) {
        console.error("Stripe webhook signature error:", error);
        return res.status(400).send("Invalid Stripe webhook signature.");
    }
    const db = await getDb();
    try {
        if (event.type === "checkout.session.completed") {
            const session = event.data.object;
            if (session.mode === "subscription" && session.subscription) {
                const subscription = await getStripe().subscriptions.retrieve(String(session.subscription));
                const vendorId = String(session.metadata?.vendorId || subscription.metadata?.vendorId || "");
                if (vendorId && (subscription.status === "active" || subscription.status === "trialing")) {
                    const periodEnd = subscription.items.data[0]?.current_period_end;
                    const expiry = typeof periodEnd === "number" ? new Date(periodEnd * 1000) : undefined;
                    await updateUserById(db, vendorId, {
                        $set: {
                            subscriptionPlan: "premium",
                            subscriptionExpiresAt: expiry,
                            updatedAt: new Date(),
                        },
                    }, { role: "vendor" });
                    await db.collection("transactions").updateOne({ stripeSessionId: session.id }, {
                        $setOnInsert: {
                            vendorId,
                            plan: "premium",
                            amount: session.amount_total || 0,
                            currency: session.currency || "usd",
                            stripeSessionId: session.id,
                            stripeSubscriptionId: String(session.subscription),
                            status: session.payment_status || "paid",
                            createdAt: new Date(),
                        },
                    }, { upsert: true });
                }
            }
        }
        if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
            const subscription = event.data.object;
            const vendorId = String(subscription.metadata?.vendorId || "");
            if (vendorId) {
                const active = subscription.status === "active" || subscription.status === "trialing";
                const periodEnd = subscription.items.data[0]?.current_period_end;
                const expiry = typeof periodEnd === "number" ? new Date(periodEnd * 1000) : undefined;
                await updateUserById(db, vendorId, {
                    $set: {
                        subscriptionPlan: active ? "premium" : "free",
                        subscriptionExpiresAt: active ? expiry : null,
                        updatedAt: new Date(),
                    },
                }, { role: "vendor" });
                await db.collection("transactions").updateOne({ stripeSubscriptionId: subscription.id }, { $set: { status: subscription.status, updatedAt: new Date() } });
            }
        }
        res.json({ received: true });
    }
    catch (error) {
        console.error("Stripe webhook handling error:", error);
        return res.status(500).json({ received: false });
    }
}
