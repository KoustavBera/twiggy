import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { getEncoding } from "js-tiktoken";
import { menuResultsSchema } from "../backend/contracts/menu";
import { searchResultsSchema } from "../backend/contracts/search";
import { cartSnapshotSchema, emptyCart } from "../backend/contracts/gate1";
import { loadCatalogue } from "../backend/db/catalogue";
import { travelMinutes } from "../backend/commerce/checks";

type Call = (
  token: string,
  name: string,
  args: object,
  measure: (sample: { response_bytes: number; elapsed_ms: number }) => void,
) => Promise<{
  structuredContent: unknown;
  _meta?: Record<string, { source: string; embedding_calls?: number }>;
}>;
export async function compareMenus(tokens: string[], call: Call) {
  const tokenizer = getEncoding("o200k_base");
  const { restaurants, dishes } = loadCatalogue();
  const venue = restaurants.find((r) => r.id === "R001")!;
  assert.ok(venue.is_open && venue.city === "Bengaluru");
  const travel = travelMinutes(venue, { lat: 12.9716, lng: 77.5946 });
  const measurements: {
    variant: string;
    name: string;
    elapsed_ms: number;
    response_bytes: number;
    payload_tokens: number;
  }[] = [];
  const venueArgs = { restaurant_id: venue.id };
  const filters = { max_total: 500, max_eta_minutes: 90 };
  for (const [index, token] of tokens.entries()) {
    let variant = "control";
    async function read(name: string, args: object) {
      let metrics = { response_bytes: 0, elapsed_ms: 0 };
      const result = await call(token, name, args, (s) => {
        metrics = s;
      });
      const payload_tokens = tokenizer.encode(
        JSON.stringify(result.structuredContent),
      ).length;
      measurements.push({ variant, name, ...metrics, payload_tokens });
      return result;
    }
    const cart = async () =>
      cartSnapshotSchema.parse((await read("view_cart", {})).structuredContent);
    assert.deepEqual(await cart(), emptyCart);
    const browse = async () =>
      menuResultsSchema.parse(
        (await read("get_menu", venueArgs)).structuredContent,
      );
    const compact = async () => {
      const response = await read("search_restaurants", {
        ...filters,
        query: venue.name,
        limit: 1,
      });
      const matches = searchResultsSchema.parse(
        response.structuredContent,
      ).restaurants;
      assert.equal(matches.length, 1);
      assert.equal(matches[0].id, venue.id);
      assert.ok(matches[0].dishes.length);
      return matches[0].dishes;
    };
    const check = (dish: {
      id: string;
      price: number;
      eta_minutes: number;
      spice_level: number;
      allergens: string[];
    }) => {
      const actual = dishes.find((d) => d.id === dish.id);
      assert.ok(
        actual &&
          actual.restaurant_id === venue.id &&
          actual.veg_type === "veg" &&
          !actual.allergens.includes("peanut"),
      );
      assert.deepEqual(dish.allergens, actual.allergens);
      assert.equal(dish.price, actual.price);
      assert.equal(dish.spice_level, actual.spice_level);
      assert.equal(dish.eta_minutes, Math.ceil(actual.prep_minutes + travel));
      assert.ok(
        dish.price <= filters.max_total &&
          dish.eta_minutes <= filters.max_eta_minutes,
      );
    };
    const compareSearch = async (full: boolean) => {
      variant = full ? "search+browse" : "compact";
      const matches = await compact();
      matches.forEach(check);
      if (full) {
        const menu = await browse();
        for (const dish of matches)
          assert.ok(menu.dishes.some((d) => d.eligible && d.id === dish.id));
      }
      return matches.map((d) => d.id);
    };
    const first = await compareSearch(index === 0);
    assert.deepEqual(await compareSearch(index !== 0), first);
    const compareSwap = async (full: boolean) => {
      variant = full ? "browse-substitute" : "targeted-substitute";
      if (full) {
        const candidates = (await browse()).dishes.filter(
          (d) =>
            d.eligible &&
            d.spice_level < 4 &&
            d.price <= 500 &&
            d.eta_minutes <= 90,
        );
        candidates.forEach(check);
        return candidates.map((d) => d.id);
      }
      const result = await read("get_menu", {
        ...venueArgs,
        ...filters,
        reference_dish_id: "D0001",
        milder: true,
      });
      const meta = result._meta?.["twiggy/retrieval"];
      assert.equal(meta?.source, "stored-vector");
      assert.equal(meta?.embedding_calls, 0);
      const menu = menuResultsSchema.parse(result.structuredContent);
      assert.equal(menu.mode, "targeted");
      assert.ok(menu.dishes.length > 0 && menu.dishes.length <= 3);
      menu.dishes.forEach(check);
      return menu.dishes.map((d) => d.id);
    };
    const a = await compareSwap(index === 0),
      b = await compareSwap(index !== 0);
    const [full, subset] = index === 0 ? [a, b] : [b, a];
    assert.ok(subset.every((id) => full.includes(id) && id !== "D0001"));
    variant = "control";
    const incompatible = menuResultsSchema.parse(
      (
        await read("get_menu", {
          ...venueArgs,
          ...filters,
          reference_dish_id: "D0002",
        })
      ).structuredContent,
    );
    assert.ok(incompatible.dishes.length);
    incompatible.dishes.forEach(check);
    const cheaper = menuResultsSchema.parse(
      (
        await read("get_menu", {
          ...venueArgs,
          ...filters,
          reference_dish_id: "D0001",
          max_total: 342,
        })
      ).structuredContent,
    );
    assert.ok(cheaper.dishes.length);
    for (const item of cheaper.dishes) {
      check(item);
      assert.ok(item.price <= 342 && item.id !== "D0001");
    }
    const blocked = menuResultsSchema.parse(
      (
        await read("get_menu", {
          ...venueArgs,
          query: "Mysore Masala Dosa",
          max_total: 1,
          max_eta_minutes: 1,
        })
      ).structuredContent,
    );
    assert.deepEqual(blocked.dishes, []);
    const changes = blocked.required_changes;
    assert.ok(changes?.max_total && changes.max_eta_minutes);
    assert.ok(
      dishes.some(
        (d) =>
          d.restaurant_id === venue.id &&
          d.name.startsWith("Mysore Masala Dosa") &&
          d.price === changes.max_total &&
          Math.ceil(d.prep_minutes + travel) === changes.max_eta_minutes,
      ),
    );
    const missing = menuResultsSchema.parse(
      (
        await read("get_menu", {
          ...venueArgs,
          query: "nonexistentdish",
          max_total: 1,
        })
      ).structuredContent,
    );
    assert.deepEqual(missing.dishes, []);
    assert.equal(missing.required_changes, undefined);
    assert.deepEqual(await cart(), emptyCart);
  }
  const summary = [...new Set(measurements.map((m) => m.variant))].map(
    (variant) => {
      const calls = measurements.filter((m) => m.variant === variant);
      const mean = (key: "elapsed_ms" | "response_bytes" | "payload_tokens") =>
        calls.reduce((sum, c) => sum + c[key], 0) / tokens.length;
      return {
        variant,
        calls_per_attempt: calls.length / tokens.length,
        menu_calls_per_attempt:
          calls.filter((c) => c.name === "get_menu").length / tokens.length,
        mean_task_ms: mean("elapsed_ms"),
        mean_wire_bytes: mean("response_bytes"),
        mean_payload_tokens: mean("payload_tokens"),
      };
    },
  );
  const timestamp = new Date().toISOString();
  const path =
    "evals/results/" + timestamp.replace(/[:.]/g, "-") + "-phase2-mcp.json";
  mkdirSync("evals/results", { recursive: true });
  writeFileSync(
    path,
    JSON.stringify(
      {
        timestamp,
        attempts_per_variant: tokens.length,
        tokenizer: "o200k_base structuredContent only, no model usage",
        summary,
        measurements,
      },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
  console.table(summary);
  console.log(path);
}
