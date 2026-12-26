# 003 · Dedicated cart updates

**Accepted.** The earlier design put optional actions on `add_to_cart`. Use `add_to_cart` for increments and the additive `update_cart` tool for `set_quantity`, `remove`, `swap` and `clear`. Both use the same commerce service and return the shared cart shape. Replay required calls with the extensions registered before claiming judge compatibility.

Validate action-specific inputs. A swap replaces the source dish in one transaction. Validate the resulting cart before committing. Allow removal and clearing even when the removed dish has become unavailable. A restaurant switch requires explicit permission.

Scope optional idempotency keys to the authenticated user and request. Identical retries apply once. Reject reuse with different arguments. Failed operations preserve the revision and successful changes invalidate prior confirmations.
