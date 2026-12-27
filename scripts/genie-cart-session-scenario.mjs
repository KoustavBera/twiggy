// Serialized for Playwright CLI. This function has no access to test credentials.
export async function verifyGenieCart(page, config) {
  const { origin, authOrigin, code, bridge, item, initial } = config;
  const calls = [];
  let chatRequests = 0;
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  await page.route(
    (url) => url.origin === authOrigin && url.pathname === "/auth/v1/authorize",
    (route) =>
      route.fulfill({
        status: 302,
        headers: { location: `${origin}/auth/callback?code=${code}` },
      }),
  );
  await page.route("**/api/chat", (route) => {
    chatRequests++;
    return route.abort();
  });
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/mcp/call") {
      check(
        !request.headers().authorization,
        "Browser cart request must use its SSR cookie",
      );
      calls.push(request.postDataJSON().name);
    }
  });

  const cart = () => page.getByRole("dialog", { name: "Your cart" });
  const badge = (total) =>
    page.getByRole("button", {
      name: `Cart · ₹${total}`,
      exact: true,
      includeHidden: true,
    });
  const button = (name) => cart().getByRole("button", { name, exact: true });
  const row = (snapshot) =>
    page
      .locator(`dialog[open][data-cart-revision="${snapshot.revision}"]`)
      .getByText(`${snapshot.items[0].quantity} × ${item.name}`, {
        exact: true,
      });
  const waitForCart = async (snapshot) => {
    await row(snapshot).waitFor();
    await badge(snapshot.total).waitFor({ state: "attached" });
  };
  const external = async (quantity) => {
    const response =
      quantity === undefined
        ? await page.request.get(bridge)
        : await page.request.post(bridge, { data: { quantity } });
    check(response.ok(), "Separate bearer MCP client failed");
    return response.json();
  };

  let step = "open OAuth sign-in";
  try {
    await page.goto(origin);
    const callback = page.waitForResponse((response) =>
      response.url().startsWith(`${origin}/auth/callback?`),
    );
    await page.getByRole("link", { name: "Continue with Google" }).click();
    const exchange = await callback;
    check(
      !exchange.headers().location?.includes("auth_error"),
      "OAuth callback rejected the test exchange",
    );
    step = "hydrate the OAuth session and initial cart";
    const session = await page.request.get(`${origin}/api/auth/session`);
    check(
      (await session.json()).authenticated,
      "OAuth callback did not hydrate the browser session",
    );
    await badge(initial.total).waitFor();
    const cookies = await page.context().cookies(origin);
    check(
      cookies.some(
        (cookie) =>
          /^sb-.*-auth-token(?:\.\d+)?$/.test(cookie.name) && cookie.httpOnly,
      ),
      "OAuth session cookie must be HttpOnly",
    );

    step = "edit from Genie and reuse the mutation result";
    await badge(initial.total).click();
    await waitForCart(initial);
    const editStart = calls.length;
    await button(`Increase quantity of ${item.name}`).click();
    await cart().getByText(`2 × ${item.name}`, { exact: true }).waitFor();
    const changed = await external();
    check(
      changed.items[0].quantity === 2,
      "Browser update did not persist through MCP",
    );
    await waitForCart(changed);
    check(
      calls.slice(editStart).join() === "update_cart",
      "Successful edit performed another cart read",
    );

    await button("Preview order").click();
    await cart().getByRole("region", { name: "Order preview" }).waitFor();
    step = "reject the stale approval and refresh";
    const edited = await external(3);
    const rejectedAt = calls.length;
    const rejection = page.waitForResponse(async (response) => {
      if (
        new URL(response.url()).pathname !== "/api/mcp/call" ||
        response.request().postDataJSON()?.name !== "place_order"
      )
        return false;
      const { result } = await response.json();
      return (
        result?.isError &&
        result._meta?.["twiggy/cart_error"]?.code === "confirmation_changed"
      );
    });
    await button(`Place order · ₹${changed.total}`).click();
    await rejection;
    await cart()
      .getByRole("alert")
      .filter({ hasText: "Review a fresh preview" })
      .waitFor();
    await waitForCart(edited);
    check(
      calls.slice(rejectedAt).join() === "place_order,view_cart",
      "Stale approval should reload the cart once",
    );
    check(
      (await cart().getByRole("region", { name: "Order receipt" }).count()) ===
        0,
      "Stale approval showed a receipt",
    );

    await button("Preview order").click();
    await cart().getByRole("region", { name: "Order preview" }).waitFor();
    step = "refresh after a suspected external edit";
    const focused = await external(4);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await waitForCart(focused);
    await cart()
      .getByRole("region", { name: "Order preview" })
      .waitFor({ state: "hidden" });

    step = "refresh explicitly";
    const refreshed = await external(5);
    await button("Refresh cart").click();
    await waitForCart(refreshed);
    await button("Close").click();
    await cart().waitFor({ state: "hidden" });

    step = "refresh on new conversation";
    const newChat = await external(3);
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    await badge(newChat.total).waitFor();
    step = "refresh after reload and track an approved order";
    const restored = await external(2);
    await page.reload();
    await badge(restored.total).waitFor();
    await badge(restored.total).click();
    await waitForCart(restored);
    await button("Preview order").click();
    await cart().getByRole("region", { name: "Order preview" }).waitFor();
    await button(`Place order · ₹${restored.total}`).click();
    const receipt = cart().getByRole("region", { name: "Order receipt" });
    await receipt.waitFor();
    await receipt
      .getByRole("button", { name: "Track order", exact: true })
      .click();
    await receipt
      .getByRole("status")
      .filter({ hasText: /seconds remaining/ })
      .waitFor();
    check(
      (await external()).items.length === 0,
      "Successful order did not clear persisted cart",
    );
    check(chatRequests === 0, "Unexpected Genie chat request");
    return "OAuth callback, browser edit reuse, stale approval recovery, focus, explicit refresh, new conversation, reload and tracking passed.";
  } catch (error) {
    const detail = String(error.message)
      .split("\n")
      .filter((line) => line.trim() && !line.includes("Call log"))
      .slice(0, 2)
      .join(" ");
    throw new Error(`${step}: ${detail}`);
  }
}
