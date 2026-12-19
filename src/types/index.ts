import type { Request } from "express";
export type UserRole = "customer" | "vendor" | "admin";
export type ServiceStatus = "pending" | "approved" | "rejected";
export type BookingStatus = "pending" | "accepted" | "rejected" | "cancelled";
export type AuthUser = { userId: string; email: string; name: string; role: UserRole; isBlocked: boolean; subscriptionPlan: "free" | "premium"; subscriptionExpiresAt?: Date };
declare global { namespace Express { interface Request { auth?: AuthUser } } }
export type AuthRequest = Request & { auth: AuthUser };
