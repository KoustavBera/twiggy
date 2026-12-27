# 007 · Separate eligibility, requested dish attributes and ranking

Implemented locally before Gate 2.7. Conversation verification remains open.

The original search could cap heat but only rank toward a desired minimum. A nonveg profile allows vegetarian food as well. Matching every word against names also loses dishes when the user describes a property. An empty keyword result alone cannot establish that a budget is too low.

## Contract

Both `search_restaurants` and targeted `get_menu` accept four additional optional fields. Existing output shapes and bare menu browsing are unchanged.

| Field | Meaning |
| --- | --- |
| `min_spice` | Inclusive integer lower bound from 0 to 5, combined with `max_spice` in SQL. |
| `dish_type` | Exact `veg`, `egg` or `nonveg` catalogue value, intersected with SQL profile and request eligibility. |
| `sort_by` | Prefer lower `price` or shorter `eta` before normal ranking and stable ties. Results remain grouped by restaurant. |
| `preference` | Optional unverified sensory description. In hybrid mode use the existing embedding path without requiring a recognized adjective. SQL mode and fallback rank eligible literal matches without verifying this preference. |

Keep required name words in `query`. A description alone needs no name. With both fields, only literal matches may enter vector ranking. Existing query-only clients retain [ADR 001](001-conditional-hybrid-retrieval.md) routing. No parallel retrieval redesign or reindexing is included here.

## Verification boundary

The v2 baseline asked Genie to reconstruct constraints from text. Its four-step loop could answer before calling a tool. It ended tool selection after a successful search in that turn. [ADR 008](008-genie-orchestration.md) moves Genie to an explicit read graph. The live gate remains tracked in the [roadmap](../roadmap.md).

Before Gate 2.7, require fresh evidence for each recommendation, including changes to one constraint. Preserve zero commerce calls for clarification and acknowledgment. The target for a normal refinement is one catalogue request and one answer in the same user turn. Keep this separate from persistent cart constraints and checkout consent.

## Gate 4 Phase 2 amendment · 27 December 2026

Search and targeted menu outputs can include optional `required_changes` on empty results. This contains only hypothetical `max_total` in INR per serving and/or `max_eta_minutes` from one matching row. The original result list remains empty. A separate diagnostic read checks the same city, open status, diet, allergens, venue, attributes and literal terms without the two adjustable caps. It never supplies dishes to ranking, display or checkout. Prefer fewer changes, then lower budget and shorter ETA. Never combine minima from different dishes. Skip this diagnosis for reference substitutions and ambiguous legacy semantic terms. Absent evidence, ask about another dish.

Genie lists actual per-serving price, ETA, heat, dish type and catalogue tags for each displayed eligible choice. Empty tags carry no medical assurance. A hypothetical change never modifies search state or the cart. Require a user refinement and a new search.

## Schema hardening amendment · 27 December 2026

- Added optional `restaurant_name` on `search_restaurants` so dish keywords (`query`) and venue names are filtered separately in SQL. When `restaurant_name` is set, `query` terms match strictly against `dish_name` (and `requiredChanges()` follows the same rule). Legacy combined `query` callers retain cross-field matching.
- Enforced spice-range consistency (`min_spice <= max_spice`, `min_spice <= preferred_spice <= max_spice`) on both `searchArgumentsSchema` and `menuArgumentsSchema`, and omitted venue-level fields (`cuisine`, `min_rating`, `restaurant_name`) from `menuArgumentsSchema`.
- Added optional `restaurant_id` on `dishMatchSchema`, optional `total_matches` / `has_more` on `searchResultsSchema.restaurants[*]`, and optional `eta_minutes` / `cancelled_at` on `orderHistorySchema.orders[*]`.
- Hardened `evalTokenRequestSchema` and `evalOrderingProfileSchema` to `strictObject` with duplicate-allergen rejection and case-insensitive city validation against the 6 supported catalogue cities.
- Kept `max_total` on `/mcp` for backwards compatibility and sharpened tool descriptions to distinguish per-serving dish price (`search_restaurants`/`get_menu`) from entire cart total (`add_to_cart.constraints`).
