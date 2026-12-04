import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB || "weddingplan";
const email = process.argv[2]?.trim().toLowerCase();

if (!uri || !email) {
  console.error("Usage: npm run check:user -- user@example.com");
  process.exit(1);
}

const client = new MongoClient(uri);

try {
  await client.connect();
  const db = client.db(dbName);
  const user = await db.collection("user").findOne({ email });
  if (!user) {
    console.log("Database:", db.databaseName);
    console.log("Account found: false");
    process.exitCode = 1;
  } else {
    const betterAuthId = typeof user.id === "string"
      ? user.id
      : user._id instanceof ObjectId
        ? user._id.toHexString()
        : String(user._id ?? "");
    console.log("Database:", db.databaseName);
    console.log("Account found: true");
    console.log("MongoDB _id:", user._id?.toString?.() ?? String(user._id));
    console.log("Better Auth ID used by APIs:", betterAuthId || "missing");
    console.log("Email:", user.email);
    console.log("Role:", user.role || "customer (default)");
    console.log("Blocked:", Boolean(user.isBlocked));
    if (!betterAuthId) process.exitCode = 1;
  }
} catch (error) {
  console.error("Database check failed:", error);
  process.exitCode = 1;
} finally {
  await client.close();
}
