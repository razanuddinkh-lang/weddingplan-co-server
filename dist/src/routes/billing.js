import { Router } from "express";
import Stripe from "stripe";
import { env } from "../config/env.js";
import { getDb } from "../config/db.js";
import { requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/async-handler.js";
import { HttpError } from "../utils/http-error.js";
import { findUserById, getUserId, } from "../utils/user-store.js";
export const billingRouter = Router();
let stripeClient;
const ACTIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing"]);
function asExpandableId(value) {
    if (typeof value === "string" && value.length > 0)
        return value;
    if (value && typeof value === "object" && "id" in value) {
        const id = value.id;
        if (typeof id === "string" && id.length > 0)
            return id;
    }
    return undefined;
}
function getSubscriptionCustomerId(subscription) {
    return asExpandableId(subscription.customer);
}
function getSubscriptionPriceIds(subscription) {
    return subscription.items.data
        .map((item) => item.price?.id)
        .filter((id) => typeof id === "string" && id.length > 0);
}
function getSubscriptionExpiry(subscription) {
    // Stripe API versions from 2025-03-31.basil onward store billing periods
    // on subscription items instead of the Subscription object.
    const endTimes = subscription.items.data
        .map((item) => item.current_period_end)
        .filter((value) => Number.isFinite(value) && value > 0);
    if (endTimes.length === 0)
        return null;
    return new Date(Math.max(...endTimes) * 1000);
}
function isActiveSubscription(subscription) {
    return ACTIVE_SUBSCRIPTION_STATUSES.has(subscription.status);
}
function getVendorDocumentFilter(vendor) {
    const identities = [];
    if (vendor._id !== undefined)
        identities.push({ _id: vendor._id });
    if (typeof vendor.id === "string" && vendor.id.length > 0) {
        identities.push({ id: vendor.id });
    }
    if (identities.length === 0) {
        throw new Error("The matched vendor document has no usable MongoDB identity.");
    }
    return {
        $and: [
            { role: "vendor" },
            { $or: identities },
        ],
    };
}
async function findVendorForStripe(db, identity) {
    // 1. Prefer the Better Auth user ID included by our Checkout endpoint.
    const candidateIds = [identity.vendorId]
        .filter((value) => Boolean(value && value.trim()))
        .map((value) => value.trim());
    for (const candidateId of candidateIds) {
        const candidate = await findUserById(db, candidateId);
        if (candidate?.role === "vendor")
            return candidate;
    }
    const alternatives = [];
    if (identity.subscriptionId) {
        alternatives.push({ stripeSubscriptionId: identity.subscriptionId });
    }
    if (identity.customerId) {
        alternatives.push({ stripeCustomerId: identity.customerId });
    }
    // 2. Use Stripe IDs saved on the vendor document by earlier webhook events.
    if (alternatives.length > 0) {
        const found = await db.collection("user").findOne({
            $and: [
                { role: "vendor" },
                { $or: alternatives },
            ],
        });
        if (found)
            return found;
    }
    // 3. Recover older sessions that did not persist Stripe IDs, using the
    // transaction record's vendorId and subscription ID.
    if (identity.subscriptionId) {
        const transaction = await db.collection("transactions").findOne({ stripeSubscriptionId: identity.subscriptionId }, { projection: { vendorId: 1 } });
        const transactionVendorId = typeof transaction?.vendorId === "string" ? transaction.vendorId : undefined;
        if (transactionVendorId) {
            const found = await findUserById(db, transactionVendorId);
            if (found?.role === "vendor")
                return found;
        }
    }
    // 4. Last-resort recovery for a first webhook delivery: Checkout was created
    // with the authenticated vendor's email, and the subscription price is
    // checked separately before Premium can be granted.
    const email = identity.email?.trim().toLowerCase();
    if (email) {
        const escaped = email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const found = await db.collection("user").findOne({
            role: "vendor",
            email: { $regex: `^${escaped}$`, $options: "i" },
        });
        if (found)
            return found;
    }
    return null;
}
async function updateVendorSubscription(db, vendor, subscription, eventCreated) {
    const vendorId = getUserId(vendor);
    if (!vendorId) {
        throw new Error("Could not determine the vendor's Better Auth ID from MongoDB.");
    }
    const active = isActiveSubscription(subscription);
    const priceIds = getSubscriptionPriceIds(subscription);
    const matchingPrice = env.stripePremiumPriceId
        ? priceIds.includes(env.stripePremiumPriceId)
        : false;
    if (active && !matchingPrice) {
        throw new Error(`Stripe subscription ${subscription.id} is active but does not contain the configured WedPlan Premium Price ID.`);
    }
    const expiry = active ? getSubscriptionExpiry(subscription) : null;
    if (active && !expiry) {
        throw new Error(`Stripe subscription ${subscription.id} is active but has no subscription-item current_period_end.`);
    }
    // Ignore older webhook events so delayed deliveries cannot overwrite a
    // newer subscription state.
    if (typeof eventCreated === "number" && eventCreated > 0) {
        const latest = typeof vendor.stripeLastEventCreated === "number"
            ? vendor.stripeLastEventCreated
            : 0;
        if (eventCreated < latest) {
            console.warn("[WedPlan Stripe] Ignoring stale webhook event", {
                vendorId,
                subscriptionId: subscription.id,
                eventCreated,
                latestEventCreated: latest,
            });
            return {
                vendorId,
                plan: vendor.subscriptionPlan === "premium" ? "premium" : "free",
                matchedCount: 1,
            };
        }
    }
    const setFields = {
        subscriptionPlan: active ? "premium" : "free",
        subscriptionExpiresAt: expiry,
        stripeCustomerId: getSubscriptionCustomerId(subscription) || vendor.stripeCustomerId || null,
        stripeSubscriptionId: subscription.id,
        stripePriceId: matchingPrice
            ? env.stripePremiumPriceId
            : priceIds[0] || null,
        stripeSubscriptionStatus: subscription.status,
        subscriptionUpdatedAt: new Date(),
        updatedAt: new Date(),
    };
    if (typeof eventCreated === "number" && eventCreated > 0) {
        setFields.stripeLastEventCreated = eventCreated;
    }
    const result = await db.collection("user").updateOne(getVendorDocumentFilter(vendor), { $set: setFields });
    if (result.matchedCount !== 1) {
        throw new Error(`Premium update did not match the vendor document. vendorId=${vendorId}, MongoDB _id=${String(vendor._id ?? "missing")}, matchedCount=${result.matchedCount}.`);
    }
    console.info("[WedPlan Stripe] Vendor subscription synchronized", {
        vendorId,
        subscriptionId: subscription.id,
        status: subscription.status,
        plan: active ? "premium" : "free",
        matchedCount: result.matchedCount,
        modifiedCount: result.modifiedCount,
        database: db.databaseName,
    });
    return {
        vendorId,
        plan: active ? "premium" : "free",
        matchedCount: result.matchedCount,
    };
}
async function writeCheckoutTransaction(db, session, vendor, subscription) {
    const vendorId = getUserId(vendor);
    await db.collection("transactions").updateOne({ stripeSessionId: session.id }, {
        $set: {
            vendorId,
            vendorName: vendor.businessName || vendor.name || vendor.email || "Vendor",
            plan: "premium",
            amount: session.amount_total ?? 0,
            currency: session.currency || "usd",
            stripeSessionId: session.id,
            stripeSubscriptionId: subscription.id,
            stripeCustomerId: getSubscriptionCustomerId(subscription) || null,
            status: session.payment_status || "pending",
            subscriptionStatus: subscription.status,
            updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
    }, { upsert: true });
}
async function writeInvoiceTransaction(db, invoice, vendor, subscription, status) {
    const vendorId = getUserId(vendor);
    const invoiceRecord = invoice;
    await db.collection("transactions").updateOne({ stripeInvoiceId: invoice.id }, {
        $set: {
            vendorId,
            vendorName: vendor.businessName || vendor.name || vendor.email || "Vendor",
            plan: "premium",
            amount: invoiceRecord.amount_paid ?? invoiceRecord.total ?? 0,
            currency: invoice.currency || "usd",
            stripeInvoiceId: invoice.id,
            stripeSubscriptionId: subscription.id,
            stripeCustomerId: getSubscriptionCustomerId(subscription) || null,
            status,
            subscriptionStatus: subscription.status,
            updatedAt: new Date(),
        },
        $setOnInsert: { createdAt: new Date() },
    }, { upsert: true });
}
function getInvoiceSubscriptionId(invoice) {
    // Stripe has moved invoice subscription references across API versions.
    // Read both the legacy field and the newer parent.subscription_details path.
    const raw = invoice;
    return asExpandableId(raw.subscription) ||
        asExpandableId(raw.parent?.subscription_details?.subscription);
}
function getInvoiceVendorId(invoice) {
    const raw = invoice;
    return raw.subscription_details?.metadata?.vendorId ||
        raw.parent?.subscription_details?.metadata?.vendorId;
}
function effectivePlan(user) {
    if (!user || user.subscriptionPlan !== "premium")
        return "free";
    const rawExpiry = user.subscriptionExpiresAt;
    const expiry = rawExpiry instanceof Date
        ? rawExpiry
        : typeof rawExpiry === "string"
            ? new Date(rawExpiry)
            : null;
    if (expiry && (!Number.isFinite(expiry.getTime()) || expiry <= new Date())) {
        return "free";
    }
    if (user.stripeSubscriptionStatus &&
        !ACTIVE_SUBSCRIPTION_STATUSES.has(user.stripeSubscriptionStatus)) {
        return "free";
    }
    return "premium";
}
export function getStripe() {
    if (!env.stripeSecretKey) {
        throw new HttpError(503, "Stripe is not configured. Add STRIPE_SECRET_KEY to server/.env.");
    }
    if (!stripeClient)
        stripeClient = new Stripe(env.stripeSecretKey);
    return stripeClient;
}
async function getAndValidatePremiumPrice(stripe) {
    if (!env.stripePremiumPriceId) {
        throw new HttpError(503, "Premium pricing is not configured. Add STRIPE_PREMIUM_PRICE_ID to server/.env.");
    }
    let price;
    try {
        price = await stripe.prices.retrieve(env.stripePremiumPriceId);
    }
    catch (error) {
        const message = error instanceof Error ? error.message : "Unable to retrieve the configured Stripe Price.";
        console.error("[WedPlan Stripe] Premium Price lookup failed:", message);
        throw new HttpError(503, `Stripe could not find the configured Premium Price. Check STRIPE_PREMIUM_PRICE_ID and confirm it belongs to this Stripe account. Details: ${message}`);
    }
    if (!price.active) {
        throw new HttpError(503, "The configured WedPlan Premium Price is inactive in Stripe.");
    }
    if (!price.recurring || price.recurring.interval !== "month") {
        throw new HttpError(503, "The configured WedPlan Premium Price must be a recurring monthly price.");
    }
    const isTestSecret = env.stripeSecretKey.startsWith("sk_test_");
    const isLiveSecret = env.stripeSecretKey.startsWith("sk_live_");
    if ((isTestSecret && price.livemode) || (isLiveSecret && !price.livemode)) {
        throw new HttpError(503, "Stripe API key and Premium Price are from different modes. Use both test-mode or both live-mode values.");
    }
    return price;
}
billingRouter.get("/me", requireRole("vendor"), asyncHandler(async (req, res) => {
    const db = await getDb();
    const user = await findUserById(db, req.auth.userId);
    if (!user || user.role !== "vendor") {
        throw new HttpError(404, "Vendor account was not found in MongoDB.");
    }
    res.json({
        success: true,
        data: {
            subscriptionPlan: effectivePlan(user),
            subscriptionExpiresAt: user.subscriptionExpiresAt || null,
            subscriptionStatus: user.stripeSubscriptionStatus || null,
            stripeSubscriptionId: user.stripeSubscriptionId || null,
        },
    });
}));
billingRouter.post("/checkout", requireRole("vendor"), asyncHandler(async (req, res) => {
    const db = await getDb();
    const vendor = await findUserById(db, req.auth.userId);
    if (!vendor || vendor.role !== "vendor") {
        throw new HttpError(404, "Vendor account was not found in MongoDB.");
    }
    const stripe = getStripe();
    const price = await getAndValidatePremiumPrice(stripe);
    // If the vendor already has a Stripe subscription but MongoDB was not
    // updated by an earlier webhook, synchronize it before creating a duplicate.
    if (typeof vendor.stripeSubscriptionId === "string" && vendor.stripeSubscriptionId) {
        let existing = null;
        try {
            existing = await stripe.subscriptions.retrieve(vendor.stripeSubscriptionId);
        }
        catch (error) {
            console.warn("[WedPlan Stripe] Could not retrieve the vendor's saved subscription; allowing a new Checkout Session:", error);
        }
        if (existing && isActiveSubscription(existing) && getSubscriptionPriceIds(existing).includes(price.id)) {
            await updateVendorSubscription(db, vendor, existing);
            throw new HttpError(409, "Your Premium subscription is already active. Your WedPlan account has been synchronized.");
        }
    }
    const vendorId = getUserId(vendor);
    if (!vendorId)
        throw new HttpError(409, "Could not identify this vendor's MongoDB account. Please sign in again.");
    if (effectivePlan(vendor) === "premium") {
        throw new HttpError(409, "Your Premium plan is already active.");
    }
    const metadata = {
        vendorId,
        vendorEmail: String(vendor.email || req.auth.email),
        plan: "premium",
        source: "wedplan",
    };
    const customerId = typeof vendor.stripeCustomerId === "string"
        ? vendor.stripeCustomerId
        : undefined;
    const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        line_items: [{ price: price.id, quantity: 1 }],
        ...(customerId ? { customer: customerId } : { customer_email: req.auth.email }),
        client_reference_id: vendorId,
        metadata,
        subscription_data: { metadata },
        success_url: `${env.appUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${env.appUrl}/payment/cancel`,
        allow_promotion_codes: true,
    });
    if (!session.url) {
        throw new HttpError(502, "Stripe created a Checkout Session but did not return a hosted Checkout URL.");
    }
    console.info("[WedPlan Stripe] Checkout Session created", {
        vendorId,
        sessionId: session.id,
        priceId: price.id,
        mode: price.livemode ? "live" : "test",
    });
    res.json({ success: true, url: session.url, sessionId: session.id });
}));
/**
 * Recovery endpoint for vendors whose Stripe payment succeeded but whose
 * original webhook did not update MongoDB. It queries Stripe directly and
 * grants Premium only when an active subscription contains the configured
 * Premium Price ID and belongs to this vendor.
 */
billingRouter.post("/reconcile", requireRole("vendor"), asyncHandler(async (req, res) => {
    if (!env.stripePremiumPriceId || !env.stripeSecretKey) {
        throw new HttpError(503, "Stripe is not configured. Set the Stripe secret key and Premium Price ID in server/.env.");
    }
    const db = await getDb();
    const vendor = await findUserById(db, req.auth.userId);
    if (!vendor || vendor.role !== "vendor") {
        throw new HttpError(404, "Vendor account was not found in MongoDB.");
    }
    const stripe = getStripe();
    const vendorId = getUserId(vendor);
    const candidateSubscriptionIds = new Set();
    const knownSubscriptionIds = new Set();
    const vendorIdAliases = new Set([vendorId, req.auth.userId]);
    if (typeof vendor.id === "string" && vendor.id)
        vendorIdAliases.add(vendor.id);
    if (vendor._id && typeof vendor._id === "object" && "toHexString" in vendor._id) {
        const toHexString = vendor._id.toHexString;
        if (typeof toHexString === "function")
            vendorIdAliases.add(toHexString.call(vendor._id));
    }
    else if (typeof vendor._id === "string") {
        vendorIdAliases.add(vendor._id);
    }
    if (typeof vendor.stripeSubscriptionId === "string" && vendor.stripeSubscriptionId) {
        candidateSubscriptionIds.add(vendor.stripeSubscriptionId);
        knownSubscriptionIds.add(vendor.stripeSubscriptionId);
    }
    const recentTransactions = await db.collection("transactions")
        .find({ vendorId, stripeSubscriptionId: { $type: "string" } })
        .sort({ createdAt: -1 })
        .limit(20)
        .toArray();
    for (const transaction of recentTransactions) {
        if (typeof transaction.stripeSubscriptionId === "string") {
            candidateSubscriptionIds.add(transaction.stripeSubscriptionId);
            knownSubscriptionIds.add(transaction.stripeSubscriptionId);
        }
    }
    // Recover older successful subscriptions where the webhook did not persist
    // stripeCustomerId/stripeSubscriptionId on the user document.
    const customers = await stripe.customers.list({
        email: String(vendor.email || req.auth.email),
        limit: 20,
    });
    for (const customer of customers.data) {
        const subscriptions = await stripe.subscriptions.list({
            customer: customer.id,
            status: "all",
            limit: 100,
        });
        for (const subscription of subscriptions.data) {
            candidateSubscriptionIds.add(subscription.id);
        }
    }
    const matchingSubscriptions = [];
    for (const subscriptionId of candidateSubscriptionIds) {
        try {
            const subscription = await stripe.subscriptions.retrieve(subscriptionId);
            const subscriptionVendorId = subscription.metadata?.vendorId;
            if (subscriptionVendorId && !vendorIdAliases.has(subscriptionVendorId))
                continue;
            const matchesPremiumPrice = getSubscriptionPriceIds(subscription)
                .includes(env.stripePremiumPriceId);
            if (!matchesPremiumPrice)
                continue;
            const customerId = getSubscriptionCustomerId(subscription);
            const belongsToVendor = (subscriptionVendorId ? vendorIdAliases.has(subscriptionVendorId) : false) ||
                knownSubscriptionIds.has(subscription.id) ||
                (Boolean(customerId) && customers.data.some((customer) => customer.id === customerId));
            if (belongsToVendor)
                matchingSubscriptions.push(subscription);
        }
        catch (error) {
            console.warn("[WedPlan Stripe] Could not retrieve candidate subscription during reconciliation:", {
                subscriptionId,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
    const activeSubscription = matchingSubscriptions
        .filter(isActiveSubscription)
        .sort((a, b) => b.created - a.created)[0];
    if (activeSubscription) {
        await updateVendorSubscription(db, vendor, activeSubscription);
        res.json({
            success: true,
            data: {
                matched: true,
                subscriptionPlan: "premium",
                subscriptionStatus: activeSubscription.status,
                subscriptionId: activeSubscription.id,
            },
        });
        return;
    }
    // If Stripe confirms there is no active matching subscription, persist the
    // most recent matching canceled/incomplete status instead of leaving an
    // old Premium flag indefinitely.
    const latestInactiveSubscription = matchingSubscriptions
        .sort((a, b) => b.created - a.created)[0];
    if (latestInactiveSubscription) {
        await updateVendorSubscription(db, vendor, latestInactiveSubscription);
    }
    const refreshedVendor = await findUserById(db, vendorId);
    res.json({
        success: true,
        data: {
            matched: false,
            subscriptionPlan: effectivePlan(refreshedVendor),
            subscriptionStatus: refreshedVendor?.stripeSubscriptionStatus || null,
            message: "No active WedPlan Premium subscription was found in this Stripe account for this vendor.",
        },
    });
}));
export async function stripeWebhook(req, res) {
    let event;
    try {
        if (!env.stripeWebhookSecret) {
            throw new Error("STRIPE_WEBHOOK_SECRET is missing from server/.env");
        }
        if (!Buffer.isBuffer(req.body)) {
            throw new Error("Stripe webhook body is not a raw Buffer. Ensure express.raw() is registered before express.json().");
        }
        const signature = req.headers["stripe-signature"];
        if (typeof signature !== "string" || !signature) {
            throw new Error("Stripe-Signature header is missing.");
        }
        event = getStripe().webhooks.constructEvent(req.body, signature, env.stripeWebhookSecret);
    }
    catch (error) {
        console.error("[WedPlan Stripe] Webhook signature verification failed:", error);
        res.status(400).send("Invalid Stripe webhook signature.");
        return;
    }
    const db = await getDb();
    try {
        console.info("[WedPlan Stripe] Webhook received", {
            eventId: event.id,
            eventType: event.type,
            eventCreated: event.created,
        });
        if (event.type === "checkout.session.completed") {
            const session = event.data.object;
            if (session.mode === "subscription") {
                const subscriptionId = asExpandableId(session.subscription);
                if (!subscriptionId) {
                    throw new Error(`Checkout Session ${session.id} completed without a subscription ID.`);
                }
                const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
                const customerId = asExpandableId(session.customer) || getSubscriptionCustomerId(subscription);
                const vendor = await findVendorForStripe(db, {
                    vendorId: session.metadata?.vendorId || session.client_reference_id || subscription.metadata?.vendorId,
                    customerId,
                    subscriptionId,
                    email: session.customer_details?.email || session.customer_email || session.metadata?.vendorEmail,
                });
                if (!vendor) {
                    throw new Error(`Could not resolve the WedPlan vendor for Checkout Session ${session.id}. metadata.vendorId=${session.metadata?.vendorId || "missing"}; client_reference_id=${session.client_reference_id || "missing"}; subscriptionId=${subscriptionId}.`);
                }
                const synced = await updateVendorSubscription(db, vendor, subscription, event.created);
                await writeCheckoutTransaction(db, session, vendor, subscription);
                console.info("[WedPlan Stripe] Checkout completed and MongoDB vendor update verified", {
                    eventId: event.id,
                    vendorId: synced.vendorId,
                    plan: synced.plan,
                    matchedCount: synced.matchedCount,
                    sessionId: session.id,
                });
            }
        }
        if (event.type === "customer.subscription.created" ||
            event.type === "customer.subscription.updated" ||
            event.type === "customer.subscription.deleted" ||
            event.type === "customer.subscription.paused" ||
            event.type === "customer.subscription.resumed") {
            const subscription = event.data.object;
            const vendor = await findVendorForStripe(db, {
                vendorId: subscription.metadata?.vendorId,
                customerId: getSubscriptionCustomerId(subscription),
                subscriptionId: subscription.id,
            });
            if (!vendor) {
                throw new Error(`Could not resolve a WedPlan vendor for Stripe subscription ${subscription.id}. metadata.vendorId=${subscription.metadata?.vendorId || "missing"}.`);
            }
            const synced = await updateVendorSubscription(db, vendor, subscription, event.created);
            await db.collection("transactions").updateMany({ stripeSubscriptionId: subscription.id }, {
                $set: {
                    subscriptionStatus: subscription.status,
                    updatedAt: new Date(),
                },
            });
            console.info("[WedPlan Stripe] Subscription lifecycle event synchronized", {
                eventId: event.id,
                eventType: event.type,
                vendorId: synced.vendorId,
                plan: synced.plan,
                matchedCount: synced.matchedCount,
            });
        }
        if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
            const invoice = event.data.object;
            const subscriptionId = getInvoiceSubscriptionId(invoice);
            if (subscriptionId) {
                const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
                const vendor = await findVendorForStripe(db, {
                    vendorId: getInvoiceVendorId(invoice) || subscription.metadata?.vendorId,
                    customerId: asExpandableId(invoice.customer) || getSubscriptionCustomerId(subscription),
                    subscriptionId,
                });
                if (!vendor) {
                    throw new Error(`Could not resolve a WedPlan vendor for invoice ${invoice.id} and subscription ${subscriptionId}.`);
                }
                const synced = await updateVendorSubscription(db, vendor, subscription, event.created);
                await writeInvoiceTransaction(db, invoice, vendor, subscription, event.type === "invoice.paid" ? "paid" : "payment_failed");
                console.info("[WedPlan Stripe] Invoice event synchronized", {
                    eventId: event.id,
                    eventType: event.type,
                    invoiceId: invoice.id,
                    vendorId: synced.vendorId,
                    plan: synced.plan,
                });
            }
        }
        res.status(200).json({ received: true, eventId: event.id });
    }
    catch (error) {
        // Return 500 so Stripe retries transient/database failures. Do not return
        // 200 if the vendor was not actually updated in MongoDB.
        console.error("[WedPlan Stripe] Webhook processing failed:", {
            eventId: event.id,
            eventType: event.type,
            error,
        });
        res.status(500).json({ received: false, eventId: event.id });
    }
}
