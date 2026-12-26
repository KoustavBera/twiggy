import { randomBytes, randomUUID } from "node:crypto";
import { emptyCart, evalTokenResponseSchema } from "../contracts/gate1";
import { openDatabase } from "../db/client";
import { carts, profiles } from "../db/schema";
import type { OrderingProfile } from "../contracts/profile";
import { supabaseAdmin, supabaseAuth } from "./supabase";

export async function issueEvalToken(profile: OrderingProfile) {
  const admin = supabaseAdmin();
  const auth = supabaseAuth();
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    const email = `eval-${randomUUID()}@example.com`;
    const password = randomBytes(32).toString("base64url");
    const { data, error } = await admin.createUser({
      email,
      password,
      email_confirm: true,
      app_metadata: { twiggy_eval: true },
    });
    if (error || !data.user) throw new Error("Eval user creation failed");
    const userId = data.user.id;

    try {
      await db.transaction(async (tx) => {
        await tx.insert(profiles).values({ userId, preferences: profile });
        await tx.insert(carts).values({ userId, snapshot: emptyCart });
      });
      const { data: login, error: loginError } = await auth.signInWithPassword({
        email,
        password,
      });
      if (loginError || !login.session || login.user?.id !== userId) {
        throw new Error("Eval user authentication failed");
      }
      return evalTokenResponseSchema.parse({
        token: login.session.access_token,
      });
    } catch (error) {
      // The profile foreign key also removes the row if provisioning fails.
      const result = await admin.deleteUser(userId).catch(() => null);
      if (!result || result.error)
        console.error("Eval user provisioning cleanup failed");
      throw error;
    }
  } finally {
    await close();
  }
}
