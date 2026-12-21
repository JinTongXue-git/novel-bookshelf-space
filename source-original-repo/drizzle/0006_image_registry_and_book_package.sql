ALTER TABLE books ADD COLUMN cover_image_id text;
--> statement-breakpoint
ALTER TABLE books ADD COLUMN source_package_id text;
--> statement-breakpoint
ALTER TABLE entities ADD COLUMN image_id text;
--> statement-breakpoint
CREATE TABLE images (
  id text PRIMARY KEY,
  book_id integer,
  filename text NOT NULL DEFAULT '',
  mime_type text NOT NULL DEFAULT '',
  width integer NOT NULL DEFAULT 0,
  height integer NOT NULL DEFAULT 0,
  bytes integer NOT NULL DEFAULT 0,
  content_hash text NOT NULL DEFAULT '',
  purpose text NOT NULL DEFAULT '',
  owner_kind text NOT NULL DEFAULT '',
  owner_id integer,
  blob_key text NOT NULL,
  thumb_key text NOT NULL DEFAULT '',
  medium_key text NOT NULL DEFAULT '',
  thumb_bytes integer NOT NULL DEFAULT 0,
  medium_bytes integer NOT NULL DEFAULT 0,
  blur_data text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT '',
  created_at integer NOT NULL,
  updated_at integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX images_book_id_idx ON images (book_id);
--> statement-breakpoint
CREATE INDEX images_blob_key_idx ON images (blob_key);
--> statement-breakpoint
CREATE TABLE image_registry_backups (
  id integer PRIMARY KEY AUTOINCREMENT,
  book_id integer,
  label text NOT NULL DEFAULT '',
  manifest text NOT NULL DEFAULT '{}',
  created_at integer NOT NULL
);
