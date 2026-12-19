import {
  ObjectId,
  type Db,
  type Document,
  type Filter,
  type UpdateFilter,
  type UpdateResult,
} from "mongodb";

export type UserDocument = Document & {
  id?: string;
  name?: string;
  email?: string;
  image?: string;
  role?: string;
  isBlocked?: boolean;
  businessName?: string;
  subscriptionPlan?: string;
  subscriptionExpiresAt?: Date | string | null;
  stripeCustomerId?: string | null;
  stripeSubscriptionId?: string | null;
  stripePriceId?: string | null;
  stripeSubscriptionStatus?: string | null;
  stripeLastEventCreated?: number;
  _id?: ObjectId | string;
};

/**
 * Match a Better Auth logical user ID against either representation used in
 * MongoDB: a raw `id` property, a string `_id`, or an ObjectId `_id`.
 */
export function userIdFilter(
  userId: string,
  extra: Filter<UserDocument> = {},
): Filter<UserDocument> {
  const identityConditions: Filter<UserDocument>[] = [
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

export async function findUserById(
  db: Db,
  userId: string,
  projection?: Record<string, 0 | 1>,
) {
  return db.collection<UserDocument>("user").findOne(
    userIdFilter(userId),
    projection ? { projection } : {},
  );
}

export function updateUserById(
  db: Db,
  userId: string,
  update: UpdateFilter<UserDocument>,
  extra: Filter<UserDocument> = {},
): Promise<UpdateResult> {
  return db.collection<UserDocument>("user").updateOne(
    userIdFilter(userId, extra),
    update,
  );
}

/** Return the stable Better Auth ID expected by the API and business records. */
export function getUserId(user: UserDocument): string {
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

export function userSummary(user: UserDocument | null, fields: string[] = []): Record<string, unknown> | undefined {
  if (!user) return undefined;

  const result: Record<string, unknown> = { id: getUserId(user) };
  for (const field of fields) {
    if (field in user) result[field] = user[field];
  }
  return result;
}
