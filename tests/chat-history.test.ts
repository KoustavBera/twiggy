import assert from "node:assert/strict";
import test from "node:test";
import { GET, PATCH, DELETE } from "../app/api/conversations/route";
import { historyText } from "../backend/genie/history";
test("history routes reject anonymous requests", async () => {
  for (const [handler, method] of [
    [GET, "GET"],
    [PATCH, "PATCH"],
    [DELETE, "DELETE"],
  ] as const) {
    const response = await handler(
      new Request("https://example.com/api/conversations", {
        method,
        headers: { Origin: "https://example.com" },
      }),
    );
    assert.equal(response.status, 401);
  }
});
test("history keeps prose but masks pasted credentials and confirmation IDs", () => {
  const id = crypto.randomUUID();
  assert.equal(historyText("Two dosas"), "Two dosas");
  assert.ok(
    !historyText(
      '{"confirmation_id":"' + id + '"} Bearer abc.def.ghi',
    ).includes(id),
  );
  assert.ok(!historyText("Bearer abc.def.ghi").includes("abc.def"));
});
