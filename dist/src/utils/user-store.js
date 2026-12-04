import { ObjectId, } from "mongodb";
/**
 * Match a Better Auth logical user ID against either representation used in
 * MongoDB: a raw `id` property, a string `_id`, or an ObjectId `_id`.
 */
export function userIdFilter(userId, extra = {}) {
    const identityConditions = [
        { id: userId },
        { _id: userId },
    ];
    if (ObjectId.isValid(userId)) {
        identityConditions.push({ _id: new ObjectId(userId) });
    }
    return {
        $and: [
            { $or: identityConditions },
            extra,
        ],
    };
}
export async function findUserById(db, userId, projection) {
    return db.collection("user").findOne(userIdFilter(userId), projection ? { projection } : {});
}
export function updateUserById(db, userId, update, extra = {}) {
    return db.collection("user").updateOne(userIdFilter(userId, extra), update);
}
/** Return the stable Better Auth ID expected by the API and business records. */
export function getUserId(user) {
    if (typeof user.id === "string" && user.id.length > 0) {
        return user.id;
    }
    if (user._id instanceof ObjectId) {
        return user._id.toHexString();
    }
    if (typeof user._id === "string") {
        return user._id;
    }
    return "";
}
export function userSummary(user, fields = []) {
    if (!user)
        return undefined;
    const result = { id: getUserId(user) };
    for (const field of fields) {
        if (field in user)
            result[field] = user[field];
    }
    return result;
}
