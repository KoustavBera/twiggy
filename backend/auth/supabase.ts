import { createClient } from "@supabase/supabase-js";
import { parseGate1BackendEnv, parseSupabasePublicEnv } from "../config/env";

const options = {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
    detectSessionInUrl: false,
  },
};

export function supabaseAuth() {
  const env = parseSupabasePublicEnv(process.env);
  return createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    options,
  ).auth;
}

export function supabaseAdmin() {
  const env = parseGate1BackendEnv(process.env);
  return createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SECRET_KEY,
    options,
  ).auth.admin;
}
