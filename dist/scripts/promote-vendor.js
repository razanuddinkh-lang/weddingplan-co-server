import "dotenv/config";
import { MongoClient } from "mongodb";
const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB || "weddingplan";
const email = process.argv[2]?.trim().toLowerCase();
if (!uri || !email) {
    console.error("Usage: npm run promote-vendor -- user@example.com");
    process.exit(1);
}
const client = new MongoClient(uri);
try {
    await client.connect();
    const users = client.db(dbName).collection("user");
    const user = await users.findOne({ email }, { projection: { email: 1, role: 1 } });
    if (!user) {
        console.error(`No registered account found for ${email}.`);
        process.exitCode = 1;
    }
    else if (user.role === "admin") {
        console.error("This account is an admin. It will not be changed to vendor.");
        process.exitCode = 1;
    }
    else {
        const result = await users.updateOne({ email, role: { $ne: "admin" } }, { $set: { role: "vendor", updatedAt: new Date() } });
        if (!result.matchedCount) {
            console.error("The account could not be promoted. Check its current role.");
            process.exitCode = 1;
        }
        else {
            console.log(`Vendor role assigned to ${email}. Sign out and sign in again.`);
        }
    }
}
catch (error) {
    console.error("Unable to promote vendor:", error);
    process.exitCode = 1;
}
finally {
    await client.close();
}
