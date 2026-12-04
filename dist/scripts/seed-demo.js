import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB || "weddingplan";
const email = process.argv[2]?.trim().toLowerCase();
if (!uri || !email) {
    console.error("Usage: npm run seed:demo -- vendor@example.com");
    process.exit(1);
}
const client = new MongoClient(uri);
const photos = [
    "https://images.unsplash.com/photo-1537633552985-df8429e8048b?w=1200&q=85",
    "https://images.unsplash.com/photo-1519167758481-83f550bb49b3?w=1200&q=85",
    "https://images.unsplash.com/photo-1523438885200-e635ba2c371e?w=1200&q=85",
    "https://images.unsplash.com/photo-1555244162-803834f70033?w=1200&q=85",
    "https://images.unsplash.com/photo-1522335789203-aabd1fc54bc9?w=1200&q=85",
    "https://images.unsplash.com/photo-1519741497674-611481863552?w=1200&q=85",
];
const samples = [
    ["Golden Hour Wedding Photography", "Photography & Videography", 1450, "Austin, TX"],
    ["The Garden House Venue", "Wedding Venues", 4200, "Austin, TX"],
    ["Wildflower Table & Florals", "Decoration & Florist", 980, "Round Rock, TX"],
    ["Gather & Graze Catering", "Catering Services", 65, "Austin, TX"],
    ["The Bridal Edit Studio", "Makeup & Styling", 650, "Austin, TX"],
    ["Ever After Films", "Photography & Videography", 1850, "Georgetown, TX"],
];
try {
    await client.connect();
    const db = client.db(dbName);
    const vendor = await db.collection("user").findOne({ email });
    if (!vendor) {
        console.error(`Vendor account not found for ${email}. Register first.`);
        process.exitCode = 1;
    }
    else if (vendor.role !== "vendor") {
        console.error("This account is not a vendor. Complete vendor registration first.");
        process.exitCode = 1;
    }
    else {
        const vendorId = typeof vendor.id === "string"
            ? vendor.id
            : vendor._id instanceof ObjectId
                ? vendor._id.toHexString()
                : String(vendor._id || "");
        if (!vendorId) {
            console.error("Vendor record has no usable identifier.");
            process.exitCode = 1;
        }
        else {
            await db.collection("services").insertMany(samples.map((sample, index) => ({
                vendorId,
                serviceName: sample[0],
                category: sample[1],
                price: sample[2],
                location: sample[3],
                description: `Demo listing for ${sample[0]}. Replace this description, pricing, portfolio images, and service information with verified details before publishing a real business listing.`,
                images: [photos[index]],
                status: "approved",
                isActive: true,
                isDemo: true,
                createdAt: new Date(),
                updatedAt: new Date(),
            })));
            console.log("Six demo services inserted. Replace or delete demo listings before launch.");
        }
    }
}
catch (error) {
    console.error("Could not seed demo services:", error);
    process.exitCode = 1;
}
finally {
    await client.close();
}
