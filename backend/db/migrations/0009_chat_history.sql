CREATE TABLE twiggy_private.conversations (
  user_id uuid NOT NULL,
  id uuid NOT NULL,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
--> statement-breakpoint
CREATE INDEX conversations_recent ON twiggy_private.conversations (user_id, updated_at DESC);
--> statement-breakpoint
CREATE TABLE twiggy_private.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  position bigserial NOT NULL,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id, conversation_id) REFERENCES twiggy_private.conversations(user_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX messages_thread ON twiggy_private.messages (user_id, conversation_id, position);
--> statement-breakpoint
ALTER TABLE twiggy_private.conversations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE twiggy_private.messages ENABLE ROW LEVEL SECURITY;
