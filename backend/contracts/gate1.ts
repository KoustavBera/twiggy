import { z } from "zod";

const diets = ["veg", "jain", "eggetarian", "nonveg"] as const;
const allergens = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export const evalTokenRequestSchema = z.looseObject({
  diet: z.enum(diets),
  allergens: z.array(z.enum(allergens)),
  city: z.string().trim().min(1),
  budget: z.number().nonnegative().describe("Default budget in INR"),
});

export const evalTokenResponseSchema = z.strictObject({
  token: z.string().min(1),
});

export const viewCartArgumentsSchema = z.strictObject({});

export const emptyCartSchema = z.strictObject({
  restaurant: z.null(),
  items: z.tuple([]),
  total: z.literal(0).describe("Total in INR"),
  eta_minutes: z.null(),
  revision: z.int().nonnegative(),
  warnings: z.tuple([]),
  can_checkout: z.literal(false),
});

export const cartSnapshotSchema = z.strictObject({
  restaurant: z.strictObject({ id: z.string(), name: z.string() }).nullable(),
  items: z.array(
    z.strictObject({
      dish_id: z.string(),
      name: z.string(),
      quantity: z.int().positive().describe("Number of servings"),
      unit_price: z.number().nonnegative().describe("Price per serving in INR"),
    }),
  ),
  total: z.number().nonnegative().describe("Total in INR"),
  eta_minutes: z.int().nonnegative().nullable(),
  revision: z.int().nonnegative(),
  warnings: z.array(z.strictObject({ code: z.string(), message: z.string() })),
  can_checkout: z.boolean(),
});

export const emptyCart = emptyCartSchema.parse({
  restaurant: null,
  items: [],
  total: 0,
  eta_minutes: null,
  revision: 0,
  warnings: [],
  can_checkout: false,
});
