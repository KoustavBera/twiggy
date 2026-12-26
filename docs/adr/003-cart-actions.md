# 003 · Dedicated cart updates

**Accepted.** The earlier design put optional actions on `add_to_cart`. Use `add_to_cart` for increments and the additive `update_cart` tool for `set_quantity`, `remove`, `swap` and `clear`. Both use the same commerce service and return the shared cart shape. Replay required calls with the extensions registered before claiming judge compatibility.

Validate action-specific inputs. A swap replaces the source dish in one transaction. Validate the resulting cart before committing. Allow removal and clearing even when the removed dish has become unavailable. A restaurant switch requires explicit permission.

Scope optional idempotency keys to the authenticated user and request. Identical retries apply once. Reject reuse with different arguments. Failed operations preserve the revision and successful changes invalidate prior confirmations.

## Gate 2.7 · Add contract and order restrictions

Keep `{"dish_id":"D0001","quantity":1}` valid. Optional `idempotency_key` returns the original successful response for a matching retry, scoped to the authenticated user. A different request with the same key fails. Use `allow_restaurant_switch: true` only after approval to replace the current restaurant's items. Use `allow_budget_overrun: true` only after approval to exceed the saved default budget for that add. Approval never bypasses an explicit order cap.

An optional `constraints` object applies to the active order and follows its cart across authenticated clients. Its inclusive `max_total` (INR) and `max_eta_minutes` can be replaced or explicitly cleared with null. Order allergen exclusions accumulate alongside profile exclusions. The saved profile sets the least restrictive diet the service can accept. Search and browse filters remain scoped to discovery unless the client sends them as explicit order constraints. A cleared or completed cart starts the next order without the previous order's constraints. Clear and successful placement are later gates.

`GET /api/cart`, `POST /api/cart`, `view_cart`, and `add_to_cart` share the commerce service and cart response schema. Genie adds a selected serving directly via MCP and uses the returned cart to update the panel. Opening or refreshing the panel reads the current cart.

## Gate 3.1 · Edit contract

- `{"action":"set_quantity","dish_id":"D0001","quantity":2}` sets an existing line to two servings. Use `remove` for zero.
- `{"action":"remove","dish_id":"D0001"}` removes the whole line. Remaining items are independently rechecked. Removing an unavailable item can leave other warnings and checkout stays blocked while they remain.
- `{"action":"swap","dish_id":"D0001","replacement_dish_id":"D0009"}` transfers the source quantity. If the replacement is already in the cart, the quantities merge. A cross-restaurant swap requires explicit approval and is allowed only when the source is the sole cart line. It cannot discard other lines.
- `{"action":"clear"}` empties the cart. Clearing or removing the last line also clears order restrictions and budget approval.

Edits return the existing cart snapshot schema. They preserve order restrictions while the cart has items. A successful edit advances the revision and revokes active previews in the same transaction. Optional idempotency keys are shared across cart mutations for the same owner. A matching replay returns its original response and a different request using the same key fails.

Blocked quantity changes and swaps can return up to three alternatives in `_meta["twiggy/cart_error"].alternatives`. Each alternative contains an `edit` the client can submit, the resulting total in INR, and ETA in minutes. Suggestions use the current restaurant and the whole proposed cart, including saved restrictions and explicit order caps. A blocked quantity increase can suggest keeping the current quantity when it still passes checkout checks. Suggestions require no new switch or budget permission. Review the suggestion with the user before submitting it.
