DROP TABLE IF EXISTS entry_details;
--> statement-breakpoint
DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  genre TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '构思中',
  platform TEXT NOT NULL DEFAULT '',
  target_words INTEGER NOT NULL DEFAULT 0,
  pitch TEXT NOT NULL DEFAULT '',
  core_setting TEXT NOT NULL DEFAULT '',
  audience TEXT NOT NULL DEFAULT '',
  ending TEXT NOT NULL DEFAULT '',
  ending_locked INTEGER NOT NULL DEFAULT 0,
  cover_key TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE entities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER,
  kind TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  sort_order REAL NOT NULL DEFAULT 0,
  data TEXT NOT NULL DEFAULT '{}',
  image_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX entities_book_kind_idx ON entities (book_id, kind);
