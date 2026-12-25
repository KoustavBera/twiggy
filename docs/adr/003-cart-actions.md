# 003 · Optional actions on add_to_cart

**Accepted.** Preserve the eight-tool interface and let Genie and external clients use the same [cart actions](../idea.md#accepted-cart-design--add_to_cart). Validate the default call and each action through a real client before claiming judge compatibility.

Validate action-specific inputs. A swap replaces the source dish in one transaction. Validate the resulting cart before committing. Allow removal and clearing even when the removed dish has become unavailable. A restaurant switch requires explicit permission.

Scope optional idempotency keys to the authenticated user and request. Identical retries apply once. Reject reuse with different arguments. Failed operations preserve the revision and successful changes invalidate prior confirmations.
