import { eq } from "drizzle-orm";
import { cartSnapshotSchema, emptyCart } from "../contracts/gate1";
import { openDatabase } from "../db/client";
import { carts } from "../db/schema";

export async function readCart(userId: string) {
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    const [row] = await db
      .select({ snapshot: carts.snapshot })
      .from(carts)
      .where(eq(carts.userId, userId));
    const cart = cartSnapshotSchema.parse(row?.snapshot ?? emptyCart);
    // Live checkout validation is introduced with catalogue and cart writes.
    return { ...cart, can_checkout: false };
  } finally {
    await close();
  }
}
