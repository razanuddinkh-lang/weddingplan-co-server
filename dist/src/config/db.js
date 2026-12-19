import { MongoClient } from "mongodb";
import { env } from "./env.js";
const client = new MongoClient(env.mongoUri, { maxPoolSize: 15, serverSelectionTimeoutMS: 10000 });
let dbPromise = null;
export async function getDb() {
    if (!dbPromise)
        dbPromise = client.connect().then(() => client.db(env.mongoDb)).catch((error) => { dbPromise = null; throw error; });
    return dbPromise;
}
export async function ensureIndexes() {
    const db = await getDb();
    await Promise.all([
        db.collection("services").createIndex({ vendorId: 1, status: 1, isActive: 1 }),
        db.collection("services").createIndex({ status: 1, isActive: 1, createdAt: -1 }),
        db.collection("bookings").createIndex({ customerId: 1, createdAt: -1 }),
        db.collection("bookings").createIndex({ vendorId: 1, status: 1, createdAt: -1 }),
        db.collection("bookings").createIndex({ serviceId: 1, eventDate: 1, status: 1 }),
        db.collection("transactions").createIndex({ stripeSessionId: 1 }, { unique: true, sparse: true }),
        db.collection("transactions").createIndex({ stripeInvoiceId: 1 }, { unique: true, sparse: true }),
        db.collection("transactions").createIndex({ stripeSubscriptionId: 1 }),
        db.collection("transactions").createIndex({ vendorId: 1, createdAt: -1 }),
        db.collection("user").createIndex({ stripeSubscriptionId: 1 }, { sparse: true }),
        db.collection("user").createIndex({ stripeCustomerId: 1 }, { sparse: true }),
        db.collection("biodata").createIndex({ userId: 1 }, { unique: true }),
        db.collection("biodata").createIndex({ visibility: 1, status: 1, isPublished: 1, updatedAt: -1 }),
    ]);
}
