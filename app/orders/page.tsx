import type { Metadata } from "next";
import { Orders } from "../../frontend/orders";

export const metadata: Metadata = {
  title: "Your orders · Twiggy Genie",
  description: "View your past orders and track active deliveries.",
};

export default function OrdersPage() {
  return <Orders />;
}
