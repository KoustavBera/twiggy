CREATE TABLE twiggy_private.restaurants (
  id text PRIMARY KEY,
  name text NOT NULL,
  city text NOT NULL,
  cuisine text NOT NULL,
  description text NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  rating double precision NOT NULL,
  open_hours text NOT NULL,
  is_open boolean NOT NULL,
  price_band integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE twiggy_private.restaurants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE INDEX restaurants_city_idx ON twiggy_private.restaurants (city);
--> statement-breakpoint
CREATE TABLE twiggy_private.dishes (
  id text PRIMARY KEY,
  restaurant_id text NOT NULL REFERENCES twiggy_private.restaurants (id),
  name text NOT NULL,
  veg_type text NOT NULL,
  jain_friendly boolean NOT NULL,
  spice_level integer NOT NULL,
  allergens text[] NOT NULL,
  price integer NOT NULL,
  prep_minutes integer NOT NULL,
  rating double precision NOT NULL
);
--> statement-breakpoint
ALTER TABLE twiggy_private.dishes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE INDEX dishes_restaurant_id_idx ON twiggy_private.dishes (restaurant_id);
