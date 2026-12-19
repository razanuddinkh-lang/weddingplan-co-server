import { createRemoteJWKSet, jwtVerify } from "jose";
import { env } from "../config/env.js";
import { getDb } from "../config/db.js";
import { findUserById } from "../utils/user-store.js";
const jwks = createRemoteJWKSet(new URL(`${env.betterAuthUrl}/api/auth/jwks`));
const allowedRoles = ["customer", "vendor", "admin"];
export const authenticate = async (req, res, next) => {
    try {
        const authorization = req.headers.authorization;
        if (!authorization?.startsWith("Bearer ")) {
            res.status(401).json({
                success: false,
                message: "Sign in to continue.",
            });
            return;
        }
        const token = authorization.slice("Bearer ".length).trim();
        if (!token) {
            res.status(401).json({
                success: false,
                message: "Authentication token is missing.",
            });
            return;
        }
        const { payload } = await jwtVerify(token, jwks, {
            issuer: env.betterAuthUrl,
            audience: env.betterAuthUrl,
        });
        // Better Auth's JWT plugin uses the user ID as `sub` by default.
        // The custom definePayload in client/src/lib/auth.ts also includes `id`.
        const userId = (typeof payload.sub === "string" && payload.sub.trim()) ||
            (typeof payload.id === "string" && payload.id.trim()) ||
            "";
        if (!userId) {
            res.status(401).json({
                success: false,
                message: "Invalid authentication token: user ID is missing.",
            });
            return;
        }
        const db = await getDb();
        // Important: raw MongoDB documents may store the Better Auth ID as `_id`
        // instead of a visible `id` field. findUserById checks both formats.
        const user = await findUserById(db, userId);
        if (!user) {
            console.warn("[WedPlan auth] User record was not found", {
                userId,
                database: db.databaseName,
            });
            res.status(401).json({
                success: false,
                message: "Account could not be found. Please sign in again or contact support.",
            });
            return;
        }
        if (user.isBlocked === true) {
            res.status(403).json({
                success: false,
                message: "This account has been blocked. Contact support.",
            });
            return;
        }
        const roleValue = typeof user.role === "string" ? user.role : "customer";
        const role = allowedRoles.includes(roleValue)
            ? roleValue
            : "customer";
        const expiryValue = user.subscriptionExpiresAt;
        const expiresAt = expiryValue instanceof Date
            ? expiryValue
            : typeof expiryValue === "string"
                ? new Date(expiryValue)
                : undefined;
        const subscriptionStatus = user.stripeSubscriptionStatus;
        const subscriptionStatusIsActive = !subscriptionStatus || subscriptionStatus === "active" || subscriptionStatus === "trialing";
        const subscriptionPlan = user.subscriptionPlan === "premium" &&
            subscriptionStatusIsActive &&
            (!expiresAt || (Number.isFinite(expiresAt.getTime()) && expiresAt > new Date()))
            ? "premium"
            : "free";
        req.auth = {
            userId,
            email: String(user.email || ""),
            name: String(user.name || ""),
            role,
            isBlocked: false,
            subscriptionPlan,
            subscriptionExpiresAt: expiresAt && Number.isFinite(expiresAt.getTime()) ? expiresAt : undefined,
        };
        next();
    }
    catch (error) {
        const code = error && typeof error === "object" && "code" in error
            ? String(error.code || "")
            : "";
        if (code.startsWith("ERR_JWT") || (error instanceof Error && error.name === "JWTExpired")) {
            res.status(401).json({
                success: false,
                message: "Your session has expired. Please sign in again.",
            });
            return;
        }
        next(error);
    }
};
export function requireRole(...roles) {
    return (req, res, next) => {
        if (!req.auth) {
            res.status(401).json({
                success: false,
                message: "Authentication required.",
            });
            return;
        }
        if (!roles.includes(req.auth.role)) {
            res.status(403).json({
                success: false,
                message: "You do not have permission to perform this action.",
            });
            return;
        }
        next();
    };
}
