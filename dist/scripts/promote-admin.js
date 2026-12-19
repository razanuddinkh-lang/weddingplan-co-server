import "dotenv/config";
import { MongoClient } from "mongodb";
const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB || 'weddingplan';
const email = process.argv[2]?.trim().toLowerCase();
if (!uri || !email) {
    console.error('Usage: npm run promote-admin -- user@example.com');
    process.exit(1);
}
const client = new MongoClient(uri);
try {
    await client.connect();
    const result = await client.db(dbName).collection('user').updateOne({ email }, { $set: { role: 'admin', isBlocked: false, updatedAt: new Date() } });
    if (!result.matchedCount) {
        console.error(`No account exists for ${email}. Register this account first.`);
        process.exitCode = 1;
    }
    else
        console.log(`Admin role assigned to ${email}. Sign out and sign in again to refresh your token.`);
}
finally {
    await client.close();
}
