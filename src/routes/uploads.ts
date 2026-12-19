import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { env } from "../config/env.js";
import { imageUpload } from "../middleware/upload.js";
import { HttpError } from "../utils/http-error.js";

export const uploadsRouter = Router();
export const signupProfileUploadsRouter = Router();

// Signup photo uploads happen before authentication, so limit this public endpoint.
signupProfileUploadsRouter.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { success: false, message: "Too many profile image uploads. Please try again later." },
}));

async function uploadToImgbb(req: import("express").Request, res: import("express").Response, next: import("express").NextFunction) {
  try {
    if (!env.imgbbApiKey) throw new HttpError(503, "Image hosting is not configured. Add IMGBB_API_KEY to server/.env.");
    if (!req.file) throw new HttpError(400, "Select an image to upload.");
    const form = new FormData();
    form.append("image", req.file.buffer.toString("base64"));
    form.append("name", req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 80));
    const response = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(env.imgbbApiKey)}`, { method: "POST", body: form });
    const result = await response.json() as { success?: boolean; data?: { url?: string }; error?: { message?: string } };
    if (!response.ok || !result.success || !result.data?.url) {
      throw new HttpError(502, result.error?.message || "Image upload failed. Try another image.");
    }
    res.status(201).json({ success: true, data: { url: result.data.url } });
  } catch (error) {
    next(error);
  }
}

signupProfileUploadsRouter.post("/", imageUpload.single("image"), uploadToImgbb);
uploadsRouter.post("/", imageUpload.single("image"), uploadToImgbb);
