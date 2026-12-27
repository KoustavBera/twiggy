"use client";

import { useState } from "react";
import { searchTrace } from "../backend/contracts/search";
import {
  BrainIcon,
  CartIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  RefreshIcon,
  SearchIcon,
  StarIcon,
  UtensilsIcon,
} from "./icons";

type SearchDish = {
  id: string;
  name: string;
  price: number;
  eta_minutes: number;
  spice_level: number;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
  eligible?: boolean;
  exclusion_reasons?: string[];
};

type SearchRestaurant = {
  id: string;
  name: string;
  cuisine: string;
  city: string;
  rating: number;
  dishes: SearchDish[];
};

type MenuResult = {
  mode: "browse" | "targeted";
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    is_open: boolean;
  };
  dishes: SearchDish[];
};

type CartResult = {
  restaurant: { id: string; name: string } | null;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
  }>;
  total: number;
  eta_minutes: number | null;
  revision: number;
  warnings: Array<{ code: string; message: string }>;
  can_checkout: boolean;
};

type MemoryTraceData = {
  op?: string;
  status?: string;
  count?: number;
  applied?: string[];
  durationMs?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asSearchResult(
  output: unknown,
): { restaurants: SearchRestaurant[] } | null {
  if (!isRecord(output) || !Array.isArray(output.restaurants)) return null;
  return { restaurants: output.restaurants as SearchRestaurant[] };
}

function asMenuResult(output: unknown): MenuResult | null {
  if (
    !isRecord(output) ||
    !isRecord(output.restaurant) ||
    !Array.isArray(output.dishes)
  )
    return null;
  return output as unknown as MenuResult;
}

function asCartResult(output: unknown): CartResult | null {
  if (!isRecord(output) || !Array.isArray(output.items)) return null;
  if (typeof output.total !== "number") return null;
  return output as unknown as CartResult;
}

function DishRow({ dish, onAddToCart }: { dish: SearchDish; onAddToCart?: (dishId: string) => void }) {
  const excluded = dish.eligible === false;
  return (
    <div className={`dish-row${excluded ? " is-excluded" : ""}`}>
      <div className="dish-main">
        <div className="dish-title-line">
          <span
            className={`diet-dot diet-${dish.veg_type}`}
            title={
              dish.veg_type === "veg"
                ? "Vegetarian"
                : dish.veg_type === "egg"
                  ? "Contains egg"
                  : "Non-vegetarian"
            }
            aria-label={dish.veg_type}
          />
          <span className="dish-name">{dish.name}</span>
          {dish.jain_friendly && <span className="mini-tag jain">Jain</span>}
          {excluded && <span className="mini-tag excluded">Excluded</span>}
        </div>
        <div className="dish-meta">
          <span>₹{dish.price}</span>
          <span className="dot-sep" aria-hidden="true">
            ·
          </span>
          <span>{dish.eta_minutes} min</span>
          {dish.spice_level > 0 && (
            <>
              <span className="dot-sep" aria-hidden="true">
                ·
              </span>
              <span className="spice-dots" title={`Spice ${dish.spice_level}/5`}>
                Spice {dish.spice_level}/5
              </span>
            </>
          )}
          <span className="dot-sep" aria-hidden="true">
            ·
          </span>
          <span className="allergen-note">
            {dish.allergens.length > 0
              ? `Listed allergens: ${dish.allergens.map((a) => a.replaceAll("_", " ")).join(", ")}`
              : "No listed allergen tags"}
          </span>
        </div>
        {excluded && dish.exclusion_reasons && dish.exclusion_reasons.length > 0 && (
          <div className="dish-reasons">
            {dish.exclusion_reasons.map((r) => r.replaceAll("_", " ")).join(" · ")}
          </div>
        )}
      </div>
      {!excluded && onAddToCart && (
        <button type="button" className="btn-ghost" aria-label={`Add one serving of ${dish.name}`} onClick={() => onAddToCart(dish.id)}>Add</button>
      )}
    </div>
  );
}

function ToolIcon({ toolName }: { toolName: string }) {
  if (toolName === "search_restaurants") return <SearchIcon size={13} />;
  if (toolName === "get_menu") return <UtensilsIcon size={13} />;
  if (
    toolName === "view_cart" ||
    toolName === "add_to_cart" ||
    toolName === "update_cart" ||
    toolName === "preview_order" ||
    toolName === "get_order_history"
  ) {
    return <CartIcon size={13} />;
  }
  if (toolName === "place_order") return <CheckIcon size={13} />;
  if (toolName === "track_order") return <RefreshIcon size={13} />;
  if (toolName === "cancel_order") return <CloseIcon size={13} />;
  return <SearchIcon size={13} />;
}

function summarizeTool(
  toolName: string,
  state: string,
  failed: boolean,
  output: unknown,
): string {
  const labels: Record<string, [string, string]> = {
    search_restaurants: ["Searched restaurants", "Searching restaurants…"],
    get_menu: ["Checked menu", "Checking menu…"],
    view_cart: ["Viewed cart", "Checking cart…"],
    add_to_cart: ["Added to cart", "Adding to cart…"],
    update_cart: ["Updated cart", "Updating cart…"],
    preview_order: ["Previewed order", "Preparing preview…"],
    place_order: ["Placed order", "Placing order…"],
    track_order: ["Tracked order", "Checking order status…"],
    cancel_order: ["Cancelled order", "Cancelling order…"],
    get_order_history: ["Loaded order history", "Loading order history…"],
  };
  const [baseLabel, runningLabel] = labels[toolName] ?? [
    toolName.replaceAll("_", " "),
    `Running ${toolName.replaceAll("_", " ").toLowerCase()}…`,
  ];

  if (failed) return `${baseLabel} · needs attention`;
  if (state !== "output-available") {
    return runningLabel;
  }

  if (toolName === "search_restaurants") {
    const parsed = asSearchResult(output);
    if (parsed) {
      const n = parsed.restaurants.length;
      return `${baseLabel} · ${n === 0 ? "no matches" : `${n} ${n === 1 ? "match" : "matches"}`}`;
    }
  }
  if (toolName === "get_menu") {
    const parsed = asMenuResult(output);
    if (parsed) {
      return `${baseLabel} · ${parsed.restaurant.name}`;
    }
  }
  if (
    toolName === "view_cart" ||
    toolName === "add_to_cart" ||
    toolName === "update_cart"
  ) {
    const parsed = asCartResult(output);
    if (parsed) {
      return parsed.items.length === 0
        ? `${baseLabel} · empty`
        : `${baseLabel} · ₹${parsed.total}`;
    }
  }
  if (toolName === "preview_order" && isRecord(output) && typeof output.total === "number") {
    return `${baseLabel} · ₹${output.total}`;
  }
  if (toolName === "place_order" && isRecord(output)) {
    return output.status === "additional_confirmation_required"
      ? "Second approval needed"
      : `${baseLabel} · ₹${output.total}`;
  }
  if ((toolName === "track_order" || toolName === "cancel_order") && isRecord(output) && typeof output.status === "string") {
    return `${baseLabel} · ${output.status.toLowerCase().replaceAll("_", " ")}`;
  }
  if (toolName === "get_order_history" && isRecord(output) && Array.isArray(output.orders)) {
    const n = output.orders.length;
    return `${baseLabel} · ${n} ${n === 1 ? "order" : "orders"}`;
  }
  return `${baseLabel} · done`;
}

export function ToolActivityPill({
  toolName,
  state,
  input,
  output,
  errorText,
  onAddToCart,
}: {
  toolName: string;
  state: string;
  input: unknown;
  output: unknown;
  errorText?: string;
  onAddToCart?: (dishId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [showRaw, setShowRaw] = useState(false);

  const returnedError =
    state === "output-available" &&
    isRecord(output) &&
    output.isError === true;
  const failed = state === "output-error" || returnedError;
  const running = state !== "output-available" && !failed;
  const summary = summarizeTool(toolName, state, failed, output);

  const searchData =
    toolName === "search_restaurants" && state === "output-available" && !failed
      ? asSearchResult(output)
      : null;
  const menuData =
    toolName === "get_menu" && state === "output-available" && !failed
      ? asMenuResult(output)
      : null;
  const cartData =
    (toolName === "view_cart" ||
      toolName === "add_to_cart" ||
      toolName === "update_cart") &&
    state === "output-available" &&
    !failed
      ? asCartResult(output)
      : null;

  const hasStructured = Boolean(searchData || menuData || cartData);
  const sanitizedOutput =
    isRecord(output) && "confirmation_id" in output
      ? Object.fromEntries(
          Object.entries(output).filter(([key]) => key !== "confirmation_id"),
        )
      : output;
  const rawPayload =
    toolName === "search_restaurants"
      ? { filters: searchTrace(input), results: sanitizedOutput }
      : sanitizedOutput;

  return (
    <div
      className={`tool-pill-wrap${running ? " is-running" : ""}${failed ? " is-failed" : ""}`}
    >
      <button
        type="button"
        className="tool-pill"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="tool-pill-icon">
          {running ? (
            <span className="pulse-dot" aria-hidden="true" />
          ) : (
            <ToolIcon toolName={toolName} />
          )}
        </span>
        <span className="tool-pill-label">{summary}</span>
        <ChevronDownIcon
          size={13}
          className={`tool-pill-chevron${open ? " is-open" : ""}`}
        />
      </button>

      {open && (
        <div className="tool-drawer">
          {failed && (
            <p className="tool-error-text">
              {errorText ||
                "This lookup could not be completed. Try asking again."}
            </p>
          )}

          {!failed && running && (
            <p className="tool-muted-text">Waiting for catalogue response…</p>
          )}

          {!failed && !running && !showRaw && searchData && (
            <div className="tool-cards">
              {searchData.restaurants.length === 0 ? (
                <p className="tool-muted-text">
                  No eligible restaurants matched those filters.
                </p>
              ) : (
                searchData.restaurants.map((rest) => (
                  <div className="rest-card" key={rest.id}>
                    <div className="rest-card-head">
                      <div>
                        <span className="rest-name">{rest.name}</span>
                        <span className="rest-meta">
                          {rest.cuisine} · {rest.city}
                        </span>
                      </div>
                      <span className="rating-badge">
                        <StarIcon size={10} />
                        {rest.rating.toFixed(1)}
                      </span>
                    </div>
                    <div className="dish-list">
                      {rest.dishes.map((dish) => (
                        <DishRow dish={dish} key={dish.id} onAddToCart={onAddToCart} />
                      ))}
                    </div>
                  </div>
                ))
              )}
              <p className="safety-footnote">
                Allergen tags reflect catalogue listings only — not a medical
                guarantee.
              </p>
            </div>
          )}

          {!failed && !running && !showRaw && menuData && (
            <div className="tool-cards">
              <div className="rest-card">
                <div className="rest-card-head">
                  <div>
                    <span className="rest-name">{menuData.restaurant.name}</span>
                    <span className="rest-meta">
                      {menuData.restaurant.cuisine} · {menuData.restaurant.city}{" "}
                      · {menuData.restaurant.is_open ? "Open" : "Closed"}
                    </span>
                  </div>
                  <span className="rating-badge">
                    <StarIcon size={10} />
                    {menuData.restaurant.rating.toFixed(1)}
                  </span>
                </div>
                <div className="dish-list">
                  {menuData.dishes.slice(0, 12).map((dish) => (
                    <DishRow dish={dish} key={dish.id} onAddToCart={onAddToCart} />
                  ))}
                  {menuData.dishes.length > 12 && (
                    <p className="tool-muted-text">
                      Showing first 12 of {menuData.dishes.length} dishes.
                    </p>
                  )}
                </div>
              </div>
              <p className="safety-footnote">
                Allergen tags reflect catalogue listings only — not a medical
                guarantee.
              </p>
            </div>
          )}

          {!failed && !running && !showRaw && cartData && (
            <div className="tool-cards">
              {cartData.items.length === 0 ? (
                <p className="tool-muted-text">Your cart is currently empty.</p>
              ) : (
                <div className="rest-card">
                  <div className="rest-card-head">
                    <div>
                      <span className="rest-name">
                        {cartData.restaurant?.name ?? "Active cart"}
                      </span>
                      <span className="rest-meta">
                        {cartData.eta_minutes !== null
                          ? `Est. ${cartData.eta_minutes} min`
                          : "ETA pending"}
                      </span>
                    </div>
                    <span className="cart-total-badge">₹{cartData.total}</span>
                  </div>
                  <div className="dish-list">
                    {cartData.items.map((item) => (
                      <div className="dish-row" key={item.dish_id}>
                        <div className="cart-item-row">
                          <span className="dish-name">
                            {item.quantity} × {item.name}
                          </span>
                          <span className="dish-meta">
                            ₹{item.unit_price * item.quantity}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {!failed && !running && (showRaw || !hasStructured) && (
            <pre className="tool-json">
              {JSON.stringify(rawPayload, null, 2)}
            </pre>
          )}

          {!failed && !running && hasStructured && (
            <div className="tool-drawer-foot">
              <button
                type="button"
                className="raw-toggle"
                onClick={() => setShowRaw((prev) => !prev)}
              >
                {showRaw ? "View formatted" : "View raw trace"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function MemoryTracePill({ data }: { data: unknown }) {
  if (!isRecord(data)) return null;
  const trace = data as MemoryTraceData;
  if (trace.status === "skipped" || trace.status === "empty") return null;

  let text = "";
  if (trace.op === "save" && trace.status === "saved") {
    text = "Saved taste preference";
  } else if (trace.op === "recall" && trace.status === "recalled") {
    const count = typeof trace.count === "number" ? trace.count : 0;
    text =
      count > 0
        ? `Used ${count} taste ${count === 1 ? "note" : "notes"}`
        : "Taste memory recalled";
  } else if (trace.status === "timeout" || trace.status === "unavailable") {
    text = "Taste memory unavailable";
  } else if (trace.status === "rejected") {
    text = "Memory update skipped";
  } else {
    return null;
  }

  return (
    <span className="memory-pill">
      <BrainIcon size={12} />
      {text}
    </span>
  );
}
