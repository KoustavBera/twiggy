import { type OrderPreviewDisplay } from "../backend/contracts/preview";
import { cartTotalText } from "./cart-mcp";

export function OrderPreviewDetails({
  preview,
}: {
  preview: OrderPreviewDisplay;
}) {
  return (
    <section className="cart-preview-section" aria-label="Order preview">
      <div className="cart-restaurant-head">
        <h3>{preview.restaurant.name}</h3>
        <span className="cart-eta-pill">{preview.eta_minutes} min</span>
      </div>
      <ul className="cart-items">
        {preview.items.map((item) => (
          <li key={item.dish_id} className="cart-drawer-item">
            <div className="cart-item-info">
              <span className="cart-item-name">
                {item.quantity} × {item.name}
              </span>
              <span className="cart-item-price">₹{item.unit_price} each</span>
            </div>
            <strong className="cart-item-subtotal">
              ₹{item.unit_price * item.quantity}
            </strong>
          </li>
        ))}
      </ul>
      <p className="cart-preview-meta">
        Deliver to {preview.delivery_address_summary}
      </p>
      <div className="cart-summary-row">
        <span>Total</span>
        <strong>{cartTotalText(preview.total).replace("Total ", "")}</strong>
      </div>
      <p className="cart-preview-note">
        Expires at{" "}
        <time dateTime={preview.expires_at}>
          {new Date(preview.expires_at).toLocaleTimeString(undefined, {
            hour: "numeric",
            minute: "2-digit",
            second: "2-digit",
          })}
        </time>
        .{" "}
        {preview.double_confirmation_required
          ? "This total requires two separate approvals."
          : "Awaiting approval."}
      </p>
    </section>
  );
}
