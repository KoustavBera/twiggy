"use client";

import { useEffect, useRef, useState } from "react";
import type {
  AddToCartArguments,
  CartSnapshot,
} from "../backend/contracts/cart";
import { cartSnapshotSchema } from "../backend/contracts/gate1";

class CartRequestError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

async function callCart(
  token: string,
  name: "view_cart" | "add_to_cart",
  args: AddToCartArguments | Record<string, never>,
) {
  const response = await fetch("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok)
    throw new CartRequestError("Could not reach your cart. Try again.");
  const { result } = await response.json();
  if (result?.isError) {
    const details = result._meta?.["twiggy/cart_error"];
    throw new CartRequestError(
      typeof details?.message === "string"
        ? details.message
        : "Could not update your cart.",
      typeof details?.code === "string" ? details.code : undefined,
    );
  }
  return cartSnapshotSchema.parse(result?.structuredContent);
}

export function useCartPanel(token: string | null) {
  const [cart, setCart] = useState<CartSnapshot>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [followUp, setFollowUp] = useState<{
    label: string;
    args: AddToCartArguments;
  }>();
  const pending = useRef<symbol | null>(null);

  function reset() {
    pending.current = null;
    setCart(undefined);
    setOpen(false);
    setBusy(false);
    setNotice("");
    setFollowUp(undefined);
  }

  async function run(args?: AddToCartArguments) {
    if (!token || pending.current) return;
    const operation = Symbol();
    pending.current = operation;
    setOpen(true);
    setBusy(true);
    setNotice("");
    setFollowUp(undefined);
    try {
      const result = await callCart(
        token,
        args ? "add_to_cart" : "view_cart",
        args ?? {},
      );
      if (pending.current === operation) setCart(result);
    } catch (error) {
      if (pending.current !== operation) return;
      if (error instanceof CartRequestError) {
        setNotice(error.message);
        if (args && error.code === "restaurant_switch_required") {
          setFollowUp({
            label: "Replace cart",
            args: { ...args, allow_restaurant_switch: true },
          });
        } else if (args && error.code === "budget_approval_required") {
          setFollowUp({
            label: "Approve higher total",
            args: { ...args, allow_budget_overrun: true },
          });
        } else if (args && !error.code) {
          setFollowUp({ label: "Retry add", args });
        }
      } else {
        setNotice("Could not confirm the cart result.");
        if (args) setFollowUp({ label: "Retry add", args });
      }
    } finally {
      if (pending.current === operation) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return {
    cart,
    open,
    busy,
    notice,
    reset,
    followUp,
    close: () => setOpen(false),
    refresh: () => void run(),
    add: (dishId: string) =>
      void run({
        dish_id: dishId,
        quantity: 1,
        idempotency_key: crypto.randomUUID(),
      }),
    confirm: () => {
      if (followUp) void run(followUp.args);
    },
  };
}

export function CartPanel({
  panel,
}: {
  panel: ReturnType<typeof useCartPanel>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (panel.open && node && !node.open) node.showModal();
    if (!panel.open && node?.open) node.close();
  }, [panel.open]);

  const { cart } = panel;
  return (
    <dialog
      ref={dialog}
      className="cart-panel"
      aria-labelledby="cart-heading"
      onClose={panel.close}
    >
      <div className="cart-panel-head">
        <h2 id="cart-heading">Your cart</h2>
        <button className="btn-ghost" onClick={panel.close}>
          Close
        </button>
      </div>
      <div aria-live="polite" aria-busy={panel.busy}>
        {panel.busy && <p>Updating cart…</p>}
        {panel.notice && <p role="alert">{panel.notice}</p>}
        {cart &&
          (cart.items.length ? (
            <>
              <h3>{cart.restaurant?.name}</h3>
              <ul className="cart-items">
                {cart.items.map((item) => (
                  <li key={item.dish_id}>
                    <span>
                      {item.quantity} × {item.name}
                    </span>
                    <span>₹{item.unit_price} each</span>
                  </li>
                ))}
              </ul>
              <p>
                <strong>
                  {cart.warnings.some(
                    (warning) => warning.code === "dish_unavailable",
                  )
                    ? "Last quoted total"
                    : "Total"}{" "}
                  ₹{cart.total}
                </strong>
                {cart.eta_minutes !== null && ` · ${cart.eta_minutes} min`}
              </p>
              {cart.warnings.map((warning) => (
                <p key={warning.code} role="status">
                  {warning.message}
                </p>
              ))}
            </>
          ) : (
            <p>Your cart is empty.</p>
          ))}
      </div>
      <div className="cart-panel-actions">
        <button
          className="btn-ghost"
          disabled={panel.busy}
          onClick={panel.refresh}
        >
          Refresh cart
        </button>
        {panel.followUp && (
          <button
            className="btn-ghost"
            disabled={panel.busy}
            onClick={panel.confirm}
          >
            {panel.followUp.label}
          </button>
        )}
      </div>
    </dialog>
  );
}
