"use client";

import { useEffect, useRef, useState } from "react";
import type {
  AddToCartArguments,
  CartSnapshot,
} from "../backend/contracts/cart";
import { cartSnapshotSchema } from "../backend/contracts/gate1";
import {
  placeOrderResultSchema,
  type PlacedOrder,
} from "../backend/contracts/order";

import {
  orderPreviewDisplaySchema,
  orderPreviewSchema,
  type OrderPreviewDisplay,
} from "../backend/contracts/preview";
import {
  callBrowserCartTool,
  CartRequestError,
  cartTotalText,
} from "./cart-mcp";
import { OrderPreviewDetails } from "./order-preview";

type CartAction =
  | { name: "view_cart" | "preview_order"; args: Record<string, never> }
  | { name: "add_to_cart"; args: AddToCartArguments }
  | { name: "place_order"; args: { confirmation_id: string } };

export function useCartPanel(
  authenticated: boolean,
  onUnauthorized?: () => void,
) {
  const [cart, setCart] = useState<CartSnapshot>();
  const [preview, setPreview] = useState<OrderPreviewDisplay>();
  const [receipt, setReceipt] = useState<PlacedOrder>();
  const confirmation = useRef<string | null>(null);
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
    confirmation.current = null;
    setReceipt(undefined);
    setCart(undefined);
    setPreview(undefined);
    setOpen(false);
    setBusy(false);
    setNotice("");
    setFollowUp(undefined);
  }

  async function run(action: CartAction) {
    if (!authenticated || pending.current) return;
    const operation = Symbol();
    pending.current = operation;
    setOpen(true);
    setBusy(true);
    setNotice("");
    setFollowUp(undefined);
    setPreview(undefined);
    setReceipt(undefined);
    confirmation.current = null;
    const reviewedPreview = preview;
    const args = action.name === "add_to_cart" ? action.args : undefined;
    try {
      const result = await callBrowserCartTool(action.name, action.args);
      if (pending.current !== operation) return;
      if (action.name === "preview_order") {
        const reviewed = orderPreviewSchema.parse(result);
        confirmation.current = reviewed.confirmation_id;
        setPreview(orderPreviewDisplaySchema.strip().parse(reviewed));
      } else if (action.name === "place_order") {
        const order = placeOrderResultSchema.parse(result);
        if (
          order.status === "additional_confirmation_required" &&
          reviewedPreview
        ) {
          confirmation.current = order.confirmation_id;
          setPreview({ ...reviewedPreview, expires_at: order.expires_at });
          setNotice(
            "Second approval required. Review and select Place order again to confirm.",
          );
        } else if (order.status === "PLACED") {
          setReceipt(order);
          setCart(undefined);
        }
      } else {
        setCart(cartSnapshotSchema.parse(result));
      }
    } catch (error) {
      if (pending.current !== operation) return;
      if (error instanceof CartRequestError && error.status === 401) {
        onUnauthorized?.();
        return;
      }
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
        setNotice(
          action.name === "place_order"
            ? "Could not confirm whether the order was placed."
            : "Could not confirm the cart result.",
        );
        if (args) setFollowUp({ label: "Retry add", args });
      }
    } finally {
      if (pending.current === operation) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  function clearApproval() {
    confirmation.current = null;
    setPreview(undefined);
  }

  return {
    cart,
    preview,
    receipt,
    open,
    busy,
    notice,
    reset,
    followUp,
    close: () => {
      clearApproval();
      setOpen(false);
    },
    refresh: () => void run({ name: "view_cart", args: {} }),
    previewOrder: () => void run({ name: "preview_order", args: {} }),
    approveOrder: () => {
      if (confirmation.current) {
        void run({
          name: "place_order",
          args: { confirmation_id: confirmation.current },
        });
      }
    },
    declineOrder: () => {
      clearApproval();
      setNotice("Order declined. Your cart is unchanged.");
    },
    add: (dishId: string) =>
      void run({
        name: "add_to_cart",
        args: {
          dish_id: dishId,
          quantity: 1,
          idempotency_key: crypto.randomUUID(),
        },
      }),
    confirm: () => {
      if (followUp) void run({ name: "add_to_cart", args: followUp.args });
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
        {panel.preview && <OrderPreviewDetails preview={panel.preview} />}
        {panel.receipt && (
          <section aria-label="Order receipt">
            <h3>Order placed</h3>
            <p>Order {panel.receipt.order_id}</p>
            <p>
              {cartTotalText(panel.receipt.total)} · {panel.receipt.eta_minutes}{" "}
              min
            </p>
          </section>
        )}
        {!panel.preview &&
          cart &&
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
                    ? `Last quoted total ₹${cart.total}`
                    : cartTotalText(cart.total)}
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
        {!!cart?.items.length && (
          <button
            className="btn-ghost"
            disabled={panel.busy}
            onClick={panel.previewOrder}
          >
            {panel.preview ? "Refresh preview" : "Preview order"}
          </button>
        )}
        {panel.preview && (
          <button
            className="btn-ghost"
            disabled={panel.busy}
            onClick={panel.declineOrder}
          >
            Decline
          </button>
        )}
        {panel.preview && (
          <button
            type="button"
            className="btn-ghost"
            disabled={panel.busy}
            onClick={panel.approveOrder}
          >
            {panel.preview.double_confirmation_required && !panel.notice
              ? "Approve order"
              : "Place order"}{" "}
            · ₹{panel.preview.total}
          </button>
        )}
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
