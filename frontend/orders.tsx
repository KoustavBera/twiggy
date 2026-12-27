"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  orderHistorySchema,
  orderTrackingSchema,
  type OrderTracking,
} from "../backend/contracts/order";
import { callBrowserCartTool, CartRequestError } from "./cart-mcp";
import {
  clearClientCache,
  fetchSessionCached,
  getCachedOrders,
  getCachedSession,
  setCachedOrders,
} from "./client-cache";
import { GenieMark, RefreshIcon } from "./icons";
import { ThemeToggle } from "./theme-toggle";
import { Toast } from "./toast";

type OrderList = ReturnType<typeof orderHistorySchema.parse>["orders"];

function statusTone(status: string) {
  if (status === "DELIVERED") return "is-delivered";
  if (status === "CANCELLED") return "is-cancelled";
  return "is-active";
}

export function Orders() {
  const [initialOwner] = useState<string | undefined>(() => {
    const session = getCachedSession();
    return session?.authenticated ? session.user?.id : undefined;
  });
  const ownerIdRef = useRef<string | undefined>(initialOwner);
  const [orders, setOrders] = useState<OrderList | undefined>(() =>
    initialOwner ? getCachedOrders(initialOwner) : undefined,
  );
  const [tracking, setTracking] = useState<Record<string, OrderTracking>>({});
  const [signedOut, setSignedOut] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  const loading = !orders && !error && !signedOut;

  useEffect(() => {
    let active = true;
    const ownerPromise = ownerIdRef.current
      ? Promise.resolve(ownerIdRef.current)
      : fetchSessionCached()
          .then((session) =>
            session.authenticated ? session.user?.id : undefined,
          )
          .catch(() => undefined);

    void Promise.all([
      callBrowserCartTool("get_order_history", { limit: 50 }),
      ownerPromise,
    ])
      .then(([result, resolvedOwner]) => {
        if (!active) return;
        const parsed = orderHistorySchema.parse(result).orders;
        if (resolvedOwner) {
          ownerIdRef.current = resolvedOwner;
          setCachedOrders(resolvedOwner, parsed);
        }
        setOrders(parsed);
        setError("");
      })
      .catch((e) => {
        if (!active) return;
        if (e instanceof CartRequestError && e.status === 401) {
          clearClientCache();
          ownerIdRef.current = undefined;
          setOrders(undefined);
          setSignedOut(true);
        } else {
          setError("Couldn’t load orders. Please retry.");
        }
      })
      .finally(() => {
        if (active) setRefreshing(false);
      });
    return () => {
      active = false;
    };
  }, [reload]);

  function refreshOrders() {
    setError("");
    setSignedOut(false);
    setRefreshing(true);
    setReload((n) => n + 1);
  }

  async function track(id: string) {
    setBusy(id);
    setError("");
    try {
      const next = orderTrackingSchema.parse(
        await callBrowserCartTool("track_order", { order_id: id }),
      );
      setTracking((prev) => ({ ...prev, [id]: next }));
    } catch (e) {
      if (e instanceof CartRequestError && e.status === 401) {
        clearClientCache();
        ownerIdRef.current = undefined;
        setOrders(undefined);
        setSignedOut(true);
      } else {
        setError("Couldn’t refresh tracking. Please retry.");
      }
    } finally {
      setBusy("");
    }
  }

  return (
    <main className="orders-page">
      <header className="orders-topbar">
        <div className="topbar-left">
          <Link
            href="/"
            className="brand-icon-btn"
            aria-label="Twiggy Genie home"
            title="Twiggy Genie"
          >
            <GenieMark size={22} />
          </Link>
          <div className="floating-pill-nav">
            <Link href="/" className="pill-nav-btn orders-back-link">
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="19" y1="12" x2="5" y2="12" />
                <polyline points="12 19 5 12 12 5" />
              </svg>
              <span>Back to Genie</span>
            </Link>
          </div>
        </div>

        <div className="topbar-right">
          {!signedOut && (
            <button
              type="button"
              className="icon-pill-btn"
              aria-label="Refresh orders"
              title="Refresh orders"
              disabled={loading || refreshing}
              onClick={refreshOrders}
            >
              <RefreshIcon size={15} />
            </button>
          )}
          <ThemeToggle />
        </div>
      </header>

      <div className="orders-content">
        <div className="orders-head">
          <div>
            <h1 id="orders-title">Your orders</h1>
            {orders && (
              <p className="orders-subtitle">
                {orders.length === 0
                  ? "No orders yet"
                  : `${orders.length} ${orders.length === 1 ? "order" : "orders"}`}
              </p>
            )}
          </div>
        </div>

        {error && <Toast message={error} persistent />}

        {signedOut && (
          <section className="orders-state-card" aria-live="polite">
            <p>Sign in to view your orders and track active deliveries.</p>
            <Link href="/" className="btn-primary orders-link-btn">
              Go to sign in
            </Link>
          </section>
        )}

        {!signedOut && loading && (
          <div className="orders-list" role="status" aria-busy="true">
            <span className="sr-only">Loading orders…</span>
            {Array.from({ length: 3 }, (_, index) => (
              <article className="order-card" key={index} aria-hidden="true">
                <div className="skeleton-order-head">
                  <div className="skeleton skeleton-line is-title" style={{ width: "44%" }} />
                  <div className="skeleton skeleton-line is-title" style={{ width: 64 }} />
                </div>
                <div className="skeleton skeleton-line" style={{ width: 138 }} />
                <div className="skeleton skeleton-line" style={{ width: "78%" }} />
                <div className="skeleton-order-foot">
                  <div className="skeleton skeleton-chip" style={{ width: 96 }} />
                  <div className="skeleton skeleton-chip" style={{ width: 92 }} />
                </div>
              </article>
            ))}
          </div>
        )}

        {!signedOut && !orders && error && (
          <section className="orders-state-card">
            <p>{error}</p>
            <button
              type="button"
              className="btn-ghost"
              onClick={refreshOrders}
            >
              Retry
            </button>
          </section>
        )}

        {!signedOut && orders?.length === 0 && (
          <section className="orders-state-card">
            <p>Your first order will appear here.</p>
            <Link href="/" className="btn-primary orders-link-btn">
              Browse with Genie
            </Link>
          </section>
        )}

        {!signedOut && orders && orders.length > 0 && (
          <div className="orders-list">
            {orders.map((o) => {
              const t = tracking[o.order_id];
              const status = t?.status ?? o.status;
              const active = status !== "DELIVERED" && status !== "CANCELLED";
              return (
                <article className="order-card" key={o.order_id}>
                  <div className="cart-panel-head">
                    <strong className="order-restaurant">
                      {o.restaurant.name}
                    </strong>
                    <strong className="order-total">₹{o.total}</strong>
                  </div>
                  <time className="order-meta" dateTime={o.placed_at}>
                    {new Date(o.placed_at).toLocaleString("en-IN", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </time>
                  <p className="order-items">
                    {o.items
                      .map((i) => i.quantity + " × " + i.name)
                      .join(", ")}
                  </p>
                  <div className="order-card-foot">
                    <span
                      className={`order-status ${statusTone(status)}`}
                      role="status"
                    >
                      {status.toLowerCase().replaceAll("_", " ")}
                      {active &&
                        t &&
                        " · " +
                          Math.ceil(t.remaining_seconds / 60) +
                          " min left"}
                    </span>
                    {active && (
                      <button
                        type="button"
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
                      className="order-progress"
                      aria-label="Delivery progress"
                      max={100}
                      value={t.progress_percent}
                    />
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
