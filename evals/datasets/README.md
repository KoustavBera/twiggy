# Evaluation Datasets

Store derived and supplemental evaluation cases here (keep `../../data/` untouched as the immutable v1 source).

Add each fixture with the first tool or conversation that exercises it during Gates 1–4:
- Reachable high-value order boundary cases (`₹2,000` vs. `₹2,001`)
- Reachable prompt-injection restaurant description cases
- Expired, stale, reused, and cross-user confirmation ID cases
- Concurrent `place_order` retry fixtures
- Scripted multi-turn follow-ups (contextual edit, edit after preview, approval, decline, cancel before/after `PREPARING`)
