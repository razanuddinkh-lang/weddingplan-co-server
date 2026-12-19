import { Router } from "express";
import { z } from "zod";
import { getDb } from "../config/db.js";
import { asyncHandler } from "../utils/async-handler.js";
import { HttpError } from "../utils/http-error.js";
import { getObjectIdRouteParam, getStringRouteParam } from "../utils/route-param.js";
import { findUserById, getUserId, updateUserById, userSummary } from "../utils/user-store.js";
export const adminRouter = Router();
function view(doc) {
    return { ...doc, _id: doc._id.toString() };
}
adminRouter.get("/overview", asyncHandler(async (_req, res) => {
    const db = await getDb();
    const [totalUsers, totalVendors, totalCustomers, totalServices, pendingServices, totalTransactions, pendingBiodata] = await Promise.all([
        db.collection("user").countDocuments({}),
        db.collection("user").countDocuments({ role: "vendor" }),
        db.collection("user").countDocuments({ role: "customer" }),
        db.collection("services").countDocuments({}),
        db.collection("services").countDocuments({ status: "pending" }),
        db.collection("transactions").countDocuments({}),
        db.collection("biodata").countDocuments({ status: "pending" }),
    ]);
    res.json({
        success: true,
        data: { totalUsers, totalVendors, totalCustomers, totalServices, pendingServices, totalTransactions, pendingBiodata },
    });
}));
adminRouter.get("/users", asyncHandler(async (req, res) => {
    const db = await getDb();
    const filter = {};
    if (typeof req.query.role === "string" && ["customer", "vendor", "admin"].includes(req.query.role)) {
        filter.role = req.query.role;
    }
    if (typeof req.query.search === "string" && req.query.search.trim()) {
        const escaped = req.query.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        filter.$or = [
            { name: { $regex: escaped, $options: "i" } },
            { email: { $regex: escaped, $options: "i" } },
        ];
    }
    const docs = await db.collection("user").find(filter, {
        projection: {
            _id: 1,
            id: 1,
            name: 1,
            email: 1,
            image: 1,
            role: 1,
            isBlocked: 1,
            businessName: 1,
            subscriptionPlan: 1,
        },
    }).sort({ createdAt: -1 }).limit(200).toArray();
    res.json({
        success: true,
        data: docs.map((user) => ({
            id: getUserId(user),
            name: user.name,
            email: user.email,
            image: user.image,
            role: user.role || "customer",
            isBlocked: Boolean(user.isBlocked),
            businessName: user.businessName,
            subscriptionPlan: user.subscriptionPlan || "free",
        })),
    });
}));
adminRouter.patch("/users/:id/block", asyncHandler(async (req, res) => {
    const targetId = getStringRouteParam(req.params.id, "user ID");
    const { isBlocked } = z.object({ isBlocked: z.boolean() }).parse(req.body);
    if (targetId === req.auth.userId) {
        throw new HttpError(400, "You cannot block your own admin account.");
    }
    const db = await getDb();
    const target = await findUserById(db, targetId);
    if (!target)
        throw new HttpError(404, "User not found.");
    if (target.role === "admin") {
        throw new HttpError(403, "Admin accounts cannot be blocked from this screen.");
    }
    const result = await updateUserById(db, targetId, { $set: { isBlocked, updatedAt: new Date() } }, { role: { $ne: "admin" } });
    if (!result.matchedCount)
        throw new HttpError(409, "User could not be updated.");
    res.json({ success: true, message: isBlocked ? "User blocked." : "User unblocked." });
}));
adminRouter.get("/services", asyncHandler(async (req, res) => {
    const db = await getDb();
    const status = typeof req.query.status === "string" ? req.query.status : "pending";
    const filter = status === "all" ? {} : { status };
    const docs = await db.collection("services").find(filter).sort({ createdAt: -1 }).limit(200).toArray();
    const data = await Promise.all(docs.map(async (service) => {
        const vendor = await findUserById(db, String(service.vendorId || ""), {
            name: 1,
            email: 1,
            businessName: 1,
            subscriptionPlan: 1,
        });
        return {
            ...view(service),
            vendor: userSummary(vendor, ["name", "email", "businessName", "subscriptionPlan"]),
        };
    }));
    res.json({ success: true, data });
}));
adminRouter.patch("/services/:id/review", asyncHandler(async (req, res) => {
    const serviceId = getObjectIdRouteParam(req.params.id, "service");
    const { status } = z.object({ status: z.enum(["approved", "rejected"]) }).parse(req.body);
    const db = await getDb();
    const service = await db.collection("services").findOne({ _id: serviceId });
    if (!service)
        throw new HttpError(404, "Service not found.");
    if (status === "approved") {
        const vendor = await findUserById(db, String(service.vendorId || ""));
        const expiryValue = vendor?.subscriptionExpiresAt;
        const expiry = expiryValue instanceof Date
            ? expiryValue
            : typeof expiryValue === "string"
                ? new Date(expiryValue)
                : undefined;
        const premium = vendor?.subscriptionPlan === "premium" &&
            (!vendor.stripeSubscriptionStatus || ["active", "trialing"].includes(vendor.stripeSubscriptionStatus)) &&
            (!expiry || expiry > new Date());
        if (!premium) {
            const active = await db.collection("services").countDocuments({
                vendorId: service.vendorId,
                status: "approved",
                isActive: true,
                _id: { $ne: service._id },
            });
            if (active >= 3) {
                throw new HttpError(403, "This vendor has reached the Free plan limit. Ask them to upgrade before approving another active service.");
            }
        }
    }
    await db.collection("services").updateOne({ _id: service._id }, { $set: { status, isActive: status === "approved", updatedAt: new Date() } });
    res.json({ success: true, message: `Service ${status}.` });
}));
adminRouter.delete("/services/:id", asyncHandler(async (req, res) => {
    const serviceId = getObjectIdRouteParam(req.params.id, "service");
    const db = await getDb();
    const result = await db.collection("services").deleteOne({ _id: serviceId });
    if (!result.deletedCount)
        throw new HttpError(404, "Service not found.");
    res.json({ success: true, message: "Service deleted." });
}));
adminRouter.get("/biodata", asyncHandler(async (req, res) => {
    const db = await getDb();
    const status = typeof req.query.status === "string" ? req.query.status : "pending";
    const filter = status === "all" ? {} : { status };
    const docs = await db.collection("biodata").find(filter).sort({ updatedAt: -1 }).limit(200).toArray();
    res.json({ success: true, data: docs.map((doc) => ({ ...view(doc), contactPhone: doc.contactPhone })) });
}));
adminRouter.patch("/biodata/:id/review", asyncHandler(async (req, res) => {
    const biodataId = getObjectIdRouteParam(req.params.id, "biodata profile");
    const { status } = z.object({ status: z.enum(["approved", "rejected"]) }).parse(req.body);
    const db = await getDb();
    const profile = await db.collection("biodata").findOne({ _id: biodataId });
    if (!profile)
        throw new HttpError(404, "Biodata profile not found.");
    const publish = status === "approved" && profile.visibility === "public";
    await db.collection("biodata").updateOne({ _id: biodataId }, { $set: { status, isPublished: publish, reviewedAt: new Date(), reviewedBy: req.auth.userId, updatedAt: new Date() } });
    res.json({ success: true, message: publish ? "Biodata approved and published." : `Biodata ${status}.` });
}));
adminRouter.get("/transactions", asyncHandler(async (_req, res) => {
    const db = await getDb();
    const docs = await db.collection("transactions").find({}).sort({ createdAt: -1 }).limit(300).toArray();
    const data = await Promise.all(docs.map(async (transaction) => {
        const vendor = await findUserById(db, String(transaction.vendorId || ""), {
            name: 1,
            businessName: 1,
            email: 1,
        });
        return {
            ...view(transaction),
            vendorName: vendor?.businessName || vendor?.name || vendor?.email || transaction.vendorId,
        };
    }));
    res.json({ success: true, data });
}));
