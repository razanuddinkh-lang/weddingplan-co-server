import { Router } from "express";
import { ObjectId, type Document, type Filter } from "mongodb";
import { z } from "zod";

import { getDb } from "../config/db.js";
import { authenticate, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/async-handler.js";
import { HttpError } from "../utils/http-error.js";
import { getObjectIdRouteParam } from "../utils/route-param.js";

type BiodataStatus = "draft" | "pending" | "approved" | "rejected";
type BiodataVisibility = "private" | "public";
type BiodataProfileType = "bride" | "groom";

type BiodataDocument = Document & {
  userId: string;
  profileType: BiodataProfileType;
  fullName: string;
  dateOfBirth: string;
  heightCm?: number;
  maritalStatus: "never-married" | "divorced" | "widowed";
  religion?: string;
  education: string;
  occupation: string;
  incomeRange?: string;
  city: string;
  country: string;
  motherTongue?: string;
  languages: string[];
  aboutMe: string;
  familyBackground?: string;
  partnerPreferences?: string;
  contactPhone?: string;
  photoUrl?: string;
  visibility: BiodataVisibility;
  status: BiodataStatus;
  isPublished: boolean;
  createdAt: Date;
  updatedAt: Date;
  reviewedAt?: Date;
  reviewedBy?: string;
};

export const biodataRouter = Router();

const dateOfBirthSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD for date of birth.")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime())) return false;

    // Reject impossible dates that JavaScript might otherwise roll into the next month.
    if (date.toISOString().slice(0, 10) !== value) return false;
    if (date > new Date()) return false;

    const today = new Date();
    let age = today.getUTCFullYear() - date.getUTCFullYear();
    const monthDifference = today.getUTCMonth() - date.getUTCMonth();

    if (
      monthDifference < 0 ||
      (monthDifference === 0 && today.getUTCDate() < date.getUTCDate())
    ) {
      age -= 1;
    }

    return age >= 18;
  }, "Biodata profiles are available only to adults aged 18 or older.");

const biodataInput = z
  .object({
    profileType: z.enum(["bride", "groom"]),
    fullName: z.string().trim().min(2).max(100),
    dateOfBirth: dateOfBirthSchema,
    heightCm: z.number().int().min(120).max(230).optional(),
    maritalStatus: z.enum(["never-married", "divorced", "widowed"]),
    religion: z.string().trim().max(80).optional(),
    education: z.string().trim().min(2).max(140),
    occupation: z.string().trim().min(2).max(140),
    incomeRange: z.string().trim().max(100).optional(),
    city: z.string().trim().min(2).max(100),
    country: z.string().trim().min(2).max(100),
    motherTongue: z.string().trim().max(80).optional(),
    languages: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
    aboutMe: z.string().trim().min(30).max(2500),
    familyBackground: z.string().trim().max(1500).optional(),
    partnerPreferences: z.string().trim().max(1500).optional(),
    contactPhone: z.string().trim().max(40).optional(),
    photoUrl: z.string().url().max(2000).optional().or(z.literal("")),
    visibility: z.enum(["private", "public"]).default("private"),
  })
  .strict();

type BiodataInput = z.infer<typeof biodataInput>;

function ageFromDob(value: string): number {
  const dob = new Date(`${value}T00:00:00.000Z`);
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const monthDifference = now.getUTCMonth() - dob.getUTCMonth();

  if (
    monthDifference < 0 ||
    (monthDifference === 0 && now.getUTCDate() < dob.getUTCDate())
  ) {
    age -= 1;
  }

  return age;
}

function serializeOwn(doc: BiodataDocument | null) {
  if (!doc) return null;

  return {
    ...doc,
    _id: doc._id instanceof ObjectId ? doc._id.toHexString() : String(doc._id),
  };
}

/** Public output deliberately excludes userId and contactPhone. */
function serializePublic(doc: BiodataDocument) {
  return {
    id: doc._id instanceof ObjectId ? doc._id.toHexString() : String(doc._id),
    profileType: doc.profileType,
    photoUrl: doc.photoUrl || "",
    fullName: doc.fullName,
    age: ageFromDob(doc.dateOfBirth),
    heightCm: doc.heightCm,
    maritalStatus: doc.maritalStatus,
    religion: doc.religion,
    education: doc.education,
    occupation: doc.occupation,
    city: doc.city,
    country: doc.country,
    motherTongue: doc.motherTongue,
    languages: doc.languages,
    aboutMe: doc.aboutMe,
    familyBackground: doc.familyBackground,
    partnerPreferences: doc.partnerPreferences,
    createdAt: doc.createdAt,
  };
}

// A customer owns one biodata record. Private fields are never returned by public endpoints.
biodataRouter.get(
  "/mine",
  authenticate,
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const doc = await db
      .collection<BiodataDocument>("biodata")
      .findOne({ userId: req.auth!.userId });

    res.json({ success: true, data: serializeOwn(doc) });
  }),
);

// Save or update the signed-in customer's Bride/Groom biodata.
biodataRouter.put(
  "/mine",
  authenticate,
  requireRole("customer"),
  asyncHandler(async (req, res) => {
    const input: BiodataInput = biodataInput.parse(req.body);
    const db = await getDb();
    const now = new Date();

    // Explicit annotation prevents TypeScript from widening this to `string`.
    const status: BiodataStatus =
      input.visibility === "public" ? "pending" : "draft";

    // Explicit document type ensures status remains the valid union above.
    const update: Partial<BiodataDocument> = {
      ...input,
      userId: req.auth!.userId,
      status,
      isPublished: false,
      updatedAt: now,
    };

    await db.collection<BiodataDocument>("biodata").updateOne(
      { userId: req.auth!.userId },
      {
        $set: update,
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );

    const saved = await db
      .collection<BiodataDocument>("biodata")
      .findOne({ userId: req.auth!.userId });

    res.json({
      success: true,
      message:
        input.visibility === "public"
          ? "Biodata saved and sent to the admin team for publication review."
          : "Private biodata saved. Only you and authorized admins can view it.",
      data: serializeOwn(saved),
    });
  }),
);

// Public directory: only profiles submitted for publication and approved by an admin.
biodataRouter.get(
  "/public",
  asyncHandler(async (req, res) => {
    const db = await getDb();

    const filter: Filter<BiodataDocument> = {
      visibility: "public",
      status: "approved",
      isPublished: true,
    };

    if (req.query.profileType === "bride" || req.query.profileType === "groom") {
      filter.profileType = req.query.profileType;
    }

    if (typeof req.query.city === "string" && req.query.city.trim()) {
      const safe = req.query.city.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.city = { $regex: safe, $options: "i" };
    }

    if (typeof req.query.search === "string" && req.query.search.trim()) {
      const safe = req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.$or = [
        { fullName: { $regex: safe, $options: "i" } },
        { education: { $regex: safe, $options: "i" } },
        { occupation: { $regex: safe, $options: "i" } },
      ];
    }

    const docs = await db
      .collection<BiodataDocument>("biodata")
      .find(filter)
      .sort({ updatedAt: -1 })
      .limit(60)
      .toArray();

    res.json({ success: true, data: docs.map(serializePublic) });
  }),
);

// Public details are only returned for approved, published profiles.
biodataRouter.get(
  "/public/:id",
  asyncHandler(async (req, res) => {
    const id = getObjectIdRouteParam(req.params.id, "biodata profile");
    const db = await getDb();

    const doc = await db.collection<BiodataDocument>("biodata").findOne({
      _id: id,
      visibility: "public",
      status: "approved",
      isPublished: true,
    });

    if (!doc) {
      throw new HttpError(404, "This biodata profile is unavailable.");
    }

    res.json({ success: true, data: serializePublic(doc) });
  }),
);

// Admin moderation endpoints are defined in routes/admin.ts.
