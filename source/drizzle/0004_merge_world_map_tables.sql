CREATE TABLE maps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'custom',
  description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE map_features (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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
  map_id INTEGER NOT NULL DEFAULT 1,
  chapter INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE chapter_points (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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
  map_id INTEGER NOT NULL DEFAULT 1,
  chapter INTEGER NOT NULL,
  feature_id INTEGER NOT NULL,
  state TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE map_snapshot (
  id INTEGER PRIMARY KEY,
  map_id INTEGER NOT NULL DEFAULT 1,
  saved_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE map_backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL DEFAULT 1,
  label TEXT NOT NULL DEFAULT '',
  manifest TEXT NOT NULL DEFAULT '{}',
  payload TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
