import { Router } from "express";
import { getDb } from "../config/db.js";
import { asyncHandler } from "../utils/async-handler.js";
export const vendorRouter = Router();
function view(doc) { return { ...doc, _id: doc._id.toString() }; }
vendorRouter.get("/overview", asyncHandler(async (req, res) => { const db = await getDb(); const vendorId = req.auth.userId; const [totalServices, activeServices, pendingBookings, acceptedBookings] = await Promise.all([db.collection("services").countDocuments({ vendorId }), db.collection("services").countDocuments({ vendorId, status: "approved", isActive: true }), db.collection("bookings").countDocuments({ vendorId, status: "pending" }), db.collection("bookings").countDocuments({ vendorId, status: "accepted" })]); res.json({ success: true, data: { totalServices, activeServices, pendingBookings, acceptedBookings, subscriptionPlan: req.auth.subscriptionPlan } }); }));
vendorRouter.get("/services", asyncHandler(async (req, res) => { const db = await getDb(); const docs = await db.collection("services").find({ vendorId: req.auth.userId }).sort({ createdAt: -1 }).toArray(); res.json({ success: true, data: docs.map(view) }); }));
