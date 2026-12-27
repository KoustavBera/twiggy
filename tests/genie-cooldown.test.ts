import assert from "node:assert/strict";
import { test } from "node:test";
import { scheduleCooldownEnd } from "../frontend/chat-cooldown";

test("the send lock ends at the retry deadline without sending a request", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const unlock = t.mock.fn();
  scheduleCooldownEnd(Date.now() + 2500, unlock);
  t.mock.timers.tick(2499);
  assert.equal(unlock.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(unlock.mock.callCount(), 1);
});

test("replacing or unmounting a cooldown cancels its old timer", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const unlock = t.mock.fn();
  const cancel = scheduleCooldownEnd(Date.now() + 1000, unlock);
  cancel();
  t.mock.timers.tick(1000);
  assert.equal(unlock.mock.callCount(), 0);
});
