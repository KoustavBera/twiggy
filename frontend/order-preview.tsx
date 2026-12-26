import { type OrderPreviewDisplay } from "../backend/contracts/preview";
import { cartTotalText } from "./cart-mcp";

export function OrderPreviewDetails({
  preview,
}: {
  preview: OrderPreviewDisplay;
}) {
  return (
    <section aria-label="Order preview">
      <h3>Order preview · {preview.restaurant.name}</h3>
      <ul className="cart-items">
        {preview.items.map((item) => (
          <li key={item.dish_id}>
            <span>
              {item.quantity} × {item.name}
            </span>
            <span>₹{item.unit_price} each</span>
          </li>
        ))}
      </ul>
      <p>Deliver to {preview.delivery_address_summary}</p>
      <p>
        <strong>{cartTotalText(preview.total)}</strong> · {preview.eta_minutes}{" "}
        min
      </p>
      <p>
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
      {preview.double_confirmation_required && (
        <p>This total requires two approvals.</p>
      )}
    </section>
  );
}
