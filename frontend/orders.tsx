import { useEffect, useRef, useState } from "react";
import {
  orderHistorySchema,
  orderTrackingSchema,
  type OrderTracking,
} from "../backend/contracts/order";
import { callBrowserCartTool, CartRequestError } from "./cart-mcp";
import { Toast } from "./toast";

export function Orders({
  close,
  expired,
}: {
  close: () => void;
  expired: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [orders, setOrders] =
    useState<ReturnType<typeof orderHistorySchema.parse>["orders"]>();
  const [tracking, setTracking] = useState<Record<string, OrderTracking>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    let active = true;
    void callBrowserCartTool("get_order_history", { limit: 50 })
      .then((result) => {
        if (active) setOrders(orderHistorySchema.parse(result).orders);
      })
      .catch((e) => {
        if (!active) return;
        if (e instanceof CartRequestError && e.status === 401) expired();
        else setError("Couldn’t load orders. Please retry.");
      });
    return () => {
      active = false;
    };
  }, [expired, reload]);
  async function track(id: string) {
    setBusy(id);
    setError("");
    try {
      const next = orderTrackingSchema.parse(
        await callBrowserCartTool("track_order", { order_id: id }),
      );
      setTracking((prev) => ({ ...prev, [id]: next }));
    } catch (e) {
      if (e instanceof CartRequestError && e.status === 401) expired();
      else setError("Couldn’t refresh tracking. Please retry.");
    } finally {
      setBusy("");
    }
  }
  return (
    <dialog
      ref={dialog}
      className="cart-panel orders"
      aria-labelledby="orders-title"
      onClose={close}
    >
      <div className="cart-panel-head">
        <h2 id="orders-title">Your orders</h2>
        <button className="btn-ghost" onClick={close}>
          Close
        </button>
      </div>
      {error && <Toast message={error} persistent />}
      {!orders &&
        (error ? (
          <button
            className="btn-ghost"
            onClick={() => {
              setError("");
              setReload((n) => n + 1);
            }}
          >
            Retry
          </button>
        ) : (
          <p>Loading orders…</p>
        ))}
      {orders?.length === 0 && <p>Your first order will appear here.</p>}
      {orders?.map((o) => {
        const t = tracking[o.order_id],
          status = t?.status ?? o.status;
        const active = status !== "DELIVERED" && status !== "CANCELLED";
        return (
          <article key={o.order_id}>
            <div className="cart-panel-head">
              <strong>{o.restaurant.name}</strong>
              <strong>₹{o.total}</strong>
            </div>
            <small>
              {new Date(o.placed_at).toLocaleString("en-IN", {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </small>
            <p>{o.items.map((i) => i.quantity + " × " + i.name).join(", ")}</p>
            <div className="cart-panel-head">
              <span role="status">
                {status.toLowerCase().replaceAll("_", " ")}
                {active &&
                  t &&
                  " · " + Math.ceil(t.remaining_seconds / 60) + " min left"}
              </span>
              {active && (
                <button
                  className="btn-ghost"
                  disabled={!!busy}
                  onClick={() => void track(o.order_id)}
                >
                  {busy === o.order_id
                    ? "Checking…"
                    : t
                      ? "Refresh"
                      : "Track order"}
                </button>
              )}
            </div>
            {active && t && (
              <progress
                aria-label="Delivery progress"
                max={100}
                value={t.progress_percent}
              />
            )}
          </article>
        );
      })}
    </dialog>
  );
}
