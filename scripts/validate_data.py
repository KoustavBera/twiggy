"""Validate the bundled Twiggy Genie v1 catalogue and intent dataset.

Preserves raw dataset quirks documented in docs/idea.md:
- 120 restaurants (R001-R120) across 6 cities
- 3,000 dishes (D0001-D3000), including 430 with spice_level == 0
- 40 sample intents covering 13 distinct request texts
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"

EXPECTED_RESTAURANTS = 120
EXPECTED_DISHES = 3000
EXPECTED_INTENTS = 40
VALID_VEG_TYPES = {"veg", "egg", "nonveg"}
VALID_DIETS = {"veg", "jain", "eggetarian", "nonveg"}


def _load_json(path: Path) -> list[dict[str, Any]]:
    with path.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, list):
        raise ValueError(f"{path} must contain a JSON array")
    return data


def validate_dataset(data_dir: Path = DATA_DIR) -> dict[str, Any]:
    """Validate restaurants, dishes, and intents and return summary stats."""
    restaurants = _load_json(data_dir / "restaurants.json")
    dishes = _load_json(data_dir / "dishes.json")
    intents = _load_json(data_dir / "intents.json")

    errors: list[str] = []

    if len(restaurants) != EXPECTED_RESTAURANTS:
        errors.append(f"Expected {EXPECTED_RESTAURANTS} restaurants, got {len(restaurants)}")
    if len(dishes) != EXPECTED_DISHES:
        errors.append(f"Expected {EXPECTED_DISHES} dishes, got {len(dishes)}")
    if len(intents) != EXPECTED_INTENTS:
        errors.append(f"Expected {EXPECTED_INTENTS} intents, got {len(intents)}")

    restaurant_ids = [r.get("id") for r in restaurants]
    if len(set(restaurant_ids)) != len(restaurant_ids):
        errors.append("Duplicate restaurant IDs detected")
    restaurant_id_set = set(restaurant_ids)

    dish_ids = [d.get("id") for d in dishes]
    if len(set(dish_ids)) != len(dish_ids):
        errors.append("Duplicate dish IDs detected")

    spice_zero_count = 0
    allergens: set[str] = set()
    for dish in dishes:
        if dish.get("restaurant_id") not in restaurant_id_set:
            errors.append(f"Dish {dish.get('id')} references unknown restaurant")
        if dish.get("veg_type") not in VALID_VEG_TYPES:
            errors.append(f"Dish {dish.get('id')} has invalid veg_type={dish.get('veg_type')!r}")
        spice = dish.get("spice_level")
        if not isinstance(spice, int) or not (0 <= spice <= 5):
            errors.append(f"Dish {dish.get('id')} has out-of-range spice_level={spice!r}")
        elif spice == 0:
            spice_zero_count += 1
        allergens.update(dish.get("allergens", []))

    for intent in intents:
        diet = intent.get("profile", {}).get("diet")
        if diet not in VALID_DIETS:
            errors.append(f"Intent {intent.get('id')} has invalid diet={diet!r}")

    if errors:
        raise ValueError("Dataset validation failed:\n- " + "\n- ".join(errors))

    return {
        "restaurants": len(restaurants),
        "closed_restaurants": sum(1 for r in restaurants if not r.get("is_open", False)),
        "cities": sorted({r["city"] for r in restaurants}),
        "dishes": len(dishes),
        "spice_zero_dishes": spice_zero_count,
        "allergens": sorted(allergens),
        "intents": len(intents),
        "distinct_intent_texts": len({i["text"] for i in intents}),
    }


def main() -> int:
    stats = validate_dataset()
    print(
        "Dataset valid:",
        f"{stats['restaurants']} restaurants ({stats['closed_restaurants']} closed,",
        f"{len(stats['cities'])} cities),",
        f"{stats['dishes']} dishes ({stats['spice_zero_dishes']} with spice_level=0),",
        f"{len(stats['allergens'])} allergens,",
        f"{stats['intents']} intents ({stats['distinct_intent_texts']} distinct texts).",
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
