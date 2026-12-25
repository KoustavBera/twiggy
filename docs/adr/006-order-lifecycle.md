# 006 · Placement, tracking and cancellation

**Accepted.** Use the [two-stage approval policy](005-checkout-confirmation.md). In the final PostgreSQL transaction, lock and revalidate the preview and cart, consume the confirmation, create one order and clear the purchased cart. Roll back together on failure. Never clear a cart while awaiting further approval.

Persist placement and expected delivery timestamps. Compute status on demand with the server clock. Default stage starts are PLACED at 0%, ACCEPTED at 5%, PREPARING at 15%, OUT_FOR_DELIVERY at 70% and DELIVERED at 100%. Bound progress to 0–100% and remaining time to zero or more. Use the normal prep-plus-travel estimate unless server-configured demo mode is enabled. Label accelerated delivery and show remaining seconds during the 60–90 second demo. Keep the original ETA estimate available. Existing orders retain their timeline across configuration changes. No background worker is needed.

Genie confirms cancellation conversationally. External clients manage their own user prompt. The server checks ownership and recomputes status inside the cancellation transaction. Reject from PREPARING onward. A persisted CANCELLED state overrides the clock and repeated cancellation returns that state.

Return structured recovery guidance. Expired or changed previews need a fresh preview. Additional approval requires a new prompt. Reject reused IDs without duplicating an order. Direct an authorized owner to the existing order where possible. Treat missing and foreign orders identically. A closed cancellation window returns the owner's current status.
