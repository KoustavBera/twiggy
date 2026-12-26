import { and, eq, gt, isNull, lte } from "drizzle-orm";
import { orderPreviews } from "../db/schema";

export function activePreviewsAt(userId: string, now: Date) {
  return and(
    eq(orderPreviews.userId, userId),
    lte(orderPreviews.issuedAt, now),
    gt(orderPreviews.expiresAt, now),
    isNull(orderPreviews.consumedAt),
    isNull(orderPreviews.revokedAt),
  );
}
