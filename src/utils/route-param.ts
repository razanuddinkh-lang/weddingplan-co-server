import { ObjectId } from "mongodb";
import { HttpError } from "./http-error.js";

/** Express 5 route params may be typed as string | string[] | undefined. */
export function getStringRouteParam(value: unknown, label: string): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (typeof candidate !== "string" || candidate.trim().length === 0) {
    throw new HttpError(400, `Invalid ${label}.`);
  }
  return candidate.trim();
}

export function getObjectIdRouteParam(value: unknown, label: string): ObjectId {
  const id = getStringRouteParam(value, `${label} ID`);
  if (!ObjectId.isValid(id)) {
    throw new HttpError(400, `Invalid ${label} ID.`);
  }
  return new ObjectId(id);
}
