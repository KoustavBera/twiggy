# 002 · Adaptive menu retrieval

**Accepted — Option C.** Keep restaurant ID as the only required input. The brief names `get_menu` and the dataset guide gives R001 as an example. Full-menu visibility and exact response fields require compatibility testing.

- **Browse.** Default to all dishes with original IDs, explicit eligibility flags and concise reasons for exclusions, where the contract permits. A closed restaurant has no orderable dishes.
- **Recommend.** Return only eligible matches for targeted requests. Discover substitutes inside `get_menu` at the selected restaurant. Preserve hard constraints and let the user select a replacement before changing the cart.
- **Retrieve.** In Gate 2, targeted menus share the [SQL and conditional hybrid search modes](001-conditional-hybrid-retrieval.md) within the chosen restaurant. Bare menu browsing skips embeddings. In Gate 4, evaluate same-restaurant substitutions. For reference-dish similarity, reuse its stored vector and fall back to attributes if missing. Start without Redis.
- **Enforce.** Menu visibility grants no permission to order. Recheck diet, allergens and availability on the server for all cart mutations and checkout.

Test weaker models with mixed-eligibility menus. Count unsafe recommendations even when the cart blocks the action. If models mishandle flags, prefer eligible-only defaults wherever compatible and preserve explicit full-menu access. If the contract requires a complete default, direct recommendation calls to targeted mode and retest.

## Gate 2.5 MCP contract

Call `get_menu` with `{"restaurant_id":"R001"}` to browse. The response identifies the restaurant and its opening status, then lists every dish in original ID order. Each dish includes price, ETA, spice, diet, listed allergen tags, `eligible`, and `exclusion_reasons`. Saved budget remains a checkout preference. Browse uses the same city, opening, diet and allergen predicates as search to report exclusions without removing rows. Restaurant descriptions stay outside both retrieval and tool output.

Adding a query or structured search filters selects targeted mode. The shared search service applies the restaurant ID in SQL before ranking and returns up to three eligible matches in the same dish shape. Unsupported or unavailable matches return an empty list. A validly shaped ID missing from the catalogue returns a restaurant-not-found tool error. Cart mutation will recheck the selected dish when Gate 2.7 adds `add_to_cart`.

Run `npm run check:menu` for the direct MCP checks against seeded Twiggy Supabase with the active Gemini index and configured key.
