# 006 · Placement, tracking and cancellation

**Accepted.** Use the [two-stage approval policy](005-checkout-confirmation.md). In the final PostgreSQL transaction, lock and revalidate the preview and cart, consume the confirmation, create one order and clear the purchased cart. Roll back together on failure. Never clear a cart while awaiting further approval.

Persist placement and expected delivery timestamps. Compute status on demand with the server clock. Default stage starts are PLACED at 0%, ACCEPTED at 5%, PREPARING at 15%, OUT_FOR_DELIVERY at 70% and DELIVERED at 100%. Bound progress to 0–100% and remaining time to zero or more. Use the normal prep-plus-travel estimate unless server-configured demo mode is enabled. Label accelerated delivery and show remaining seconds during the 60–90 second demo. Keep the original ETA estimate available. Existing orders retain their timeline across configuration changes. No background worker is needed.

Genie confirms cancellation conversationally. External clients manage their own user prompt. The server checks ownership and recomputes status inside the cancellation transaction. Reject from PREPARING onward. A persisted CANCELLED state overrides the clock and repeated cancellation returns that state.

Return structured recovery guidance. Expired or changed previews need a fresh preview. Additional approval requires a new prompt. Reject reused IDs without duplicating an order. Direct an authorized owner to the existing order where possible. Treat missing and foreign orders identically. A closed cancellation window returns the owner's current status.

`track_order` and `cancel_order` accept `{ "order_id": "<uuid>" }`. Both return status, progress, remaining seconds, the original ETA in minutes, the expected delivery timestamp, and cancellation eligibility. A late cancellation returns `cancellation_closed` with the latest status. Missing and foreign IDs both return `order_not_found`.

The server stores the schedule and whether it is accelerated when the order is placed. Set `ORDER_SIMULATION_MODE=demo` and `DEMO_DELIVERY_SECONDS` to an integer from 60 through 90 to accelerate new orders. Normal mode uses the original ETA. A successful cancellation stores a timestamp under the order lock and reports zero remaining seconds.

`get_order_history` lists the authenticated owner's orders by placement time descending, breaking ties by descending order ID. The optional `limit` is an integer from 1 to 50 and defaults to 10. Each summary contains the order ID, placement time, restaurant, items, total in INR, and current status. The response omits the delivery destination and confirmation ID.
