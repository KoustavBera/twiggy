import assert from "node:assert/strict";
import test from "node:test";
import { toggleTheme } from "../frontend/theme-toggle";

test("rapid theme switches apply and persist before the next paint", (t) => {
  const dataset = { theme: "dark" };
  const saved = new Map<string, string>();
  Object.assign(globalThis, {
    document: {
      documentElement: { dataset },
      querySelector: () => null,
      startViewTransition: () => assert.fail("must not wait for a snapshot"),
    },
    window: { localStorage: { setItem: saved.set.bind(saved) } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "window");
  });

  for (const expected of ["light", "dark"]) {
    toggleTheme();
    assert.equal(dataset.theme, expected);
    assert.equal(saved.get("genie-theme"), expected);
  }
});
