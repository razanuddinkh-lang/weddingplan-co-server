import multer from "multer";
import { HttpError } from "../utils/http-error.js";
export const imageUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 6 * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, callback) => {
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.mimetype))
            return callback(new HttpError(400, "Upload a JPG, PNG, or WebP image."));
        callback(null, true);
    },
});
