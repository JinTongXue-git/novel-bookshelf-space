CREATE TABLE body_upload_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  upload_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  total_chunks INTEGER NOT NULL,
  blob_key TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'image/webp',
  allow_overwrite INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX body_upload_chunks_upload_idx ON body_upload_chunks (upload_id);
