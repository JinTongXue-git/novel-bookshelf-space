ALTER TABLE chapter_links ADD COLUMN color TEXT NOT NULL DEFAULT '#c8452c';
--> statement-breakpoint
CREATE TABLE sandbox_maps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE sandbox_elements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sandbox_id INTEGER NOT NULL,
  material TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  scale REAL NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
