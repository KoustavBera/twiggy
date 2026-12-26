# Evaluation Datasets

Store derived and supplemental evaluation cases here (keep `../../data/` untouched as the immutable v1 source).

Add each fixture with the first tool or conversation that exercises it during Gates 1–4:
- Reachable high-value order boundary cases (`₹2,000` vs. `₹2,001`)
- Reachable prompt-injection restaurant description cases
- Expired, stale, reused, and cross-user confirmation ID cases
- Concurrent `place_order` retry fixtures
- Scripted multi-turn follow-ups (contextual edit, edit after preview, approval, decline, cancel before/after `PREPARING`)

`recommendations.json` contains independent conversations of [user text, expected filter subset] pairs. A null expectation requires zero tool calls. Only user text and actual prior replies go to the model. The [live check](../../README.md#multi-turn-recommendation-check-before-gate-27) checks every returned dish against the expected filters and requires at least one dish, restaurant and price in the reply to match the current tool result. It does not grade every claim in the prose.
