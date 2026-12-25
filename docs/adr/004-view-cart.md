# 004 · Read-only cart synchronization

**Accepted.** Use a single cart schema for authenticated reads and successful mutations. A mutation already returns the updated cart, so a routine follow-up read adds latency and tokens. Refresh when the current state is uncertain or the user asks.

The revision identifies the cart snapshot. Availability and profile restrictions can change independently, so recompute warnings and checkout readiness on reads even when the revision matches. Preserve the stored cart. Preview and placement perform their own checks. This tool needs no model, embeddings or recommendation calls.
