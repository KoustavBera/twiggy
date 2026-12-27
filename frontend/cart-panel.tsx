"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AddToCartArguments,
  CartSnapshot,
  UpdateCartArguments,
} from "../backend/contracts/cart";
import { cartSnapshotSchema } from "../backend/contracts/gate1";
import {
  orderTrackingSchema,
  placeOrderResultSchema,
  type PlacedOrder,
  type OrderTracking,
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
import { invalidateCachedOrders } from "./client-cache";
import { CartIcon, CloseIcon, RefreshIcon } from "./icons";
import { Toast } from "./toast";
import { OrderPreviewDetails } from "./order-preview";

type CartAction =
  | { name: "preview_order"; args: Record<string, never> }
  | { name: "add_to_cart"; args: AddToCartArguments }
  | { name: "update_cart"; args: UpdateCartArguments }
  | { name: "place_order"; args: { confirmation_id: string } }
  | { name: "track_order"; args: { order_id: string } };

export function useCartPanel(
  authenticated: boolean,
  conversationId: string,
  onUnauthorized?: () => void,
) {
  const [cart, setCart] = useState<CartSnapshot>();
  const [preview, setPreview] = useState<OrderPreviewDisplay>();
  const [receipt, setReceipt] = useState<PlacedOrder>();
  const [tracking, setTracking] = useState<OrderTracking>();
  const confirmation = useRef<{ id: string; revision: number } | null>(null);
  const [open, setOpen] = useState(false);
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [followUp, setFollowUp] = useState<{
    label: string;
    action: Extract<CartAction, { name: "add_to_cart" | "update_cart" }>;
  }>();
  const pending = useRef<symbol | null>(null);

  const refreshQueued = useRef(false);

  const reset = useCallback(() => {
    pending.current = null;
    refreshQueued.current = false;
    confirmation.current = null;
    setReceipt(undefined);
    setTracking(undefined);
    setCart(undefined);
    setPreview(undefined);
    setOpen(false);
    setSuccess("");
    setBusy(false);
    setNotice("");
    setFollowUp(undefined);
  }, []);

  const refreshCart = useCallback(
    async function refreshCart(reveal = false) {
      if (!authenticated) return;
      if (reveal) {
        setSuccess("");
        setOpen(true);
        setNotice("");
        setFollowUp(undefined);
        setReceipt(undefined);
        setTracking(undefined);
      }
      if (pending.current) {
        refreshQueued.current = true;
        return;
      }

      setSuccess("");
      const operation = Symbol();
      pending.current = operation;
      setBusy(true);
      try {
        const next = cartSnapshotSchema.parse(
          await callBrowserCartTool("view_cart", {}),
        );
        if (pending.current !== operation) return;
        setCart(next);
        if (
          confirmation.current &&
          (confirmation.current.revision !== next.revision ||
            !next.can_checkout)
        ) {
          confirmation.current = null;
          setPreview(undefined);
          setNotice(
            "Your cart changed. Review a fresh preview before placing the order.",
          );
        }
      } catch (error) {
        if (pending.current !== operation) return;
        if (error instanceof CartRequestError && error.status === 401)
          onUnauthorized?.();
        else setNotice("Could not refresh the cart. Try again.");
      } finally {
        if (pending.current === operation) {
          pending.current = null;
          setBusy(false);
          if (refreshQueued.current) {
            refreshQueued.current = false;
            void refreshCart();
          }
        }
      }
    },
    [authenticated, onUnauthorized],
  );

  useEffect(() => {
    if (!authenticated || !conversationId) return;
    const scheduled = window.setTimeout(() => void refreshCart(), 0);
    return () => window.clearTimeout(scheduled);
  }, [authenticated, conversationId, refreshCart]);

  useEffect(() => {
    if (!authenticated) return;
    const refreshOnFocus = () => {
      void refreshCart();
    };
    window.addEventListener("focus", refreshOnFocus);
    return () => window.removeEventListener("focus", refreshOnFocus);
  }, [authenticated, refreshCart]);

  async function run(action: CartAction) {
    if (!authenticated || pending.current) return;
    const operation = Symbol();
    pending.current = operation;
    setOpen(true);
    setSuccess("");
    setBusy(true);
    setNotice("");
    setFollowUp(undefined);
    setPreview(undefined);
    if (action.name !== "track_order") setReceipt(undefined);
    setTracking(undefined);
    confirmation.current = null;
    const reviewedPreview = preview;
    const adding = action.name === "add_to_cart" ? action : undefined;
    try {
      const result = await callBrowserCartTool(action.name, action.args);
      if (pending.current !== operation) return;
      if (action.name === "preview_order") {
        const reviewed = orderPreviewSchema.parse(result);
        confirmation.current = {
          id: reviewed.confirmation_id,
          revision: reviewed.revision,
        };
        setPreview(orderPreviewDisplaySchema.strip().parse(reviewed));
      } else if (action.name === "place_order") {
        const order = placeOrderResultSchema.parse(result);
        if (
          order.status === "additional_confirmation_required" &&
          reviewedPreview
        ) {
          confirmation.current = {
            id: order.confirmation_id,
            revision: reviewedPreview.revision,
          };
          setPreview({ ...reviewedPreview, expires_at: order.expires_at });
          setNotice(
            "Second approval required. Review and select Place order again to confirm.",
          );
        } else if (order.status === "PLACED") {
          invalidateCachedOrders();
          setReceipt(order);
          setCart(undefined);
        }
      } else if (action.name === "track_order") {
        setTracking(orderTrackingSchema.parse(result));
      } else {
        const updated = cartSnapshotSchema.parse(result);
        setCart(updated);
        setSuccess(
          updated.items.length
            ? (adding ? "Added to cart" : "Cart updated") +
                " · ₹" +
                updated.total
            : "Cart cleared",
        );
      }
    } catch (error) {
      if (pending.current !== operation) return;
      if (error instanceof CartRequestError && error.status === 401) {
        onUnauthorized?.();
        return;
      }
      if (error instanceof CartRequestError) {
        setNotice(error.message);
        if (
          action.name === "place_order" &&
          error.code === "confirmation_changed"
        ) {
          try {
            const latest = cartSnapshotSchema.parse(
              await callBrowserCartTool("view_cart", {}),
            );
            if (pending.current === operation) setCart(latest);
          } catch (refreshError) {
            if (pending.current === operation) {
              if (
                refreshError instanceof CartRequestError &&
                refreshError.status === 401
              ) {
                onUnauthorized?.();
              } else {
                setNotice(`${error.message} Refresh your cart to continue.`);
              }
            }
          }
        } else if (adding && error.code === "restaurant_switch_required") {
          setFollowUp({
            label: "Replace cart",
            action: {
              ...adding,
              args: { ...adding.args, allow_restaurant_switch: true },
            },
          });
        } else if (error.code === "budget_approval_required") {
          if (adding)
            setFollowUp({
              label: "Approve higher total",
              action: {
                ...adding,
                args: { ...adding.args, allow_budget_overrun: true },
              },
            });
          else if (
            action.name === "update_cart" &&
            action.args.action === "set_quantity"
          ) {
            setFollowUp({
              label: "Approve higher total",
              action: {
                ...action,
                args: { ...action.args, allow_budget_overrun: true },
              },
            });
          }
        } else if (adding && !error.code) {
          setFollowUp({ label: "Retry add", action: adding });
        }
      } else {
        setNotice(
          action.name === "place_order"
            ? "Could not confirm whether the order was placed."
            : "Could not confirm the cart result.",
        );
        if (adding) setFollowUp({ label: "Retry add", action: adding });
      }
    } finally {
      if (pending.current === operation) {
        pending.current = null;
        setBusy(false);
        if (refreshQueued.current) {
          refreshQueued.current = false;
          void refreshCart();
        }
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
    tracking,
    open,
    busy,
    notice,
    success,
    reset,
    followUp,
    close: () => {
      clearApproval();
      setOpen(false);
    },
    refresh: () => void refreshCart(true),
    sync: () => void refreshCart(false),
    trackOrder: (orderId: string) =>
      void run({ name: "track_order", args: { order_id: orderId } }),
    setQuantity: (dishId: string, quantity: number) =>
      void run({
        name: "update_cart",
        args:
          quantity === 0
            ? {
                action: "remove",
                dish_id: dishId,
                idempotency_key: crypto.randomUUID(),
              }
            : {
                action: "set_quantity",
                dish_id: dishId,
                quantity,
                idempotency_key: crypto.randomUUID(),
              },
      }),
    previewOrder: () => void run({ name: "preview_order", args: {} }),
    approveOrder: () => {
      if (confirmation.current) {
        void run({
          name: "place_order",
          args: { confirmation_id: confirmation.current.id },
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
      if (followUp) void run(followUp.action);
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
  const itemCount =
    cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;

  return (
    <dialog
      ref={dialog}
      className="cart-panel"
      aria-labelledby="cart-heading"
      data-cart-revision={cart?.revision}
      onClose={panel.close}
      onClick={(event) => {
        if (event.target === event.currentTarget) panel.close();
      }}
    >
      <div className="cart-drawer">
        {panel.busy ? (
          <Toast pending message="Updating…" />
        ) : panel.notice ? (
          <Toast key={panel.notice} persistent message={panel.notice} />
        ) : panel.success ? (
          <Toast key={panel.success} message={panel.success} />
        ) : null}

        <div className="cart-drawer-head">
          <div className="cart-drawer-title">
            <CartIcon size={17} />
            <h2 id="cart-heading">Your cart</h2>
            {itemCount > 0 && (
              <span className="cart-count-badge" aria-label={`${itemCount} items`}>
                {itemCount}
              </span>
            )}
          </div>
          <button
            type="button"
            className="icon-ghost-btn"
            aria-label="Close cart"
            onClick={panel.close}
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div
          className="cart-panel-body"
          aria-live="polite"
          aria-busy={panel.busy}
        >
          {panel.preview && <OrderPreviewDetails preview={panel.preview} />}
          {panel.receipt && (
            <section className="cart-receipt" aria-label="Order receipt">
              <h3>Order placed</h3>
              <p className="cart-receipt-id">Order {panel.receipt.order_id}</p>
              <p className="cart-receipt-meta">
                {cartTotalText(panel.receipt.total)} ·{" "}
                {panel.receipt.eta_minutes} min
              </p>
              <button
                type="button"
                className="btn-ghost"
                disabled={panel.busy}
                onClick={() => panel.trackOrder(panel.receipt!.order_id)}
              >
                Track order
              </button>
              {panel.tracking && (
                <p className="cart-tracking-status" role="status">
                  {panel.tracking.status.replaceAll("_", " ")} ·{" "}
                  {Math.ceil(panel.tracking.remaining_seconds / 60)} min
                  remaining
                </p>
              )}
            </section>
          )}
          {!panel.preview &&
            cart &&
            (cart.items.length ? (
              <>
                <div className="cart-restaurant-head">
                  <h3>{cart.restaurant?.name}</h3>
                  {cart.eta_minutes !== null && (
                    <span className="cart-eta-pill">
                      {cart.eta_minutes} min
                    </span>
                  )}
                </div>
                <ul className="cart-items">
                  {cart.items.map((item) => (
                    <li key={item.dish_id} className="cart-drawer-item">
                      <div className="cart-item-info">
                        <span className="cart-item-name">{item.name}</span>
                        <span className="cart-item-price">
                          ₹{item.unit_price} each ·{" "}
                          <strong>₹{item.unit_price * item.quantity}</strong>
                        </span>
                      </div>
                      <div className="cart-qty-stepper">
                        <button
                          type="button"
                          className="cart-qty-btn"
                          disabled={panel.busy}
                          aria-label={`Decrease quantity of ${item.name}`}
                          onClick={() =>
                            panel.setQuantity(item.dish_id, item.quantity - 1)
                          }
                        >
                          −
                        </button>
                        <span className="cart-qty-value">{item.quantity}</span>
                        <button
                          type="button"
                          className="cart-qty-btn"
                          disabled={panel.busy}
                          aria-label={`Increase quantity of ${item.name}`}
                          onClick={() =>
                            panel.setQuantity(item.dish_id, item.quantity + 1)
                          }
                        >
                          +
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
                {cart.warnings.map((warning) => (
                  <p
                    key={warning.code}
                    className="cart-warning-note"
                    role="status"
                  >
                    {warning.message}
                  </p>
                ))}
              </>
            ) : (
              <div className="cart-empty-state">
                <div className="cart-empty-icon" aria-hidden="true">
                  <CartIcon size={22} />
                </div>
                <p className="cart-empty-title">Your cart is empty</p>
                <p className="cart-empty-sub">
                  Ask Genie to find dishes and tap add to build your order.
                </p>
              </div>
            ))}
          {!panel.preview && !panel.receipt && !cart && (
            <div className="cart-empty-state">
              <p className="cart-empty-sub">Loading your cart…</p>
            </div>
          )}
        </div>

        <div className="cart-panel-footer">
          {!panel.preview && !!cart?.items.length && (
            <div className="cart-summary-row">
              <span>
                {cart.warnings.some(
                  (warning) => warning.code === "dish_unavailable",
                )
                  ? "Last quoted total"
                  : "Total"}
              </span>
              <strong>₹{cart.total}</strong>
            </div>
          )}
          <div className="cart-panel-actions">
            <button
              type="button"
              className="btn-ghost cart-refresh-btn"
              disabled={panel.busy}
              onClick={panel.refresh}
            >
              <RefreshIcon size={13} />
              <span>Refresh</span>
            </button>
            {!!cart?.items.length && !panel.preview && (
              <button
                type="button"
                className="btn-primary cart-primary-btn"
                disabled={panel.busy}
                onClick={panel.previewOrder}
              >
                Preview order
              </button>
            )}
            {!!cart?.items.length && panel.preview && (
              <button
                type="button"
                className="btn-ghost"
                disabled={panel.busy}
                onClick={panel.previewOrder}
              >
                Refresh preview
              </button>
            )}
            {panel.preview && (
              <button
                type="button"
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
                className="btn-primary cart-primary-btn"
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
                type="button"
                className="btn-primary cart-primary-btn"
                disabled={panel.busy}
                onClick={panel.confirm}
              >
                {panel.followUp.label}
              </button>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
