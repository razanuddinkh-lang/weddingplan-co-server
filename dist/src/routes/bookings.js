import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "../config/db.js";
import { requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/async-handler.js";
import { HttpError } from "../utils/http-error.js";
import { getObjectIdRouteParam } from "../utils/route-param.js";
import { findUserById, userSummary } from "../utils/user-store.js";
export const bookingsRouter = Router();
const createSchema = z.object({
    serviceId: z.string().refine(ObjectId.isValid, "Invalid service ID."),
    eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    eventLocation: z.string().trim().min(2).max(180),
    message: z.string().trim().max(2000).optional(),
});
async function enrich(db, booking) {
    const [service, customerDoc, vendorDoc] = await Promise.all([
        db.collection("services").findOne({ _id: new ObjectId(booking.serviceId) }),
        findUserById(db, String(booking.customerId), { name: 1, email: 1, image: 1 }),
        findUserById(db, String(booking.vendorId), { name: 1, email: 1, businessName: 1 }),
    ]);
    return {
        ...booking,
        _id: booking._id.toString(),
        service: service ? { ...service, _id: service._id.toString() } : undefined,
        customer: userSummary(customerDoc, ["name", "email", "image"]),
        vendor: userSummary(vendorDoc, ["name", "email", "businessName"]),
    };
}
bookingsRouter.post("/", requireRole("customer"), asyncHandler(async (req, res) => {
    const input = createSchema.parse(req.body);
    const db = await getDb();
    const service = await db.collection("services").findOne({
        _id: new ObjectId(input.serviceId),
        status: "approved",
        isActive: true,
    });
    if (!service)
        throw new HttpError(404, "This service is not available for booking.");
    if (service.vendorId === req.auth.userId)
        throw new HttpError(403, "You cannot book your own service.");
    const duplicate = await db.collection("bookings").findOne({
        serviceId: input.serviceId,
        customerId: req.auth.userId,
        eventDate: input.eventDate,
        status: { $in: ["pending", "accepted"] },
    });
    if (duplicate) {
        throw new HttpError(409, "You already have an active request for this service on that event date.");
    }
    const doc = {
        ...input,
        vendorId: service.vendorId,
        customerId: req.auth.userId,
        status: "pending",
        createdAt: new Date(),
        updatedAt: new Date(),
    };
    const result = await db.collection("bookings").insertOne(doc);
    res.status(201).json({
        success: true,
        message: "Booking request sent.",
        data: { ...doc, _id: result.insertedId.toString() },
    });
}));
bookingsRouter.get("/summary", requireRole("customer"), asyncHandler(async (req, res) => {
    const db = await getDb();
    const rows = await db.collection("bookings").aggregate([
        { $match: { customerId: req.auth.userId } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
    ]).toArray();
    const counts = Object.fromEntries(rows.map((row) => [row._id, row.count]));
    const totalBookings = Object.values(counts).reduce((total, count) => total + Number(count), 0);
    res.json({
        success: true,
        data: {
            totalBookings,
            pendingBookings: counts.pending || 0,
            acceptedBookings: counts.accepted || 0,
            rejectedBookings: counts.rejected || 0,
        },
    });
}));
bookingsRouter.get("/mine", requireRole("customer"), asyncHandler(async (req, res) => {
    const db = await getDb();
    const docs = await db.collection("bookings").find({ customerId: req.auth.userId }).sort({ createdAt: -1 }).toArray();
    res.json({ success: true, data: await Promise.all(docs.map((doc) => enrich(db, doc))) });
}));
bookingsRouter.get("/requests", requireRole("vendor"), asyncHandler(async (req, res) => {
    const db = await getDb();
    const docs = await db.collection("bookings").find({ vendorId: req.auth.userId }).sort({ createdAt: -1 }).toArray();
    res.json({ success: true, data: await Promise.all(docs.map((doc) => enrich(db, doc))) });
}));
bookingsRouter.patch("/:id/cancel", requireRole("customer"), asyncHandler(async (req, res) => {
    const bookingId = getObjectIdRouteParam(req.params.id, "booking");
    const db = await getDb();
    const result = await db.collection("bookings").updateOne({ _id: bookingId, customerId: req.auth.userId, status: "pending" }, { $set: { status: "cancelled", updatedAt: new Date() } });
    if (!result.modifiedCount) {
        throw new HttpError(409, "Only your own pending booking requests can be cancelled.");
    }
    res.json({ success: true, message: "Booking request cancelled." });
}));
bookingsRouter.patch("/:id/decision", requireRole("vendor"), asyncHandler(async (req, res) => {
    const bookingId = getObjectIdRouteParam(req.params.id, "booking");
    const input = z.object({ status: z.enum(["accepted", "rejected"]) }).parse(req.body);
    const db = await getDb();
    const result = await db.collection("bookings").updateOne({ _id: bookingId, vendorId: req.auth.userId, status: "pending" }, { $set: { status: input.status, updatedAt: new Date() } });
    if (!result.modifiedCount) {
        throw new HttpError(409, "Only pending requests for your own services can be processed.");
    }
    res.json({ success: true, message: `Booking request ${input.status}.` });
}));
