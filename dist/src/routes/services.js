import { Router } from "express";
import { z } from "zod";
import { getDb } from "../config/db.js";
import { authenticate, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/async-handler.js";
import { HttpError } from "../utils/http-error.js";
import { getObjectIdRouteParam } from "../utils/route-param.js";
import { findUserById, getUserId } from "../utils/user-store.js";
export const servicesRouter = Router();
const createSchema = z.object({
    serviceName: z.string().trim().min(3).max(100),
    category: z.string().trim().min(2).max(80),
    description: z.string().trim().min(30).max(5000),
    price: z.number().positive().max(10000000),
    location: z.string().trim().min(2).max(160),
    images: z.array(z.string().url()).min(1).max(8),
});
const updateSchema = createSchema.partial();
const safeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function view(doc) {
    return { ...doc, _id: doc._id.toString() };
}
async function attachVendor(db, service) {
    const vendor = await findUserById(db, String(service.vendorId || ""), {
        name: 1,
        image: 1,
        businessName: 1,
        subscriptionPlan: 1,
        subscriptionExpiresAt: 1,
        role: 1,
    });
    const premiumActive = vendor?.subscriptionPlan === "premium" &&
        (!vendor.stripeSubscriptionStatus || ["active", "trialing"].includes(vendor.stripeSubscriptionStatus)) &&
        (!vendor.subscriptionExpiresAt || new Date(vendor.subscriptionExpiresAt) > new Date());
    return view({
        ...service,
        vendor: vendor ? {
            id: getUserId(vendor),
            name: vendor.name,
            image: vendor.image,
            businessName: vendor.businessName,
            subscriptionPlan: premiumActive ? "premium" : "free",
        } : undefined,
    });
}
servicesRouter.get("/", asyncHandler(async (req, res) => {
    const db = await getDb();
    const filter = { status: "approved", isActive: true };
    if (typeof req.query.category === "string" && req.query.category)
        filter.category = req.query.category;
    if (typeof req.query.location === "string" && req.query.location) {
        filter.location = { $regex: safeRegex(req.query.location), $options: "i" };
    }
    if (typeof req.query.search === "string" && req.query.search) {
        filter.serviceName = { $regex: safeRegex(req.query.search), $options: "i" };
    }
    const limit = Math.min(Math.max(Number(req.query.limit || 30), 1), 100);
    const docs = await db.collection("services").find(filter).sort({ createdAt: -1 }).limit(limit).toArray();
    const data = await Promise.all(docs.map((doc) => attachVendor(db, doc)));
    res.json({ success: true, data });
}));
servicesRouter.get("/:id", authenticate, asyncHandler(async (req, res) => {
    const serviceId = getObjectIdRouteParam(req.params.id, "service");
    const db = await getDb();
    const doc = await db.collection("services").findOne({
        _id: serviceId,
        status: "approved",
        isActive: true,
    });
    if (!doc)
        throw new HttpError(404, "This service is unavailable or no longer exists.");
    res.json({ success: true, data: await attachVendor(db, doc) });
}));
servicesRouter.post("/", authenticate, requireRole("vendor"), asyncHandler(async (req, res) => {
    const input = createSchema.parse(req.body);
    const db = await getDb();
    const existing = await db.collection("services").countDocuments({
        vendorId: req.auth.userId,
        isActive: true,
        status: { $ne: "rejected" },
    });
    if (req.auth.subscriptionPlan !== "premium" && existing >= 3) {
        throw new HttpError(403, "Free vendors can have up to 3 active listings. Upgrade to Premium for unlimited services.");
    }
    const doc = {
        ...input,
        vendorId: req.auth.userId,
        status: "pending",
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
    };
    const result = await db.collection("services").insertOne(doc);
    res.status(201).json({
        success: true,
        message: "Service submitted for admin review.",
        data: { ...doc, _id: result.insertedId.toString() },
    });
}));
servicesRouter.patch("/:id", authenticate, requireRole("vendor"), asyncHandler(async (req, res) => {
    const serviceId = getObjectIdRouteParam(req.params.id, "service");
    const input = updateSchema.parse(req.body);
    if (!Object.keys(input).length)
        throw new HttpError(400, "Add at least one field to update.");
    const db = await getDb();
    const result = await db.collection("services").findOneAndUpdate({ _id: serviceId, vendorId: req.auth.userId }, { $set: { ...input, status: "pending", updatedAt: new Date() } }, { returnDocument: "after" });
    if (!result)
        throw new HttpError(404, "Service not found for this vendor.");
    res.json({ success: true, message: "Service updated and sent for review.", data: view(result) });
}));
servicesRouter.delete("/:id", authenticate, requireRole("vendor"), asyncHandler(async (req, res) => {
    const serviceId = getObjectIdRouteParam(req.params.id, "service");
    const db = await getDb();
    const result = await db.collection("services").deleteOne({
        _id: serviceId,
        vendorId: req.auth.userId,
    });
    if (!result.deletedCount)
        throw new HttpError(404, "Service not found for this vendor.");
    res.json({ success: true, message: "Service deleted." });
}));
servicesRouter.patch("/:id/availability", authenticate, requireRole("vendor"), asyncHandler(async (req, res) => {
    const serviceId = getObjectIdRouteParam(req.params.id, "service");
    const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);
    const db = await getDb();
    const result = await db.collection("services").updateOne({ _id: serviceId, vendorId: req.auth.userId, status: "approved" }, { $set: { isActive, updatedAt: new Date() } });
    if (!result.modifiedCount)
        throw new HttpError(404, "Approved service not found for this vendor.");
    res.json({
        success: true,
        message: isActive ? "Service made available." : "Service availability paused.",
    });
}));
