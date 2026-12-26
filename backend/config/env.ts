import { z } from "zod";

const supabasePublicEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url({ protocol: /^https?$/ }),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().trim().min(1),
});

const backendEnvSchema = supabasePublicEnvSchema.extend({
  SUPABASE_SECRET_KEY: z.string().trim().min(1),
  DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/ }),
});

export function parseSupabasePublicEnv(
  source: Record<string, string | undefined>,
) {
  const result = supabasePublicEnvSchema.safeParse(source);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join("."));
    throw new Error(`Invalid Supabase settings: ${fields.join(", ")}`);
  }
  return result.data;
}

// Call from server code when initializing Supabase and PostgreSQL clients.
export function parseGate1BackendEnv(
  source: Record<string, string | undefined>,
) {
  const result = backendEnvSchema.safeParse(source);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join("."));
    throw new Error(`Invalid Gate 1 settings: ${fields.join(", ")}`);
  }
  return result.data;
}
