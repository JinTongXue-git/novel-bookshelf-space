DROP TABLE IF EXISTS entries;
--> statement-breakpoint
DROP TABLE IF EXISTS entry_details;
--> statement-breakpoint
CREATE TABLE books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL,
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
  uuid TEXT NOT NULL,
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
CREATE TABLE image_variants (
  original_key TEXT PRIMARY KEY,
  thumb_key TEXT NOT NULL,
  medium_key TEXT NOT NULL,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  original_bytes INTEGER NOT NULL DEFAULT 0,
  thumb_bytes INTEGER NOT NULL DEFAULT 0,
  medium_bytes INTEGER NOT NULL DEFAULT 0,
  blur_data TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE maps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL,
  book_id INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'custom',
  description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE map_features (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL,
  map_id INTEGER NOT NULL DEFAULT 1,
  material TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  scale REAL NOT NULL DEFAULT 1,
  flip INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'lit',
  chapter INTEGER NOT NULL DEFAULT 1,
  faction TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  z_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE map_chapters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL,
  map_id INTEGER NOT NULL DEFAULT 1,
  chapter INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE chapter_points (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL,
  map_id INTEGER NOT NULL DEFAULT 1,
  chapter INTEGER NOT NULL,
  character TEXT NOT NULL,
  feature_id INTEGER,
  feature_name TEXT NOT NULL DEFAULT '',
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE chapter_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL,
  map_id INTEGER NOT NULL DEFAULT 1,
  chapter INTEGER NOT NULL,
  from_feature_id INTEGER NOT NULL,
  to_feature_id INTEGER NOT NULL,
  from_name TEXT NOT NULL DEFAULT '',
  to_name TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE feature_state_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL,
  map_id INTEGER NOT NULL DEFAULT 1,
  chapter INTEGER NOT NULL,
  feature_id INTEGER NOT NULL,
  state TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE map_snapshot (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL,
  map_id INTEGER NOT NULL DEFAULT 1,
  saved_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE map_material_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL,
  book_id INTEGER NOT NULL DEFAULT 1,
  kind TEXT NOT NULL DEFAULT 'place',
  material_key TEXT NOT NULL,
  use_count INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE map_backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL,
  book_id INTEGER NOT NULL DEFAULT 1,
  label TEXT NOT NULL DEFAULT '',
  manifest TEXT NOT NULL DEFAULT '{}',
  payload TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
