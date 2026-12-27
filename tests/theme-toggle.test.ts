import assert from "node:assert/strict";
import test from "node:test";
import {
  rippleRadius,
  toggleTheme,
  toggleThemeWithTransition,
} from "../frontend/theme-toggle";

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

test("ripple reaches the farthest corner from the click", () => {
  assert.equal(rippleRadius(20, 30, 100, 90), 100);
});

test("theme transition updates the theme inside the view transition", (t) => {
  const dataset = { theme: "dark" };
  const saved = new Map<string, string>();
  const styles = new Map<string, string>();
  let startTransition: (() => void) | undefined;
  Object.assign(globalThis, {
    document: {
      documentElement: {
        dataset,
        style: { setProperty: styles.set.bind(styles) },
      },
      querySelector: () => null,
      startViewTransition: (callback: () => void) => {
        startTransition = callback;
      },
    },
    window: {
      innerWidth: 100,
      innerHeight: 90,
      matchMedia: () => ({ matches: false }),
      localStorage: { setItem: saved.set.bind(saved) },
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "window");
  });

  toggleThemeWithTransition(20, 30);

  assert.equal(dataset.theme, "dark");
  assert.equal(styles.get("--theme-transition-x"), "20px");
  assert.equal(styles.get("--theme-transition-y"), "30px");
  assert.equal(styles.get("--theme-transition-radius"), "100px");
  assert.ok(startTransition);
  startTransition();
  assert.equal(dataset.theme, "light");
  assert.equal(saved.get("genie-theme"), "light");
});
