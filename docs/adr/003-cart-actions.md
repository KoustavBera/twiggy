# 003 · Dedicated cart updates

**Accepted.** The earlier design put optional actions on `add_to_cart`. Use `add_to_cart` for increments and the additive `update_cart` tool for `set_quantity`, `remove`, `swap` and `clear`. Both use the same commerce service and return the shared cart shape. Replay required calls with the extensions registered before claiming judge compatibility.

Validate action-specific inputs. A swap replaces the source dish in one transaction. Validate the resulting cart before committing. Allow removal and clearing even when the removed dish has become unavailable. A restaurant switch requires explicit permission.

Scope optional idempotency keys to the authenticated user and request. Identical retries apply once. Reject reuse with different arguments. Failed operations preserve the revision and successful changes invalidate prior confirmations.

## Gate 2.7 · Add contract and order restrictions

Keep `{"dish_id":"D0001","quantity":1}` valid. Optional `idempotency_key` returns the original successful response for a matching retry, scoped to the authenticated user. A different request with the same key fails. Use `allow_restaurant_switch: true` only after approval to replace the current restaurant's items. Use `allow_budget_overrun: true` only after approval to exceed the saved default budget for that add. Approval never bypasses an explicit order cap.

An optional `constraints` object applies to the active order and follows its cart across authenticated clients. Its inclusive `max_total` (INR) and `max_eta_minutes` can be replaced or explicitly cleared with null. Order allergen exclusions accumulate alongside profile exclusions. The saved profile sets the least restrictive diet the service can accept. Search and browse filters remain scoped to discovery unless the client sends them as explicit order constraints. A cleared or completed cart starts the next order without the previous order's constraints. Clear and successful placement are later gates.

`GET /api/cart`, `POST /api/cart`, `view_cart`, and `add_to_cart` share the commerce service and cart response schema. Genie adds a selected serving directly via MCP and uses the returned cart to update the panel. Opening or refreshing the panel reads the current cart.
