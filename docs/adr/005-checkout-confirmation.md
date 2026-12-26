# 005 · Checkout confirmation

**Accepted — Option B.** Use the existing checkout tools for both approval stages. PostgreSQL stores one-time UUIDs so the server can revoke them and enforce the stage across clients. Bind both stages to the same owner, revision, total and original deadline (five minutes by default). Editing the cart or reaching expiry requires a fresh preview.

For totals above ₹2,000, atomically consume the first ID and issue a different second ID. Return `additional_confirmation_required` without creating an order. Reject replay of the first ID. For the final call at either threshold, recheck the cart, consume the applicable ID and create the order in one transaction.

Genie requests separate explicit approvals. The server verifies the sequence, while human consent in external assistants depends on client behavior. An independent approval page could provide stronger evidence at the cost of an extra workflow. See the [release tests](../roadmap.md).


Gate 2.8 issues the first-stage preview in the same transaction as the locked cart recheck. `PREVIEW_TTL_SECONDS` defaults to 300. A confirmation is expired at the stored deadline, including the exact instant of expiry. A committed cart edit revokes active confirmations in its own cart transaction. An idempotent retry that leaves the cart unchanged preserves them. MCP returns the UUID in structured data. The cart panel keeps only the display fields and renders no confirmation ID.
