CREATE SCHEMA IF NOT EXISTS extensions;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
--> statement-breakpoint
CREATE TABLE twiggy_private.dish_embeddings (
  dish_id text NOT NULL REFERENCES twiggy_private.dishes (id) ON DELETE CASCADE,
  model_version text NOT NULL,
  input_hash text NOT NULL,
  embedding extensions.vector(384) NOT NULL,
  PRIMARY KEY (dish_id, model_version)
);
--> statement-breakpoint
ALTER TABLE twiggy_private.dish_embeddings ENABLE ROW LEVEL SECURITY;
