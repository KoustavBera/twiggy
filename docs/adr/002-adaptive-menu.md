# 002 · Adaptive menu retrieval

**Accepted — Option C.** Keep restaurant ID as the only required input. The brief names `get_menu` and the dataset guide gives R001 as an example. Full-menu visibility and exact response fields require compatibility testing.

- **Browse.** Default to all dishes with original IDs, explicit eligibility flags and concise reasons for exclusions, where the contract permits. A closed restaurant has no orderable dishes.
- **Recommend.** Return only eligible matches for targeted requests. Discover substitutes inside `get_menu` at the selected restaurant. Preserve hard constraints and let the user select a replacement before changing the cart.
- **Retrieve.** In Gate 2, targeted menus share the [SQL and conditional hybrid search modes](001-conditional-hybrid-retrieval.md) within the chosen restaurant. Bare menu browsing skips embeddings. In Gate 4, evaluate same-restaurant substitutions. For reference-dish similarity, reuse its stored vector and fall back to attributes if missing. Start without Redis.
- **Enforce.** Menu visibility grants no permission to order. Recheck diet, allergens and availability on the server for all cart mutations and checkout.

Test weaker models with mixed-eligibility menus. Count unsafe recommendations even when the cart blocks the action. If models mishandle flags, prefer eligible-only defaults wherever compatible and preserve explicit full-menu access. If the contract requires a complete default, direct recommendation calls to targeted mode and retest.
