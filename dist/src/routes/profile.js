import { Router } from "express";
import { z } from "zod";
import { getDb } from "../config/db.js";
import { asyncHandler } from "../utils/async-handler.js";
import { HttpError } from "../utils/http-error.js";
import { findUserById, getUserId, updateUserById } from "../utils/user-store.js";
export const profileRouter = Router();
profileRouter.get("/", asyncHandler(async (req, res) => {
    const db = await getDb();
    const user = await findUserById(db, req.auth.userId, {
        _id: 1,
        id: 1,
        name: 1,
        email: 1,
        image: 1,
        role: 1,
        isBlocked: 1,
        businessName: 1,
        subscriptionPlan: 1,
        subscriptionExpiresAt: 1,
    });
    if (!user)
        throw new HttpError(404, "Account not found.");
    res.json({
        success: true,
        data: {
            id: getUserId(user),
            name: user.name,
            email: user.email,
            image: user.image,
            role: user.role || "customer",
            isBlocked: Boolean(user.isBlocked),
            businessName: user.businessName,
            subscriptionPlan: user.subscriptionPlan || "free",
            subscriptionExpiresAt: user.subscriptionExpiresAt,
        },
    });
}));
profileRouter.patch("/role", asyncHandler(async (req, res) => {
    const input = z.object({
        role: z.literal("vendor"),
        businessName: z.string().trim().min(2).max(120),
    }).parse(req.body);
    if (req.auth.role !== "customer") {
        throw new HttpError(403, "Only a customer account can complete vendor onboarding.");
    }
    const db = await getDb();
    const result = await updateUserById(db, req.auth.userId, { $set: { role: "vendor", businessName: input.businessName, updatedAt: new Date() } }, { role: "customer" });
    if (!result.matchedCount) {
        throw new HttpError(409, "Your account could not be updated. Refresh and try again.");
    }
    res.json({
        success: true,
        message: "Vendor profile enabled. Sign out and sign in again to refresh your dashboard.",
        data: { role: "vendor", businessName: input.businessName },
    });
}));
profileRouter.patch("/", asyncHandler(async (req, res) => {
    const input = z.object({
        name: z.string().trim().min(2).max(80).optional(),
        image: z.string().url().max(2000).optional().or(z.literal("")),
        businessName: z.string().trim().max(120).optional(),
    }).refine((value) => Object.keys(value).length > 0).parse(req.body);
    const update = { updatedAt: new Date() };
    if (input.name)
        update.name = input.name;
    if (input.image !== undefined)
        update.image = input.image;
    if (input.businessName !== undefined && req.auth.role === "vendor") {
        update.businessName = input.businessName;
    }
    const db = await getDb();
    const result = await updateUserById(db, req.auth.userId, {
        $set: update,
    });
    if (!result.matchedCount)
        throw new HttpError(404, "Account not found.");
    res.json({ success: true, message: "Profile updated." });
}));
