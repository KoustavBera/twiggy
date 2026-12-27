import { useState, useEffect } from "react";
export function Toast({
  message,
  persistent = false,
  pending = false,
}: {
  message: string;
  persistent?: boolean;
  pending?: boolean;
}) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    if (persistent || pending) return;
    const timer = setTimeout(() => setVisible(false), 3200);
    return () => clearTimeout(timer);
  }, [persistent, pending, message]);
  return visible ? (
    <div
      className={
        "genie-toast" + (pending ? " pending" : persistent ? " warning" : "")
      }
      role={persistent ? "alert" : "status"}
    >
      {message}
    </div>
  ) : null;
}
