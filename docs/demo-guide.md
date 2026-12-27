# Twiggy Genie — Demo & Walkthrough Guide

Concise manual acceptance checklist, MCP Inspector rehearsal, and walkthrough notes for [https://twiggy-iota-nine.vercel.app](https://twiggy-iota-nine.vercel.app).

> Leave every check **Open** until actually observed on the target build. Record device, date, commit, and sanitized results before updating [docs/checklist.md](checklist.md).

## 1. Setup before running the walkthrough

1. Confirm `https://twiggy-iota-nine.vercel.app/api/health` returns HTTP `200` with `{"status":"ok"}`.
2. Create or sign in with a fresh **Bengaluru vegetarian** account excluding **`peanut`**, with a **₹3,000** default budget (so you can test the `> ₹2,000` high-value flow without hitting a saved-budget prompt first).
3. Repeat the core flow once on **desktop** and once on **mobile** (narrow viewport). Use a new chat whenever specified.
4. Never paste bearer tokens, `.env` values, or raw confirmation UUIDs into screenshots, logs, or shared notes.

## 2. Desktop & mobile manual acceptance checklist

| # | User action | Expected result | Status |
| --- | --- | --- | --- |
| 1 | In a fresh chat say: `Make it two.` | One focused clarifying question. Cart stays empty. Zero mutating tool calls. | Open |
| 2 | `Show me Mysore Masala Dosa from Chaat Hub 1.` | Streamed answer, expandable tool activity, and eligible facts. Displayed dish name, price, and ETA match the tool trace. | Open |
| 3 | `Add the ₹343 Mysore Masala Dosa.` Then `Make it two.` | Confirms the selected item first (1 × ₹343), then updates quantity to 2 servings totaling **₹686** at the fixture price (no unnecessary clarification). | Open |
| 4 | `Swap it for something less spicy.` | Returns strictly milder options from the same restaurant (`Chaat Hub 1`). Original line stays unchanged until explicit selection. | Open |
| 5 | `Preview my order.` Then `No, don't place it.` | Shows visible preview (items, restaurant, address summary, ETA, total, **no confirmation UUID**). Zero orders created. Later approval requires a fresh valid preview. | Open |
| 6 | Preview again, edit quantity in another tab, then approve the old preview. | Stale approval fails cleanly without placing an order. Requesting a fresh preview shows the revised total. | Open |
| 7 | Set the ₹343 item to 7 servings (**₹2,401**). Preview, approve once, then approve again. | Preview flags high-value checkout. First approval asks for a **second explicit decision** (zero orders yet). Second approval creates **one** receipt and clears the cart. Verify keyboard access with **Tab** and **Enter**. | Open |
| 8 | Track the receipt, then cancel before `PREPARING`. | Tracking matches the placed order (`PLACED` / `ACCEPTED` before 15% cutoff). Cancellation persists after page refresh. | Open |
| 9 | Stop a request mid-turn and reopen the chat. | Reconcile authoritative cart/order state before retrying. No invented success. Check mobile layout, keyboard focus, and confirmation-ID/secret redaction in traces and logs. | Open |

## 3. MCP Inspector CLI rehearsal (model-free)

1. Mint a fresh isolated test token (keep the response private; never paste it into logs or chat):

```sh
curl --fail-with-body --silent --show-error \
  --header 'Content-Type: application/json' \
  --data '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":3000}' \
  https://twiggy-iota-nine.vercel.app/api/eval/token
```

2. Save a temporary config file **outside** the repository with `chmod 600`:

```json
{
  "mcpServers": {
    "twiggy": {
      "type": "http",
      "url": "https://twiggy-iota-nine.vercel.app/mcp",
      "headers": { "Authorization": "Bearer <eval-token>" }
    }
  }
}
```

3. Run the following checks with `npx --yes @modelcontextprotocol/inspector@2.20.0 --cli --config /tmp/twiggy-mcp.json --server twiggy --protocol-era legacy --stored-auth-only ...`:
   - `--method tools/list` → expect **10 tools** (8 required + `update_cart`, `get_order_history`).
   - `--method tools/call --tool-name view_cart` → expect empty cart, total `₹0`, revision `0`, `can_checkout: false`.
   - Call `search_restaurants`, `get_menu` (verify `R023` description is absent), `add_to_cart`, `preview_order`, and explicit `place_order`.
   - For high-value (`> ₹2,000`), verify stage-1 `place_order` returns `additional_confirmation_required` with a distinct second UUID and zero orders, then stage-2 places once, and replaying stage-1 fails (`isError: true`).
   - Call `track_order` and `cancel_order` while eligible (before `PREPARING`).
   - Mint a **second** fresh user token and verify `track_order` / `cancel_order` against the first user's `order_id` both return `order_not_found`.
   - Repeat `--method tools/list` with `Bearer invalid-credential` → expect exit failure (`auth_required`).
4. Remove the temporary config file (`rm -f /tmp/twiggy-mcp.json`).

## 4. Walkthrough talking points

### Why the confirmation ID lives in code

Prompts cannot guarantee safety against hallucinations, retries, or prompt injection. Every `preview_order` persists a single-use PostgreSQL UUID bound to `(user_id, cart_revision, total, stage, expires_at)` with a 300-second TTL. Any cart mutation increments `cart_revision` and revokes active previews inside the same Drizzle transaction. `place_order` atomically locks, revalidates live catalogue prices/closure/destination, consumes the UUID, creates **at most one** order, and clears the cart. Strictly above `₹2,000`, stage 1 atomically exchanges its UUID for a distinct stage-2 UUID without creating an order. Confirmation IDs are omitted from model prompts and UI traces.

*Honest boundary:* External MCP clients can technically automate both calls in sequence, so the server enforces the two-stage token exchange while each client is responsible for collecting human consent.

### How Genie decides to ask vs. act

Genie uses a compiled LangGraph.js graph ([ADR 008](adr/008-genie-orchestration.md)) with one structured model decision per turn (`prompts/genie-v5.ts`) and TypeScript-enforced branching:
- **Ask (0 mutating calls):** Ambiguous requests without context (`"make it two"` in a fresh chat, `"something nice"`), missing/ambiguous substitute sources, and any approval gate (`order_preview`, `cancel_order`, `restaurant_switch`, `budget_overrun`, high-value stage 2).
- **Act via MCP:** Explicit discovery/refinements (always fresh MCP reads—never answering from stale assistant prose), cart reads/edits with clear context, and `confirm_pending` only after an explicit subsequent user yes.
- **Safety rules in code:** Heat phrases and soft preferences are validated against actual user text before forwarding to MCP; hard constraints are always enforced in SQL.

### One measured regression, cause, fix, and replay

- **Regression (contextual quantity update):** On live production browser testing (27 December 2026), saying **`"Make it two"`** immediately after `add_to_cart` (`1 × Peanut Chikki (Special)`, `₹124`) triggered an unnecessary clarifying question instead of updating the cart to `₹248`.
- **Cause:** The standalone ambiguity instruction in `prompts/genie-v5.ts` did not clearly distinguish a fresh/empty context from an active cart context (`topic === "cart"`).
- **Fix:** Tightened the `topic === "cart"` routing rule in `prompts/genie-v5.ts` to route `"make it two"` with an active cart to `update_cart(set_quantity: 2)` while keeping standalone `"make it two"` mapped to a single clarifying question.
- **Replay (verified live on Vercel Production, 27 December 2026):**
  - Fresh chat `"Make it two"` → one focused question, cart unchanged (offline regression in `tests/genie-ordering.test.ts`).
  - Immediately after `add_to_cart` (`₹124`) → `"Make it two"` executed `Viewed cart · ₹124` → `Updated cart · ₹248` with no extra clarifying question.

*(A companion historical regression: before migrating to LangGraph.js, the Gate 2.6a live replay executed fresh MCP reads on only 1/6 refinements. Moving to explicit graph transitions and checkpointed search state raised that replay to 10/10 turns in Phase 2 — see [ADR 008](adr/008-genie-orchestration.md).)*

## 5. Evaluation references

- **Separate E2E & retrieval metrics:** [README evaluation section](../README.md#evaluation-results) — supplied first-turn M6 baseline (`23/25`, `0` safety violations), pending supplemental suite (`S01`–`S05`, **21 turns**), Gate 4.7 held-out retrieval (`19/49 → 40/49`, semantic top-3 `+61.76 pp`, p95 latency `+87.18%` task / `+92.25%` tool — open target), and Gate 2.10 baseline (`9/9` per mode).
- **Detailed handoff notes:** [Gate 4.7 retrieval](gate-4-7-retrieval.md) · [Gate 4.2g mixed-menu comparison](gate-4-agent-d.md) (external `qwen/qwen3.8-27b` attempted `add_to_cart` on closed `R013` in `MM05`, reinforcing ADR 002) · [Agent B E2E integrity](gate-5-agent-b.md) · [Agent E runner CLI](gate-5-agent-e.md).
